// supabase/functions/_shared/livekit.ts
import { base64UrlEncode } from "./crypto.ts";
import { logger } from "./logger.ts";

export interface LiveKitServerTokenParams {
  apiKey: string;
  apiSecret: string;
  ttlSeconds?: number;
  room?: string;
}

export interface LiveKitRoomInfo {
  sid?: string;
  name: string;
  empty_timeout?: number;
  departure_timeout?: number;
  max_participants?: number;
  creation_time?: number;
  num_participants?: number;
  [key: string]: any;
}

export interface LiveKitRoomResult {
  success: boolean;
  room?: LiveKitRoomInfo;
  alreadyExists?: boolean;
  isNotFound?: boolean;
  error?: string;
  code?: string;
  status?: number;
}

export interface LiveKitRemoveResult {
  success: boolean;
  isNotFound?: boolean;
  error?: string;
  status?: number;
}

export interface LiveKitDeleteResult {
  success: boolean;
  isNotFound?: boolean;
  error?: string;
  status?: number;
}

/**
 * Normalizes LiveKit server URL from WebSocket (wss:// or ws://) to HTTP (https:// or http://)
 * so it can be queried via Twirp REST API.
 */
export function normalizeLiveKitHttpUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  return trimmed.replace(/^ws(s?):\/\//i, "http$1://");
}

/**
 * Generates an administrative LiveKit server-to-server JWT.
 * Grants roomCreate, roomAdmin, and roomList permissions.
 */
export async function generateLiveKitServerToken(
  params: LiveKitServerTokenParams
): Promise<string> {
  const { apiKey, apiSecret, ttlSeconds = 600, room } = params;
  const now = Math.floor(Date.now() / 1000);

  const header = {
    alg: "HS256",
    typ: "JWT",
  };

  const payload: Record<string, any> = {
    iss: apiKey,
    sub: apiKey,
    jti: (globalThis as any).crypto?.randomUUID
      ? (globalThis as any).crypto.randomUUID()
      : `srv_${now}_${Math.random().toString(36).substring(2, 9)}`,
    iat: now,
    nbf: now - 5,
    exp: now + ttlSeconds,
    video: {
      roomCreate: true,
      roomAdmin: true,
      roomList: true,
      ...(room ? { room } : {}),
    },
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const unsignedToken = `${encodedHeader}.${encodedPayload}`;

  const subtle = (globalThis as any).crypto?.subtle;
  if (!subtle) {
    throw new Error(
      "Web Crypto API (crypto.subtle) is not available in the current environment"
    );
  }

  const TextEncoderClass = (globalThis as any).TextEncoder;
  const encoder = new TextEncoderClass();
  const keyData = encoder.encode(apiSecret);
  const msgData = encoder.encode(unsignedToken);

  const cryptoKey = await subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signatureBuffer = await subtle.sign("HMAC", cryptoKey, msgData);
  const signatureBytes = new Uint8Array(signatureBuffer);
  const encodedSignature = base64UrlEncode(signatureBytes);

  return `${unsignedToken}.${encodedSignature}`;
}

/**
 * Explicitly creates a LiveKit room with specified empty_timeout, departure_timeout, and max_participants.
 * POST /twirp/livekit.RoomService/CreateRoom
 */
export async function createLiveKitRoom(
  serverUrl: string,
  apiKey: string,
  apiSecret: string,
  options: {
    name: string;
    emptyTimeout: number;
    departureTimeout: number;
    maxParticipants?: number;
  },
  customFetch?: typeof fetch
): Promise<LiveKitRoomResult> {
  const httpUrl = normalizeLiveKitHttpUrl(serverUrl);
  if (!httpUrl) {
    return { success: false, error: "Invalid LiveKit server URL" };
  }

  const fetchFn = customFetch ?? fetch;

  try {
    const serverToken = await generateLiveKitServerToken({
      apiKey,
      apiSecret,
      ttlSeconds: 300,
      room: options.name,
    });

    const endpoint = `${httpUrl}/twirp/livekit.RoomService/CreateRoom`;
    const requestBody = {
      name: options.name,
      empty_timeout: options.emptyTimeout,
      departure_timeout: options.departureTimeout,
      max_participants: options.maxParticipants ?? 10,
    };

    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serverToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });

    if (res.ok) {
      const data = await res.json();
      return {
        success: true,
        room: {
          sid: data.sid,
          name: data.name,
          empty_timeout: Number(data.empty_timeout ?? options.emptyTimeout),
          departure_timeout: Number(data.departure_timeout ?? options.departureTimeout),
          max_participants: Number(data.max_participants ?? options.maxParticipants ?? 10),
          creation_time: data.creation_time,
          num_participants: data.num_participants ?? 0,
        },
      };
    }

    const errorBody = await res.text();
    let parsedError: any = {};
    try {
      parsedError = JSON.parse(errorBody);
    } catch {
      // Non-JSON response
    }

    const errCode = parsedError.code || "";
    const errMsg = parsedError.msg || errorBody;

    // Detect if room already exists (HTTP 409 or Twirp code 'already_exists')
    if (
      res.status === 409 ||
      errCode === "already_exists" ||
      (typeof errMsg === "string" && errMsg.toLowerCase().includes("already exists"))
    ) {
      return {
        success: false,
        alreadyExists: true,
        code: "already_exists",
        error: errMsg,
        status: res.status,
      };
    }

    return {
      success: false,
      error: errMsg || `LiveKit CreateRoom returned HTTP ${res.status}`,
      code: errCode,
      status: res.status,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "Network error while calling LiveKit CreateRoom",
    };
  }
}

/**
 * Lists rooms or retrieves a specific room by name.
 * POST /twirp/livekit.RoomService/ListRooms
 */
export async function listLiveKitRooms(
  serverUrl: string,
  apiKey: string,
  apiSecret: string,
  options: { names?: string[] } = {},
  customFetch?: typeof fetch
): Promise<{ success: boolean; rooms: LiveKitRoomInfo[]; error?: string; status?: number }> {
  const httpUrl = normalizeLiveKitHttpUrl(serverUrl);
  if (!httpUrl) {
    return { success: false, rooms: [], error: "Invalid LiveKit server URL" };
  }

  const fetchFn = customFetch ?? fetch;

  try {
    const serverToken = await generateLiveKitServerToken({
      apiKey,
      apiSecret,
      ttlSeconds: 300,
    });

    const endpoint = `${httpUrl}/twirp/livekit.RoomService/ListRooms`;
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serverToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        names: options.names || [],
      }),
    });

    if (res.ok) {
      const data = await res.json();
      const rooms: LiveKitRoomInfo[] = (data.rooms || []).map((r: any) => ({
        sid: r.sid,
        name: r.name,
        empty_timeout: Number(r.empty_timeout ?? 0),
        departure_timeout: Number(r.departure_timeout ?? 0),
        max_participants: Number(r.max_participants ?? 0),
        creation_time: r.creation_time,
        num_participants: r.num_participants ?? 0,
      }));
      return { success: true, rooms };
    }

    const errText = await res.text();
    return {
      success: false,
      rooms: [],
      error: errText || `LiveKit ListRooms returned HTTP ${res.status}`,
      status: res.status,
    };
  } catch (err: any) {
    return {
      success: false,
      rooms: [],
      error: err?.message || "Network error while calling LiveKit ListRooms",
    };
  }
}

/**
 * Removes a participant from a LiveKit room and optionally revokes their token.
 * POST /twirp/livekit.RoomService/RemoveParticipant
 *
 * Constraints:
 * - revoke_token_ts must be a current unix timestamp in seconds (within 60s constraint).
 * - Even if participant has already disconnected, calling RemoveParticipant with revoke_token_ts
 *   ensures server-side token revocation while room exists.
 */
export async function removeLiveKitParticipant(
  serverUrl: string,
  apiKey: string,
  apiSecret: string,
  options: {
    room: string;
    identity: string;
    revokeTokenTs?: number;
  },
  customFetch?: typeof fetch
): Promise<LiveKitRemoveResult> {
  const httpUrl = normalizeLiveKitHttpUrl(serverUrl);
  if (!httpUrl) {
    return { success: false, error: "Invalid LiveKit server URL" };
  }

  const fetchFn = customFetch ?? fetch;

  try {
    const serverToken = await generateLiveKitServerToken({
      apiKey,
      apiSecret,
      ttlSeconds: 300,
      room: options.room,
    });

    const endpoint = `${httpUrl}/twirp/livekit.RoomService/RemoveParticipant`;
    const requestBody: Record<string, any> = {
      room: options.room,
      identity: options.identity,
    };

    if (options.revokeTokenTs !== undefined) {
      requestBody.revoke_token_ts = options.revokeTokenTs;
    }

    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serverToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    });

    if (res.ok) {
      return { success: true };
    }

    const errText = await res.text();
    let parsedError: any = {};
    try {
      parsedError = JSON.parse(errText);
    } catch {
      // Non-JSON response
    }

    const errCode = parsedError.code || "";
    const errMsg = parsedError.msg || errText;

    const isNotFound =
      res.status === 404 ||
      errCode === "not_found" ||
      (typeof errMsg === "string" && errMsg.toLowerCase().includes("not found"));

    return {
      success: false,
      isNotFound,
      error: errMsg || `LiveKit RemoveParticipant returned HTTP ${res.status}`,
      status: res.status,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "Network error while calling LiveKit RemoveParticipant",
    };
  }
}

/**
 * Deletes a LiveKit room, disconnecting all remaining participants.
 * POST /twirp/livekit.RoomService/DeleteRoom
 */
export async function deleteLiveKitRoom(
  serverUrl: string,
  apiKey: string,
  apiSecret: string,
  options: { room: string },
  customFetch?: typeof fetch
): Promise<LiveKitDeleteResult> {
  const httpUrl = normalizeLiveKitHttpUrl(serverUrl);
  if (!httpUrl) {
    return { success: false, error: "Invalid LiveKit server URL" };
  }

  const fetchFn = customFetch ?? fetch;

  try {
    const serverToken = await generateLiveKitServerToken({
      apiKey,
      apiSecret,
      ttlSeconds: 300,
      room: options.room,
    });

    const endpoint = `${httpUrl}/twirp/livekit.RoomService/DeleteRoom`;
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serverToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        room: options.room,
      }),
    });

    if (res.ok) {
      return { success: true };
    }

    const errText = await res.text();
    let parsedError: any = {};
    try {
      parsedError = JSON.parse(errText);
    } catch {
      // Non-JSON response
    }

    const errCode = parsedError.code || "";
    const errMsg = parsedError.msg || errText;

    const isNotFound =
      res.status === 404 ||
      errCode === "not_found" ||
      (typeof errMsg === "string" && errMsg.toLowerCase().includes("not found"));

    return {
      success: false,
      isNotFound,
      error: errMsg || `LiveKit DeleteRoom returned HTTP ${res.status}`,
      status: res.status,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "Network error while calling LiveKit DeleteRoom",
    };
  }
}

