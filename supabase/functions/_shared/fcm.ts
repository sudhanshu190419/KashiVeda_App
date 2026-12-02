// supabase/functions/_shared/fcm.ts
import { base64UrlEncode } from "./crypto.ts";

export type AndroidNotificationChannel =
  | "puja_updates"
  | "booking_reminders"
  | "astrology_insights"
  | "general_announcements";

export interface GoogleServiceAccountKey {
  type: string;
  project_id: string;
  private_key_id: string;
  private_key: string;
  client_email: string;
  client_id?: string;
  auth_uri?: string;
  token_uri?: string;
  [key: string]: unknown;
}

export interface FcmSendResult {
  success: boolean;
  messageId?: string;
  isPermanentError?: boolean;
  isTransientError?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export interface AndroidFcmMessagePayload {
  token: string;
  notification: {
    title: string;
    body: string;
  };
  data: Record<string, string>;
  android: {
    priority: "high";
    notification: {
      channel_id: AndroidNotificationChannel;
      icon: string;
      color: string;
      default_sound?: boolean;
      default_vibrate_timings?: boolean;
    };
  };
}

let cachedAccessToken: {
  token: string;
  expiresAtEpochSeconds: number;
} | null = null;

/**
 * Resets the cached access token (for testing).
 */
export function resetCachedAccessToken(): void {
  cachedAccessToken = null;
}

/**
 * Converts a PEM-formatted PKCS#8 private key to a binary DER Uint8Array.
 */
export function pemToPkcs8Der(pem: string): Uint8Array {
  const clean = pem
    .replace(/-----BEGIN[ A-Z0-9_-]+-----/g, "")
    .replace(/-----END[ A-Z0-9_-]+-----/g, "")
    .replace(/\s+/g, "");

  if (typeof (globalThis as any).Buffer !== "undefined") {
    return new Uint8Array((globalThis as any).Buffer.from(clean, "base64"));
  }
  const binary = (globalThis as any).atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Resolves the appropriate Android notification channel according to Phase 7B specification.
 */
export function resolveAndroidChannel(notificationType: string): AndroidNotificationChannel {
  if (
    notificationType === "booking.upcoming_reminder" ||
    notificationType === "booking.ritual_reminder" ||
    notificationType === "live.session_reminder"
  ) {
    return "booking_reminders";
  }
  if (
    notificationType.startsWith("astrology.") ||
    notificationType === "daily_horoscope" ||
    notificationType.startsWith("kundli.")
  ) {
    return "astrology_insights";
  }
  if (
    notificationType.startsWith("admin.announcement") ||
    notificationType.startsWith("general.announcement") ||
    notificationType === "announcement"
  ) {
    return "general_announcements";
  }
  // Default for puja/booking updates & pandit lifecycle events
  return "puja_updates";
}

/**
 * Builds an official FCM HTTP v1 payload for Android.
 * Enforces string values in data map to comply with FCM v1 validation rules.
 */
export function buildAndroidFcmPayload(params: {
  fcmToken: string;
  title: string;
  body: string;
  notificationId: string;
  type: string;
  relatedBookingId?: string | null;
  createdAt?: string | null;
}): AndroidFcmMessagePayload {
  const channelId = resolveAndroidChannel(params.type);
  return {
    token: params.fcmToken,
    notification: {
      title: params.title || "KashiVeda",
      body: params.body || "",
    },
    data: {
      notification_id: String(params.notificationId),
      type: String(params.type),
      related_booking_id: params.relatedBookingId ? String(params.relatedBookingId) : "",
      created_at: params.createdAt || new Date().toISOString(),
    },
    android: {
      priority: "high",
      notification: {
        channel_id: channelId,
        icon: "ic_notification",
        color: "#E05A1B",
        default_sound: true,
        default_vibrate_timings: true,
      },
    },
  };
}

/**
 * Generates an OAuth 2.0 Access Token for Google Firebase Cloud Messaging HTTP v1
 * using RSA-SHA256 (RS256) signature with the service account's private key via Web Crypto API.
 */
export async function getGoogleOAuthAccessToken(
  serviceAccountRaw: string | GoogleServiceAccountKey,
  fetchFn: typeof fetch = fetch,
  nowEpochSeconds?: number
): Promise<string> {
  const now = nowEpochSeconds ?? Math.floor(Date.now() / 1000);

  // Return cached token if valid for at least 5 more minutes
  if (cachedAccessToken && cachedAccessToken.expiresAtEpochSeconds > now + 300) {
    return cachedAccessToken.token;
  }

  const serviceAccount: GoogleServiceAccountKey =
    typeof serviceAccountRaw === "string" ? JSON.parse(serviceAccountRaw) : serviceAccountRaw;

  if (serviceAccount.project_id !== "kashiveda-87bf7") {
    throw new Error(
      `Service account project_id mismatch: expected 'kashiveda-87bf7', received '${serviceAccount.project_id}'`
    );
  }

  if (!serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error("Invalid service account credentials: missing client_email or private_key");
  }

  const header = {
    alg: "RS256",
    typ: "JWT",
  };

  const payload = {
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: serviceAccount.token_uri || "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now,
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const unsignedToken = `${encodedHeader}.${encodedPayload}`;

  const subtle = (globalThis as any).crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API (crypto.subtle) is not available");
  }

  const derBytes = pemToPkcs8Der(serviceAccount.private_key);
  const cryptoKey = await subtle.importKey(
    "pkcs8",
    derBytes,
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
    },
    false,
    ["sign"]
  );

  const TextEncoderClass = (globalThis as any).TextEncoder;
  const encoder = new TextEncoderClass();
  const signatureBuffer = await subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    encoder.encode(unsignedToken)
  );

  const signatureBytes = new Uint8Array(signatureBuffer);
  const encodedSignature = base64UrlEncode(signatureBytes);
  const assertion = `${unsignedToken}.${encodedSignature}`;

  const tokenEndpoint = serviceAccount.token_uri || "https://oauth2.googleapis.com/token";
  const bodyParams = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  const response = await fetchFn(tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: bodyParams.toString(),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Google OAuth2 token exchange failed [HTTP ${response.status}]: ${errorText}`);
  }

  const tokenData = await response.json();
  const accessToken = tokenData.access_token;
  const expiresIn = typeof tokenData.expires_in === "number" ? tokenData.expires_in : 3600;

  cachedAccessToken = {
    token: accessToken,
    expiresAtEpochSeconds: now + expiresIn,
  };

  return accessToken;
}

/**
 * Sends a single notification payload to FCM HTTP v1 messages:send endpoint.
 *
 * Strict Error Classification:
 * - Permanent Token Failure (isPermanentError = true): ONLY when FCM explicitly confirms
 *   the registration token is unregistered or invalid via FcmError detail (e.g. UNREGISTERED).
 * - Malformed Payloads, Project Config, Generic 400/404: isPermanentError = false.
 * - 429, 500-599, Network Errors: isTransientError = true.
 * Bounded by AbortController timeout (Finding 5).
 */
export async function sendFcmV1Message(
  projectId: string,
  accessToken: string,
  payload: AndroidFcmMessagePayload,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 8000
): Promise<FcmSendResult> {
  const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
  const controller =
    typeof (globalThis as any).AbortController !== "undefined"
      ? new (globalThis as any).AbortController()
      : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; UTF-8",
      },
      body: JSON.stringify({ message: payload }),
      signal: controller?.signal,
    });

    if (response.ok) {
      const responseData = await response.json();
      return {
        success: true,
        messageId: responseData?.name || `projects/${projectId}/messages/${Date.now()}`,
      };
    }

    const status = response.status;
    let errorData: any = {};
    try {
      errorData = await response.json();
    } catch {
      // Non-JSON response
    }

    const errorObj = errorData?.error || {};
    const errorCode = errorObj.status || `HTTP_${status}`;
    const rawErrorMessage = errorObj.message || `FCM HTTP ${status}`;

    // Sanitize error message to prevent registration token exposure in logs
    const sanitizedErrorMessage = rawErrorMessage.replace(
      /projects\/[^\s]+|\b[a-zA-Z0-9_-]{100,}\b/g,
      "[REDACTED_FCM_REF]"
    );

    let isPermanent = false;
    let isTransient = false;

    // Inspect FCM-specific error details array and @type
    const details = Array.isArray(errorObj.details) ? errorObj.details : [];
    const fcmErrorDetail = details.find(
      (d: any) =>
        d &&
        typeof d === "object" &&
        d["@type"] === "type.googleapis.com/google.firebase.fcm.v1.FcmError"
    );

    const fcmErrorCode = fcmErrorDetail?.errorCode;

    if (fcmErrorCode === "UNREGISTERED") {
      // Explicit FCM confirmation that the registration token has expired or app was uninstalled
      isPermanent = true;
    } else if (
      fcmErrorCode === "INVALID_ARGUMENT" &&
      rawErrorMessage.toLowerCase().includes("registration token")
    ) {
      // Explicit FCM confirmation that the token string is not a valid FCM token
      isPermanent = true;
    } else if (status === 429 || (status >= 500 && status <= 599)) {
      // Rate limiting or Google infrastructure error: retryable
      isTransient = true;
    } else if (status === 401 || status === 403) {
      // OAuth credentials or permissions error
      isTransient = true;
    } else {
      // Malformed payload or generic project error: DO NOT deactivate token
      isPermanent = false;
      isTransient = false;
    }

    return {
      success: false,
      isPermanentError: isPermanent,
      isTransientError: isTransient,
      errorCode: fcmErrorCode || errorCode,
      errorMessage: sanitizedErrorMessage,
    };
  } catch (netErr: any) {
    const isTimeout = netErr?.name === "AbortError" || netErr?.message?.includes("aborted");
    return {
      success: false,
      isPermanentError: false,
      isTransientError: true,
      errorCode: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
      errorMessage: isTimeout
        ? `FCM HTTP request timed out after ${timeoutMs}ms`
        : netErr?.message || "Network error dispatching FCM request",
    };
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}
