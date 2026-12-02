// supabase/functions/dispatch-push-notifications/index.ts
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, jsonResponse } from "../_shared/response.ts";
import { getEnv, getSupabaseAdminClient } from "../_shared/supabase.ts";
import { logger } from "../_shared/logger.ts";
import {
  buildAndroidFcmPayload,
  getGoogleOAuthAccessToken,
  sendFcmV1Message,
} from "../_shared/fcm.ts";

export const MAX_DELIVERY_ATTEMPTS = 5;
export const DEFAULT_BATCH_SIZE = 3;
export const MAX_BATCH_SIZE = 5;
export const MAX_DEVICES_PER_NOTIFICATION = 3;
export const DEFAULT_VISIBILITY_TIMEOUT_SECONDS = 60;
export const DEFAULT_DEVICE_LEASE_SECONDS = 30;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(id: unknown): id is string {
  return typeof id === "string" && UUID_REGEX.test(id);
}

export interface DispatchPushNotificationsDependencies {
  adminClient?: any;
  getEnvFn?: (key: string) => string | undefined;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

export interface PushDispatchReport {
  success: boolean;
  fcm_send_enabled: boolean;
  claimed_messages: number;
  processed_notifications: number;
  deliveries_sent: number;
  deliveries_failed: number;
  deliveries_skipped: number;
  tokens_deactivated: number;
  dead_letter_messages?: number;
  reconciled_outbox_count?: number;
  message?: string;
  details?: Array<{
    notificationId: string;
    recipientId: string;
    type: string;
    status: string;
    deviceCount: number;
    error?: string;
    processedInChunk?: number;
    remainingDevices?: number;
  }>;
}

async function resolveAdminClient(
  deps: DispatchPushNotificationsDependencies,
  envGetter: (key: string) => string | undefined
): Promise<any> {
  if (deps.adminClient) {
    return deps.adminClient;
  }
  try {
    return await getSupabaseAdminClient(envGetter);
  } catch {
    const supabaseUrl = envGetter("SUPABASE_URL");
    const serviceRoleKey = envGetter("SUPABASE_SERVICE_ROLE_KEY");
    if (supabaseUrl && serviceRoleKey) {
      return createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable");
  }
}

/**
 * Checks whether a specific notification reminder category is enabled for a user.
 * Database query errors are thrown so the caller retries (Finding 6).
 */
async function checkUserPreference(
  adminClient: any,
  userId: string,
  category: "booking_reminders" | "live_session_reminders" | "astrology_expiry_reminders"
): Promise<boolean> {
  const { data, error } = await adminClient
    .from("user_notification_preferences")
    .select("booking_reminders_enabled, live_session_reminders_enabled, astrology_expiry_reminders_enabled")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    logger.error("Database error looking up user notification preferences", {
      functionName: "dispatch-push-notifications",
      userId,
      error: error.message,
    });
    throw new Error(`Failed to query user notification preferences: ${error.message}`);
  }

  // Absence of preference row means enabled by default
  if (!data) {
    return true;
  }

  if (category === "booking_reminders") {
    return data.booking_reminders_enabled !== false;
  }
  if (category === "live_session_reminders") {
    return data.live_session_reminders_enabled !== false;
  }
  if (category === "astrology_expiry_reminders") {
    return data.astrology_expiry_reminders_enabled !== false;
  }

  return true;
}

/**
 * Main dispatcher logic for consuming PGMQ push_notifications and sending via FCM HTTP v1.
 */
export async function dispatchPushNotifications(
  adminClient: any,
  deps: DispatchPushNotificationsDependencies = {},
  batchSize = DEFAULT_BATCH_SIZE,
  visibilityTimeoutSeconds = DEFAULT_VISIBILITY_TIMEOUT_SECONDS
): Promise<PushDispatchReport> {
  const envGetter = deps.getEnvFn ?? getEnv;
  const customFetch = deps.fetchFn ?? fetch;

  // ---------------------------------------------------------------------------
  // FINDING 2: SAFETY CHECK MUST EXECUTE BEFORE PGMQ READ
  // When FCM_SEND_ENABLED !== 'true', DO NOT read from queue, DO NOT claim messages,
  // DO NOT call Google OAuth, DO NOT send to FCM, DO NOT modify tokens or deliveries.
  // ---------------------------------------------------------------------------
  const fcmSendEnabled = envGetter("FCM_SEND_ENABLED") === "true";
  if (!fcmSendEnabled) {
    logger.info("FCM_SEND_ENABLED is not 'true'. Production dispatch safely paused.", {
      functionName: "dispatch-push-notifications",
    });
    return {
      success: true,
      fcm_send_enabled: false,
      claimed_messages: 0,
      processed_notifications: 0,
      deliveries_sent: 0,
      deliveries_failed: 0,
      deliveries_skipped: 0,
      tokens_deactivated: 0,
      message:
        "FCM_SEND_ENABLED is disabled by safety toggle. Queue read and dispatch paused safely pending Phase 7F.",
    };
  }

  const serviceAccountKeyRaw = envGetter("FCM_SERVICE_ACCOUNT_KEY");
  const projectId = "kashiveda-87bf7";

  if (!serviceAccountKeyRaw) {
    logger.error("FCM_SERVICE_ACCOUNT_KEY is missing. Cannot perform FCM dispatch.", {
      functionName: "dispatch-push-notifications",
    });
    throw new Error("Missing FCM_SERVICE_ACCOUNT_KEY secret");
  }

  // 1. Reconcile any outbox failures into PGMQ (Finding 1 & 6)
  let reconciledOutboxCount = 0;
  try {
    const { data: recData } = await adminClient.rpc("reconcile_push_notification_outbox", {
      p_batch_limit: 50,
    });
    if (typeof recData === "number") {
      reconciledOutboxCount = recData;
    }
  } catch (outboxErr: any) {
    logger.warn("Non-fatal outbox reconciliation error in dispatch worker", {
      functionName: "dispatch-push-notifications",
      error: outboxErr?.message,
    });
  }

  // 2. Separate fine-grained per-device lease from coarse batch visibility timeout
  // Visibility timeout: covers the entire bounded batch execution duration
  // Device lease: fine-grained per-device lock appropriate for a single FCM send
  const deviceLeaseSeconds = DEFAULT_DEVICE_LEASE_SECONDS;

  // 3. Read bounded batch from PGMQ queue 'push_notifications'
  const { data: queueRows, error: readErr } = await adminClient.rpc(
    "read_push_notification_queue",
    {
      p_vt: visibilityTimeoutSeconds,
      p_limit: batchSize,
    }
  );

  if (readErr) {
    logger.error("Failed to read push notification messages from PGMQ", {
      functionName: "dispatch-push-notifications",
      error: readErr.message,
    });
    throw new Error(`Failed to read push notifications queue: ${readErr.message}`);
  }

  const messages = queueRows || [];
  if (messages.length === 0) {
    return {
      success: true,
      fcm_send_enabled: true,
      claimed_messages: 0,
      processed_notifications: 0,
      deliveries_sent: 0,
      deliveries_failed: 0,
      deliveries_skipped: 0,
      tokens_deactivated: 0,
      reconciled_outbox_count: reconciledOutboxCount,
      message: "No queued push notifications found",
    };
  }

  // 4. Acquire Google OAuth2 token
  let accessToken: string;
  try {
    accessToken = await getGoogleOAuthAccessToken(serviceAccountKeyRaw, customFetch);
  } catch (tokenErr: any) {
    logger.error("Failed to acquire Google OAuth2 access token for FCM", {
      functionName: "dispatch-push-notifications",
      error: tokenErr?.message,
    });
    throw new Error(`Google OAuth2 token error: ${tokenErr?.message}`);
  }

  const workerId = `worker_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  let processedCount = 0;
  let sentCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let deactivatedCount = 0;
  let deadLetterCount = 0;
  const details: PushDispatchReport["details"] = [];

  // 5. Process each queued message
  for (const msg of messages) {
    const msgId = msg.msg_id;
    const notificationId = msg.message?.notification_id;

    // -------------------------------------------------------------------------
    // 1. POISON PAYLOAD CLASSIFICATION:
    // Malformed/unparseable messages (missing payload or invalid UUID format)
    // are archived immediately to dead-letter (pgmq.archive) to keep an audit
    // trail without blocking healthy messages.
    // -------------------------------------------------------------------------
    if (!notificationId || !isValidUuid(notificationId)) {
      logger.warn("Push notification message has missing or non-UUID payload; archiving to dead-letter", {
        functionName: "dispatch-push-notifications",
        msgId,
        notificationId,
      });
      const { error: archErr } = await adminClient.rpc("archive_push_notification_message", {
        p_msg_id: msgId,
      });
      if (archErr) {
        logger.error("Failed to archive malformed poison message", {
          functionName: "dispatch-push-notifications",
          msgId,
          error: archErr.message,
        });
      }
      deadLetterCount++;
      details.push({
        notificationId: typeof notificationId === "string" ? notificationId : "invalid_uuid",
        recipientId: "unknown",
        type: "unknown",
        status: "dead_letter_malformed_payload",
        deviceCount: 0,
        error: "Malformed message payload or invalid UUID format",
      });
      continue;
    }

    // -------------------------------------------------------------------------
    // FINDING 6: THOROUGH DATABASE ERROR HANDLING ON LOOKUPS
    // -------------------------------------------------------------------------
    const { data: notif, error: notifErr } = await adminClient
      .from("notifications")
      .select("id, recipient_id, type, title, body, related_booking_id, created_at, event_key")
      .eq("id", notificationId)
      .maybeSingle();

    if (notifErr) {
      // Database error reading notification! DO NOT archive message; leave in queue for retry.
      logger.error("Database error looking up notification", {
        functionName: "dispatch-push-notifications",
        notificationId,
        error: notifErr.message,
      });
      continue;
    }

    if (!notif) {
      // Notification record genuinely does not exist in DB: archive to dead-letter
      logger.warn("Notification record not found in database; archiving to dead-letter", {
        functionName: "dispatch-push-notifications",
        msgId,
        notificationId,
      });
      const { error: archErr } = await adminClient.rpc("archive_push_notification_message", {
        p_msg_id: msgId,
      });
      if (archErr) {
        logger.error("Failed to archive missing notification message", {
          functionName: "dispatch-push-notifications",
          msgId,
          error: archErr.message,
        });
      }
      deadLetterCount++;
      details.push({
        notificationId,
        recipientId: "unknown",
        type: "unknown",
        status: "dead_letter_notification_not_found",
        deviceCount: 0,
        error: "Notification record does not exist in database",
      });
      continue;
    }

    // Admin alert defense-in-depth: Never dispatch admin alerts to mobile devices
    if (
      (typeof notif.type === "string" && notif.type.startsWith("admin.alert:")) ||
      (typeof notif.event_key === "string" && notif.event_key.startsWith("admin.alert:"))
    ) {
      await adminClient.rpc("archive_push_notification_message", { p_msg_id: msgId });
      details.push({
        notificationId: notif.id,
        recipientId: notif.recipient_id,
        type: notif.type,
        status: "excluded_admin_alert",
        deviceCount: 0,
      });
      continue;
    }

    // Check optional reminder preferences
    let isSuppressed = false;
    try {
      if (
        notif.type === "booking.upcoming_reminder" ||
        notif.type === "booking.ritual_reminder"
      ) {
        const allowed = await checkUserPreference(adminClient, notif.recipient_id, "booking_reminders");
        if (!allowed) isSuppressed = true;
      } else if (notif.type === "live.session_reminder") {
        const allowed = await checkUserPreference(
          adminClient,
          notif.recipient_id,
          "live_session_reminders"
        );
        if (!allowed) isSuppressed = true;
      } else if (notif.type === "astrology.subscription_expiring") {
        const allowed = await checkUserPreference(
          adminClient,
          notif.recipient_id,
          "astrology_expiry_reminders"
        );
        if (!allowed) isSuppressed = true;
      }
    } catch (prefCheckErr: any) {
      // Preference lookup error: do NOT default to enabled, retry on next cycle (Finding 6)
      logger.error("Preference check failed, scheduling retry", {
        functionName: "dispatch-push-notifications",
        notificationId: notif.id,
        error: prefCheckErr?.message,
      });
      continue;
    }

    if (isSuppressed) {
      await adminClient.rpc("archive_push_notification_message", { p_msg_id: msgId });
      skippedCount++;
      details.push({
        notificationId: notif.id,
        recipientId: notif.recipient_id,
        type: notif.type,
        status: "suppressed_by_preference",
        deviceCount: 0,
      });
      continue;
    }

    // Fetch active Android device tokens for recipient ordered deterministically
    const devQuery = adminClient
      .from("user_device_tokens")
      .select("id, fcm_token, app_role")
      .eq("user_id", notif.recipient_id)
      .eq("is_active", true)
      .eq("platform", "android");

    let allActiveDevices: any[] | null = null;
    let devErr: any = null;

    if (typeof devQuery?.order === "function") {
      const res = await devQuery.order("id", { ascending: true });
      allActiveDevices = res?.data ?? null;
      devErr = res?.error ?? null;
    } else if (typeof devQuery?.limit === "function") {
      const res = await devQuery.limit(50);
      allActiveDevices = res?.data ?? null;
      devErr = res?.error ?? null;
    } else {
      const res = await devQuery;
      allActiveDevices = res?.data ?? null;
      devErr = res?.error ?? null;
    }

    if (devErr) {
      // Database error reading devices: do NOT treat as empty, retry on next cycle (Finding 6)
      logger.error("Database error looking up device tokens", {
        functionName: "dispatch-push-notifications",
        recipientId: notif.recipient_id,
        error: devErr.message,
      });
      continue;
    }

    if (!allActiveDevices || allActiveDevices.length === 0) {
      // Recipient genuinely has no active Android devices: archive message cleanly
      await adminClient.rpc("archive_push_notification_message", { p_msg_id: msgId });
      skippedCount++;
      details.push({
        notificationId: notif.id,
        recipientId: notif.recipient_id,
        type: notif.type,
        status: "no_active_devices",
        deviceCount: 0,
      });
      continue;
    }

    // Query existing deliveries for this notification to identify already-resolved devices
    let existingDeliveries: any[] = [];
    try {
      const delivRes = await adminClient
        .from("push_notification_deliveries")
        .select("device_token_id, status, attempt_count")
        .eq("notification_id", notif.id);

      if (delivRes?.error) {
        logger.error("Database error looking up existing deliveries for notification", {
          functionName: "dispatch-push-notifications",
          notificationId: notif.id,
          error: delivRes.error.message,
        });
        continue;
      } else if (Array.isArray(delivRes?.data)) {
        existingDeliveries = delivRes.data;
      }
    } catch (delivCatchErr: any) {
      logger.warn("Exception checking existing deliveries", {
        functionName: "dispatch-push-notifications",
        notificationId: notif.id,
        error: delivCatchErr?.message,
      });
    }

    const resolvedDeviceIds = new Set<string>();
    for (const d of existingDeliveries) {
      if (
        d.status === "sent" ||
        d.status === "suppressed" ||
        d.status === "skipped" ||
        d.attempt_count >= MAX_DELIVERY_ATTEMPTS
      ) {
        resolvedDeviceIds.add(d.device_token_id);
      }
    }

    // Filter to active devices that still require delivery
    const pendingDevices = allActiveDevices.filter(
      (dev: any) => !resolvedDeviceIds.has(dev.id)
    );

    if (pendingDevices.length === 0) {
      // All active devices for this notification are already resolved: archive queue message cleanly
      await adminClient.rpc("archive_push_notification_message", { p_msg_id: msgId });
      details.push({
        notificationId: notif.id,
        recipientId: notif.recipient_id,
        type: notif.type,
        status: "completed",
        deviceCount: allActiveDevices.length,
      });
      continue;
    }

    // Bounded chunk for this invocation: up to MAX_DEVICES_PER_NOTIFICATION
    const devicesToProcess = pendingDevices.slice(0, MAX_DEVICES_PER_NOTIFICATION);
    const remainingDevicesCount = pendingDevices.length - devicesToProcess.length;

    // -------------------------------------------------------------------------
    // CONCURRENT PER-DEVICE DELIVERY PROCESSING VIA Promise.all (Finding 1)
    // All active devices in this bounded slice are claimed, dispatched, and
    // finalized in parallel, bounding worst-case latency to a single FCM call.
    // -------------------------------------------------------------------------
    interface DeviceProcessResult {
      devId: string;
      status:
        | "sent"
        | "already_sent"
        | "max_attempts_exceeded"
        | "failed_permanent"
        | "failed_transient"
        | "locked_by_other_worker"
        | "transient_failure";
      deactivated?: boolean;
      transientFailure?: boolean;
    }

    const deviceExecutionResults: DeviceProcessResult[] = await Promise.all(
      devicesToProcess.map(async (dev: any): Promise<DeviceProcessResult> => {
        const { data: claimData, error: claimErr } = await adminClient.rpc(
          "claim_device_delivery",
          {
            p_notification_id: notif.id,
            p_device_token_id: dev.id,
            p_recipient_id: notif.recipient_id,
            p_worker_id: workerId,
            p_lease_seconds: deviceLeaseSeconds,
          }
        );

        // Fail-closed validation on claim response (Finding 3)
        if (claimErr || !claimData) {
          logger.error("Failed to claim device delivery record", {
            functionName: "dispatch-push-notifications",
            notificationId: notif.id,
            deviceTokenId: dev.id,
            error: claimErr?.message,
          });
          return { devId: dev.id, status: "transient_failure", transientFailure: true };
        }

        if (typeof claimData !== "object" || claimData.status === undefined) {
          logger.error("Unexpected claim response structure", {
            functionName: "dispatch-push-notifications",
            claimData,
          });
          return { devId: dev.id, status: "transient_failure", transientFailure: true };
        }

        if (!claimData.claimed) {
          if (claimData.status === "already_sent") {
            // Already sent to this device; skip to eliminate duplicates
            return { devId: dev.id, status: "already_sent" };
          }
          if (claimData.status === "max_attempts_exceeded") {
            // Genuine delivery failure: exhausted 5 delivery attempts
            logger.warn("Device delivery exhausted maximum delivery retry budget (5 attempts)", {
              functionName: "dispatch-push-notifications",
              notificationId: notif.id,
              deviceTokenId: dev.id,
              attemptCount: claimData.attempt_count,
            });
            return { devId: dev.id, status: "max_attempts_exceeded" };
          }
          if (claimData.status === "locked_by_other_worker") {
            // Another worker holds active lease. DO NOT archive queue message!
            logger.info("Delivery locked by concurrent worker; keeping queue message eligible for recovery", {
              functionName: "dispatch-push-notifications",
              notificationId: notif.id,
              deviceTokenId: dev.id,
            });
            return { devId: dev.id, status: "locked_by_other_worker", transientFailure: true };
          }
          // Unknown claim status: fail closed
          return { devId: dev.id, status: "transient_failure", transientFailure: true };
        }

        const deliveryId = claimData.delivery_id;
        if (!deliveryId) {
          logger.error("Claim succeeded but delivery_id is missing", {
            functionName: "dispatch-push-notifications",
            claimData,
          });
          return { devId: dev.id, status: "transient_failure", transientFailure: true };
        }

        const payload = buildAndroidFcmPayload({
          fcmToken: dev.fcm_token,
          title: notif.title,
          body: notif.body,
          notificationId: notif.id,
          type: notif.type,
          relatedBookingId: notif.related_booking_id,
          createdAt: notif.created_at,
        });

        const sendResult = await sendFcmV1Message(projectId, accessToken, payload, customFetch);

        if (sendResult.success) {
          // Finalize delivery with worker ownership
          const { data: finData, error: finErr } = await adminClient.rpc("finalize_device_delivery", {
            p_delivery_id: deliveryId,
            p_worker_id: workerId,
            p_status: "sent",
            p_fcm_message_id: sendResult.messageId || null,
            p_error_message: null,
          });

          if (finErr || !finData?.finalized) {
            logger.error("Delivery finalization failed after FCM send; at-least-once recovery retained", {
              functionName: "dispatch-push-notifications",
              deliveryId,
              workerId,
              finData,
              error: finErr?.message,
            });
            return { devId: dev.id, status: "transient_failure", transientFailure: true };
          }

          return { devId: dev.id, status: "sent" };
        } else {
          const { data: finData, error: finErr } = await adminClient.rpc("finalize_device_delivery", {
            p_delivery_id: deliveryId,
            p_worker_id: workerId,
            p_status: "failed",
            p_fcm_message_id: null,
            p_error_message: sendResult.errorMessage || "FCM delivery failed",
          });

          let finFailed = false;
          if (finErr || !finData?.finalized) {
            logger.error("Failed to finalize delivery failure record", {
              functionName: "dispatch-push-notifications",
              deliveryId,
              workerId,
              finData,
              error: finErr?.message,
            });
            finFailed = true;
          }

          if (sendResult.isPermanentError) {
            let deactivated = false;
            const { error: deactErr } = await adminClient.rpc("deactivate_invalid_device_token", {
              p_device_token_id: dev.id,
            });
            if (deactErr) {
              logger.error("Failed to deactivate invalid device token", {
                functionName: "dispatch-push-notifications",
                deviceTokenId: dev.id,
                error: deactErr.message,
              });
            } else {
              deactivated = true;
              logger.info("Deactivated confirmed invalid FCM device token", {
                functionName: "dispatch-push-notifications",
                deviceTokenId: dev.id,
                errorCode: sendResult.errorCode,
              });
            }
            return {
              devId: dev.id,
              status: "failed_permanent",
              deactivated,
              transientFailure: finFailed,
            };
          } else {
            return {
              devId: dev.id,
              status: "failed_transient",
              transientFailure: true,
            };
          }
        }
      })
    );

    let hasTransientFailure = false;
    let notifSentCount = 0;
    let notifExceededCount = 0;

    for (const res of deviceExecutionResults) {
      if (res.status === "sent") {
        sentCount++;
        notifSentCount++;
      } else if (res.status === "already_sent") {
        // Already sent to this device; no duplicate send
      } else if (res.status === "max_attempts_exceeded") {
        failedCount++;
        notifExceededCount++;
      } else if (res.status === "failed_permanent") {
        failedCount++;
        if (res.deactivated) {
          deactivatedCount++;
        }
        if (res.transientFailure) {
          hasTransientFailure = true;
        }
      } else if (
        res.status === "failed_transient" ||
        res.status === "locked_by_other_worker" ||
        res.status === "transient_failure"
      ) {
        if (res.status === "failed_transient") {
          failedCount++;
        }
        hasTransientFailure = true;
      }
    }

    processedCount++;

    if (hasTransientFailure) {
      // Leave in queue: PGMQ visibility timeout will expire and allow retry without resending to already sent devices
      details.push({
        notificationId: notif.id,
        recipientId: notif.recipient_id,
        type: notif.type,
        status: "retry_scheduled",
        deviceCount: allActiveDevices.length,
        error: "Transient delivery failure or lock contention occurred on one or more devices",
      });
    } else if (remainingDevicesCount > 0) {
      // Current slice of devices succeeded, but additional active devices remain to be processed!
      // DO NOT ARCHIVE the message. Retain in queue for subsequent invocation to process next slice.
      details.push({
        notificationId: notif.id,
        recipientId: notif.recipient_id,
        type: notif.type,
        status: "chunk_processed_pending_remaining",
        deviceCount: allActiveDevices.length,
        processedInChunk: devicesToProcess.length,
        remainingDevices: remainingDevicesCount,
      });
    } else if (
      notifExceededCount === devicesToProcess.length &&
      pendingDevices.length === devicesToProcess.length &&
      notifSentCount === 0
    ) {
      // All pending devices exhausted retry budget (5 attempts): archive message to dead-letter
      const { error: archErr } = await adminClient.rpc("archive_push_notification_message", {
        p_msg_id: msgId,
      });
      if (archErr) {
        logger.error("Failed to archive exhausted dead-letter message", {
          functionName: "dispatch-push-notifications",
          msgId,
          error: archErr.message,
        });
      }
      deadLetterCount++;
      details.push({
        notificationId: notif.id,
        recipientId: notif.recipient_id,
        type: notif.type,
        status: "dead_letter_delivery_attempts_exhausted",
        deviceCount: allActiveDevices.length,
        error: "All devices exhausted maximum delivery retry budget (5 attempts)",
      });
    } else {
      // All active devices for this notification successfully sent or resolved without transient errors
      const { error: archErr } = await adminClient.rpc("archive_push_notification_message", {
        p_msg_id: msgId,
      });
      if (archErr) {
        logger.error("Failed to archive successfully completed push notification message", {
          functionName: "dispatch-push-notifications",
          msgId,
          error: archErr.message,
        });
      }
      details.push({
        notificationId: notif.id,
        recipientId: notif.recipient_id,
        type: notif.type,
        status: notifSentCount > 0 ? "dispatched" : "completed",
        deviceCount: allActiveDevices.length,
      });
    }
  }

  return {
    success: true,
    fcm_send_enabled: true,
    claimed_messages: messages.length,
    processed_notifications: processedCount,
    deliveries_sent: sentCount,
    deliveries_failed: failedCount,
    deliveries_skipped: skippedCount,
    tokens_deactivated: deactivatedCount,
    dead_letter_messages: deadLetterCount,
    reconciled_outbox_count: reconciledOutboxCount,
    details,
  };
}

/**
 * HTTP handler for Supabase Edge Function invocation.
 */
export async function handleDispatchPushNotifications(
  req: Request,
  deps: DispatchPushNotificationsDependencies = {}
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const envGetter = deps.getEnvFn ?? getEnv;

  // Authentication: Require service_role key or internal worker secret
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const serviceRoleKey = envGetter("SUPABASE_SERVICE_ROLE_KEY");
  const expectedWorkerSecret = envGetter("INTERNAL_WORKER_SECRET");
  const receivedWorkerSecret = req.headers.get("x-worker-secret");

  const isServiceRole = Boolean(serviceRoleKey && token && token === serviceRoleKey);
  const isWorkerSecretValid = Boolean(
    expectedWorkerSecret && receivedWorkerSecret && expectedWorkerSecret === receivedWorkerSecret
  );

  if (!isServiceRole && !isWorkerSecretValid) {
    return jsonResponse(
      { error: "Unauthorized: Valid service_role authorization or worker secret required" },
      401
    );
  }

  let adminClient: any;
  try {
    adminClient = await resolveAdminClient(deps, envGetter);
  } catch (clientErr: any) {
    logger.error("Failed to initialize database client in dispatch-push-notifications", {
      functionName: "dispatch-push-notifications",
      error: clientErr?.message,
    });
    return jsonResponse({ error: "Internal configuration error" }, 500);
  }

  let batchSize = DEFAULT_BATCH_SIZE;
  let visibilityTimeoutSeconds = DEFAULT_VISIBILITY_TIMEOUT_SECONDS;

  if (req.method === "POST") {
    try {
      const body = await req.json();
      if (body?.batch_size && typeof body.batch_size === "number") {
        batchSize = Math.max(1, Math.min(MAX_BATCH_SIZE, body.batch_size));
      }
      if (
        body?.visibility_timeout_seconds &&
        typeof body.visibility_timeout_seconds === "number"
      ) {
        visibilityTimeoutSeconds = Math.max(30, Math.min(300, body.visibility_timeout_seconds));
      }
    } catch {
      // Body is optional
    }
  }

  try {
    const result = await dispatchPushNotifications(
      adminClient,
      deps,
      batchSize,
      visibilityTimeoutSeconds
    );
    return jsonResponse({ success: true, data: result }, 200);
  } catch (err: any) {
    logger.error("Push dispatch execution error", {
      functionName: "dispatch-push-notifications",
      error: err?.message,
    });
    return jsonResponse({ error: err?.message || "Push dispatch failed" }, 500);
  }
}

// Deno Edge Runtime server entry point
if (typeof (globalThis as any).Deno !== "undefined") {
  (globalThis as any).Deno.serve(async (req: Request) => {
    return handleDispatchPushNotifications(req);
  });
}
