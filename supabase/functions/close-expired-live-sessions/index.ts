// supabase/functions/close-expired-live-sessions/index.ts
import { corsHeaders, jsonResponse } from "../_shared/response.ts";
import { getEnv, getSupabaseAdminClient } from "../_shared/supabase.ts";
import {
  deleteLiveKitRoom,
  removeLiveKitParticipant,
} from "../_shared/livekit.ts";
import { logger } from "../_shared/logger.ts";

export interface LiveSessionShutdownDependencies {
  adminClient?: any;
  getEnvFn?: (key: string) => string | undefined;
  removeParticipantFn?: typeof removeLiveKitParticipant;
  deleteRoomFn?: typeof deleteLiveKitRoom;
  now?: () => Date;
}

export interface SessionShutdownReport {
  booking_id: string;
  room_name: string;
  customer_identity: string;
  pandit_identity: string;
  customer_revoked: boolean;
  pandit_revoked: boolean;
  room_deleted: boolean;
  success: boolean;
  error?: string;
}

/**
 * Supabase Edge Function: close-expired-live-sessions
 * Authoritative scheduled sweeper that identifies remote puja sessions past their
 * scheduled cutoff (scheduled_end_at + 30 minutes) or cancelled sessions, revokes
 * known customer and Pandit participant tokens, deletes the LiveKit room, and records
 * clean lifecycle termination in public.live_sessions.
 */
export async function handleCloseExpiredLiveSessions(
  req: Request,
  deps: LiveSessionShutdownDependencies = {}
): Promise<Response> {
  const diagnosticRequestId = `shutdown_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

  // 1. Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST" && req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const envGetter = deps.getEnvFn ?? getEnv;
  const removeParticipant = deps.removeParticipantFn ?? removeLiveKitParticipant;
  const deleteRoom = deps.deleteRoomFn ?? deleteLiveKitRoom;
  const getNow = deps.now ?? (() => new Date());

  // 2. Resolve Admin Client
  let adminClient: any;
  try {
    adminClient = deps.adminClient ?? (await getSupabaseAdminClient(envGetter));
  } catch (clientErr: any) {
    logger.error("Failed to initialize database client in shutdown worker", {
      functionName: "close-expired-live-sessions",
      diagnosticRequestId,
      error: clientErr?.message,
    });
    return jsonResponse({ error: "Internal configuration error" }, 500);
  }

  // 3. Resolve LiveKit Credentials
  const rawServerUrl = envGetter("LIVEKIT_SERVER_URL") || envGetter("LIVEKIT_URL") || "";
  const apiKey = (envGetter("LIVEKIT_API_KEY") || "").trim();
  const apiSecret = (envGetter("LIVEKIT_API_SECRET") || "").trim();
  const serverUrl = rawServerUrl.trim();

  if (!serverUrl || !apiKey || !apiSecret) {
    logger.error("Missing required LiveKit configuration secrets in shutdown worker", {
      functionName: "close-expired-live-sessions",
      diagnosticRequestId,
    });
    return jsonResponse({ error: "LiveKit server configuration is unavailable" }, 500);
  }

  // Parse batch size
  let batchSize = 20;
  if (req.method === "POST") {
    try {
      const body = await req.json();
      if (body?.batch_size && Number.isInteger(body.batch_size)) {
        batchSize = Math.max(1, Math.min(100, body.batch_size));
      }
    } catch {
      // Non-JSON or empty body is acceptable
    }
  }

  const now = getNow();
  const nowIso = now.toISOString();

  // 4. Query eligible sessions requiring shutdown & token revocation:
  // - service_mode = 'remote'
  // - (scheduled_end_at + 30 mins <= now OR status = 'cancelled')
  // - cleanup_status IS NULL OR cleanup_status IN ('pending', 'failed')
  //   OR (cleanup_status = 'in_progress' AND lease expired > 5 minutes)
  let sessionsToClose: any[] = [];
  try {
    const { data, error: queryErr } = await adminClient
      .from("bookings")
      .select(`
        id,
        customer_id,
        pandit_id,
        service_mode,
        status,
        scheduled_start_at,
        scheduled_end_at,
        live_sessions!inner (
          id,
          status,
          cleanup_status,
          cleanup_attempt_count,
          cleanup_last_attempt_at,
          room_name,
          metadata
        )
      `)
      .eq("service_mode", "remote")
      .or(`scheduled_end_at.lte.${new Date(now.getTime() - 30 * 60 * 1000).toISOString()},status.eq.cancelled`)
      .limit(batchSize);

    if (queryErr) {
      logger.error("Database query failed while fetching expired sessions", {
        functionName: "close-expired-live-sessions",
        error: queryErr.message,
      });
      return jsonResponse({ error: "Database query error", details: queryErr.message }, 500);
    }

    sessionsToClose = (data || []).filter((b: any) => {
      const ls = Array.isArray(b.live_sessions) ? b.live_sessions[0] : b.live_sessions;
      if (!ls) return false;
      if (ls.cleanup_status === "completed") return false;
      if (ls.cleanup_status === "in_progress") {
        const lastAttempt = ls.cleanup_last_attempt_at ? new Date(ls.cleanup_last_attempt_at).getTime() : 0;
        // Lease timeout: 5 minutes
        return now.getTime() - lastAttempt > 5 * 60 * 1000;
      }
      return true;
    });
  } catch (err: any) {
    logger.error("Exception fetching sessions to close", {
      functionName: "close-expired-live-sessions",
      error: err?.message,
    });
    return jsonResponse({ error: "Unexpected database service error" }, 500);
  }

  const results: SessionShutdownReport[] = [];

  // 5. Process each expired/cancelled session in order
  for (const item of sessionsToClose) {
    const bookingId = item.id;
    const customerId = item.customer_id;
    const panditId = item.pandit_id;
    const ls = Array.isArray(item.live_sessions) ? item.live_sessions[0] : item.live_sessions;
    const roomName = ls.room_name || `room_${bookingId}`;

    const customerIdentity = `customer_${customerId}`;
    const panditIdentity = `pandit_${panditId}`;

    // 5.1 Acquire per-booking cleanup lease in database
    try {
      await adminClient
        .from("live_sessions")
        .update({
          cleanup_status: "in_progress",
          cleanup_last_attempt_at: nowIso,
          cleanup_attempt_count: (ls.cleanup_attempt_count || 0) + 1,
        })
        .eq("booking_id", bookingId);
    } catch (leaseErr: any) {
      logger.warn("Could not acquire cleanup lease on live_session", {
        functionName: "close-expired-live-sessions",
        bookingId,
        error: leaseErr?.message,
      });
      continue;
    }

    // 5.2 Generate current revoke_token_ts acceptable to LiveKit's 60-second constraint
    const revokeTokenTs = Math.floor(now.getTime() / 1000);

    let customerRevoked = false;
    let panditRevoked = false;
    let roomDeleted = false;
    let executionError: string | undefined;

    // 5.3 Step 1: RemoveParticipant & Revoke Token for Customer
    try {
      const custRes = await removeParticipant(serverUrl, apiKey, apiSecret, {
        room: roomName,
        identity: customerIdentity,
        revokeTokenTs,
      });

      if (custRes.success || custRes.isNotFound) {
        // success or participant not found (token revocation recorded on server)
        customerRevoked = true;
      } else {
        executionError = `Customer revocation failed: ${custRes.error}`;
      }
    } catch (custErr: any) {
      executionError = `Customer revocation threw error: ${custErr?.message}`;
    }

    // 5.4 Step 2: RemoveParticipant & Revoke Token for Pandit
    try {
      const panditRes = await removeParticipant(serverUrl, apiKey, apiSecret, {
        room: roomName,
        identity: panditIdentity,
        revokeTokenTs,
      });

      if (panditRes.success || panditRes.isNotFound) {
        // success or participant not found (token revocation recorded on server)
        panditRevoked = true;
      } else {
        const pErr = `Pandit revocation failed: ${panditRes.error}`;
        executionError = executionError ? `${executionError}; ${pErr}` : pErr;
      }
    } catch (pndErr: any) {
      const pErr = `Pandit revocation threw error: ${pndErr?.message}`;
      executionError = executionError ? `${executionError}; ${pErr}` : pErr;
    }

    // 5.5 Step 3: Delete Room
    try {
      const delRes = await deleteRoom(serverUrl, apiKey, apiSecret, {
        room: roomName,
      });

      if (delRes.success || delRes.isNotFound) {
        // Room was deleted or already absent
        roomDeleted = true;
      } else {
        const dErr = `Room deletion failed: ${delRes.error}`;
        executionError = executionError ? `${executionError}; ${dErr}` : dErr;
      }
    } catch (dErr: any) {
      const delErrStr = `Room deletion threw error: ${dErr?.message}`;
      executionError = executionError ? `${executionError}; ${delErrStr}` : delErrStr;
    }

    // 5.6 Step 4: Reconcile and record terminal state in public.live_sessions
    const overallSuccess = customerRevoked && panditRevoked && roomDeleted;

    try {
      if (overallSuccess) {
        const terminalStatus = item.status === "cancelled" ? "cancelled" : "ended";
        await adminClient
          .from("live_sessions")
          .update({
            status: terminalStatus,
            actual_ended_at: nowIso,
            cleanup_status: "completed",
            cleanup_error: null,
            tokens_revoked_at: nowIso,
            room_deleted_at: nowIso,
            metadata: {
              ...(ls.metadata || {}),
              cleaned_up_at: nowIso,
              revoke_token_ts: revokeTokenTs,
              customer_revoked: true,
              pandit_revoked: true,
              room_deleted: true,
            },
          })
          .eq("booking_id", bookingId);
      } else {
        await adminClient
          .from("live_sessions")
          .update({
            cleanup_status: "failed",
            cleanup_error: executionError || "Partial shutdown failure",
          })
          .eq("booking_id", bookingId);
      }
    } catch (saveErr: any) {
      logger.error("Failed to update terminal live_sessions record", {
        functionName: "close-expired-live-sessions",
        bookingId,
        error: saveErr?.message,
      });
    }

    results.push({
      booking_id: bookingId,
      room_name: roomName,
      customer_identity: customerIdentity,
      pandit_identity: panditIdentity,
      customer_revoked: customerRevoked,
      pandit_revoked: panditRevoked,
      room_deleted: roomDeleted,
      success: overallSuccess,
      error: executionError,
    });
  }

  logger.info("Live session scheduled shutdown sweep completed", {
    functionName: "close-expired-live-sessions",
    diagnosticRequestId,
    processedCount: results.length,
    successCount: results.filter((r) => r.success).length,
    failedCount: results.filter((r) => !r.success).length,
  });

  return jsonResponse(
    {
      success: true,
      swept_at: nowIso,
      diagnostic_request_id: diagnosticRequestId,
      processed: results.length,
      results,
    },
    200
  );
}

// Top-level Deno Edge Runtime serve handler
if (
  typeof (globalThis as any).Deno !== "undefined" &&
  (globalThis as any).Deno?.serve
) {
  (globalThis as any).Deno.serve((req: Request) =>
    handleCloseExpiredLiveSessions(req)
  );
}
