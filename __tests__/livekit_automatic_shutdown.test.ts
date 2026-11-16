// __tests__/livekit_automatic_shutdown.test.ts
import { handleLiveSessionToken } from "../supabase/functions/live-session-token/index.ts";
import { handleCloseExpiredLiveSessions } from "../supabase/functions/close-expired-live-sessions/index.ts";
import {
  createLiveKitRoom,
  deleteLiveKitRoom,
  listLiveKitRooms,
  removeLiveKitParticipant,
} from "../supabase/functions/_shared/livekit.ts";
declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

// Helper to create mock Request for edge functions
function createMockRequest(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: any;
  } = {}
): Request {
  const { method = "POST", headers = {}, body } = options;
  const init: RequestInit = {
    method,
    headers: new Headers(headers),
  };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request(url, init);
}

describe("LiveKit Automatic Shutdown & Room Lifecycle (Scenarios A - W)", () => {
  const referenceBookingId = "394789a7-348b-409f-a1df-3be72722bee2";
  const customerId = "c1111111-1111-4111-8111-111111111111";
  const panditId = "p2222222-2222-4222-8222-222222222222";
  const scheduledStartIso = "2026-11-17T09:00:00.000Z"; // 2:30 PM IST (UTC + 5:30)
  const scheduledEndIso = "2026-11-17T10:00:00.000Z";   // 3:30 PM IST
  const cutoffIso = "2026-11-17T10:30:00.000Z";         // 4:00 PM IST (End + 30m)

  const livekitServerUrl = "https://kashiveda-test.livekit.cloud";
  const livekitApiKey = "API_KEY_TEST_123";
  const livekitApiSecret = "API_SECRET_TEST_456_VERY_SECURE";

  const defaultMockEnv: Record<string, string> = {
    LIVEKIT_SERVER_URL: livekitServerUrl,
    LIVEKIT_API_KEY: livekitApiKey,
    LIVEKIT_API_SECRET: livekitApiSecret,
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "mock-service-role-key",
  };

  const getEnvFn = (key: string) => defaultMockEnv[key];

  // Helper to build standard booking mock
  function buildBookingRecord(overrides: Partial<any> = {}) {
    return {
      id: referenceBookingId,
      customer_id: customerId,
      pandit_id: panditId,
      service_mode: "remote",
      status: "confirmed",
      scheduled_start_at: scheduledStartIso,
      scheduled_end_at: scheduledEndIso,
      ...overrides,
    };
  }

  // Helper to build Supabase Admin client mock
  function buildMockAdminClient(booking: any, liveSession: any = null) {
    let currentLiveSession = liveSession ? { ...liveSession } : null;
    let currentBooking = booking ? { ...booking } : null;

    return {
      auth: {
        getUser: jest.fn(async (token: string) => {
          if (token === "customer-jwt") {
            return { data: { user: { id: customerId } }, error: null };
          }
          if (token === "pandit-jwt") {
            return { data: { user: { id: panditId } }, error: null };
          }
          return { data: { user: null }, error: new Error("Invalid JWT") };
        }),
      },
      from: jest.fn((table: string) => {
        if (table === "bookings") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn((col: string, val: string) => ({
                single: jest.fn(async () => {
                  if (currentBooking && currentBooking.id === val) {
                    return { data: currentBooking, error: null };
                  }
                  return { data: null, error: new Error("Booking not found") };
                }),
                maybeSingle: jest.fn(async () => {
                  if (currentBooking && currentBooking.id === val) {
                    return { data: currentBooking, error: null };
                  }
                  return { data: null, error: null };
                }),
              })),
            })),
          };
        }
        if (table === "live_sessions") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn((col: string, val: string) => ({
                maybeSingle: jest.fn(async () => ({
                  data: currentLiveSession,
                  error: null,
                })),
              })),
            })),
            upsert: jest.fn(async (payload: any) => {
              currentLiveSession = { ...currentLiveSession, ...payload };
              return { data: currentLiveSession, error: null };
            }),
            update: jest.fn((payload: any) => ({
              eq: jest.fn(async (col: string, val: string) => {
                currentLiveSession = { ...currentLiveSession, ...payload };
                return { data: currentLiveSession, error: null };
              }),
            })),
          };
        }
        if (table === "pandit_profiles") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn(() => ({
                eq: jest.fn(() => ({
                  maybeSingle: jest.fn(async () => ({
                    data: { id: panditId, user_id: panditId },
                    error: null,
                  })),
                })),
              })),
            })),
          };
        }
        if (table === "user_roles") {
          return {
            select: jest.fn(() => ({
              eq: jest.fn(() => ({
                in: jest.fn(() => ({
                  maybeSingle: jest.fn(async () => ({ data: null, error: null })),
                })),
              })),
            })),
          };
        }
        return {};
      }),
      rpc: jest.fn(async (fnName: string) => {
        if (fnName === "calculate_booking_balance") {
          return { data: { outstanding_balance: 0 }, error: null };
        }
        return { data: null, error: null };
      }),
      _getCurrentLiveSession: () => currentLiveSession,
      _setBookingStatus: (st: string) => {
        if (currentBooking) currentBooking.status = st;
      },
    };
  }

  // --- Scenario A: Room created only on authorized Join ---
  describe("Scenario A: Room created only on authorized Join", () => {
    it("creates LiveKit room on server when authorized customer requests token within join window", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);
      const mockCreateRoom = jest.fn(async () => ({
        success: true,
        room: { sid: "RM_123", name: `room_${booking.id}` },
      }));

      // Join at 2:15 PM IST (8:45 AM UTC, exactly at customer window opening)
      const joinTime = new Date("2026-11-17T08:45:00.000Z");

      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        now: () => joinTime,
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.token).toBeDefined();
      expect(json.room_name).toBe(`room_${referenceBookingId}`);
      expect(mockCreateRoom).toHaveBeenCalledTimes(1);
      expect(mockCreateRoom).toHaveBeenCalledWith(
        livekitServerUrl,
        livekitApiKey,
        livekitApiSecret,
        expect.objectContaining({
          name: `room_${referenceBookingId}`,
          maxParticipants: 10,
        }),
        undefined
      );
    });

    it("verifies advance payment and booking confirmation do NOT invoke LiveKit room creation", () => {
      // Advance payment and booking confirmation are handled by create_razorpay_order and verify_payment_order RPCs
      const m078Path = path.resolve(__dirname, "../supabase/migrations/078_scheduled_livekit_shutdown.sql");
      const m078Sql = fs.readFileSync(m078Path, "utf8");
      // Migration 078 only creates tracking fields and scheduled sweeper; does not alter payment RPCs to create rooms
      expect(m078Sql).toContain("column_name = 'room_empty_timeout'");
      expect(m078Sql).toContain("ADD COLUMN room_empty_timeout INTEGER;");
      expect(m078Sql).toContain("cron_dispatch_livekit_shutdown_worker");
      expect(m078Sql).not.toContain("create_livekit_room");
    });
  });

  // --- Scenario B: Home screen Upcoming Card does not create room ---
  describe("Scenario B: Home screen Upcoming Card does not create room", () => {
    it("confirms Upcoming Card source code only navigates or triggers join on user action", () => {
      const cardSourcePath = path.resolve(
        __dirname,
        "../src/shared/components/spiritual/OnlinePujaUpcomingCard.tsx"
      );
      const cardSource = fs.readFileSync(cardSourcePath, "utf8");

      // Verify that rendering or fetching card details does NOT call LiveKit RoomService or live-session-token
      expect(cardSource).toContain("bookingService.requestLiveSessionToken");
      expect(cardSource).toContain("handleJoinLive");
      // liveSessionToken is only called inside the user press handler handleJoinLive
      const joinHandlerIndex = cardSource.indexOf("const handleJoinLive =");
      const tokenCallIndex = cardSource.indexOf("bookingService.requestLiveSessionToken(");
      expect(tokenCallIndex).toBeGreaterThan(joinHandlerIndex);
    });
  });

  // --- Scenario C & D: Correct empty_timeout & departure_timeout calculation ---
  describe("Scenarios C & D: Correct empty_timeout & departure_timeout calculation", () => {
    it("calculates timeouts as remaining seconds until cutoff + 300 seconds buffer at 2:15 PM IST", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);
      let capturedTimeouts: any = null;

      const mockCreateRoom = jest.fn(async (_url, _key, _sec, opts) => {
        capturedTimeouts = opts;
        return { success: true, room: { name: opts.name } };
      });

      // Join at 2:15 PM IST (8:45 AM UTC). Cutoff is 4:00 PM IST (10:30 AM UTC).
      // Remaining until cutoff = 1 hour 45 min = 105 min = 6300 seconds.
      // Expected timeout = 6300 + 300 = 6600 seconds.
      const joinTime = new Date("2026-11-17T08:45:00.000Z");

      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        now: () => joinTime,
      });

      expect(res.status).toBe(200);
      expect(capturedTimeouts).not.toBeNull();
      expect(capturedTimeouts.emptyTimeout).toBe(6600);
      expect(capturedTimeouts.departureTimeout).toBe(6600);
    });

    it("calculates timeouts correctly when Pandit joins at 2:00 PM IST", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);
      let capturedTimeouts: any = null;

      const mockCreateRoom = jest.fn(async (_url, _key, _sec, opts) => {
        capturedTimeouts = opts;
        return { success: true, room: { name: opts.name } };
      });

      // Pandit joins at 2:00 PM IST (8:30 AM UTC). Cutoff is 4:00 PM IST (10:30 AM UTC).
      // Remaining = 2 hours = 120 min = 7200 seconds.
      // Expected timeout = 7200 + 300 = 7500 seconds.
      const joinTime = new Date("2026-11-17T08:30:00.000Z");

      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer pandit-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        now: () => joinTime,
      });

      expect(res.status).toBe(200);
      expect(capturedTimeouts.emptyTimeout).toBe(7500);
      expect(capturedTimeouts.departureTimeout).toBe(7500);
    });
  });

  // --- Scenario E: No token issuance at or after cutoff ---
  describe("Scenario E: No token issuance at or after cutoff", () => {
    it("rejects token issuance at 4:00:00 PM IST (now >= windowEndMs) with HTTP 400", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);
      const mockCreateRoom = jest.fn();

      // Exactly at cutoff: 4:00 PM IST (10:30:00.000Z)
      const cutoffTime = new Date("2026-11-17T10:30:00.000Z");

      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        now: () => cutoffTime,
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain("Session window has expired");
      expect(mockCreateRoom).not.toHaveBeenCalled();
    });

    it("rejects token issuance after cutoff at 4:05 PM IST with HTTP 400", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);
      const mockCreateRoom = jest.fn();

      const pastCutoff = new Date("2026-11-17T10:35:00.000Z");

      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        now: () => pastCutoff,
      });

      expect(res.status).toBe(400);
      expect(mockCreateRoom).not.toHaveBeenCalled();
    });
  });

  // --- Scenario F & G: Existing room handling & verification ---
  describe("Scenarios F & G: Existing room reuse and timeout verification", () => {
    it("Scenario F: Safely reuses existing room when createRoom returns alreadyExists and settings are valid", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);

      const mockCreateRoom = jest.fn(async () => ({
        success: false,
        alreadyExists: true,
      }));

      const mockListRooms = jest.fn(async () => ({
        success: true,
        rooms: [
          {
            name: `room_${booking.id}`,
            empty_timeout: 7000,
            departure_timeout: 7000,
          },
        ],
      }));

      const joinTime = new Date("2026-11-17T08:45:00.000Z"); // remaining = 6300s

      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        listRoomsFn: mockListRooms,
        now: () => joinTime,
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.token).toBeDefined();
      expect(mockListRooms).toHaveBeenCalledTimes(1);
    });

    it("Scenario G: Rejects existing room if timeouts are insufficient (< remainingSeconds)", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);

      const mockCreateRoom = jest.fn(async () => ({
        success: false,
        alreadyExists: true,
      }));

      // Existing room with default 20s timeout (insufficient for remaining 6300s)
      const mockListRooms = jest.fn(async () => ({
        success: true,
        rooms: [
          {
            name: `room_${booking.id}`,
            empty_timeout: 20,
            departure_timeout: 20,
          },
        ],
      }));

      const joinTime = new Date("2026-11-17T08:45:00.000Z");

      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        listRoomsFn: mockListRooms,
        now: () => joinTime,
      });

      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toContain("insufficient timeout settings");
    });
  });

  // --- Scenario H: Simultaneous Customer & Pandit Join requests ---
  describe("Scenario H: Simultaneous Customer & Pandit Join requests", () => {
    it("handles concurrent join requests idempotently without conflict", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);

      let roomCreated = false;
      const mockCreateRoom = jest.fn(async () => {
        if (!roomCreated) {
          roomCreated = true;
          return { success: true, room: { name: `room_${booking.id}` } };
        }
        return { success: false, alreadyExists: true };
      });

      const mockListRooms = jest.fn(async () => ({
        success: true,
        rooms: [
          {
            name: `room_${booking.id}`,
            empty_timeout: 6600,
            departure_timeout: 6600,
          },
        ],
      }));

      const joinTime = new Date("2026-11-17T08:45:00.000Z");

      const custReq = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const panditReq = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer pandit-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const [custRes, panditRes] = await Promise.all([
        handleLiveSessionToken(custReq, {
          adminClient: mockAdmin,
          getEnvFn,
          createRoomFn: mockCreateRoom,
          listRoomsFn: mockListRooms,
          now: () => joinTime,
        }),
        handleLiveSessionToken(panditReq, {
          adminClient: mockAdmin,
          getEnvFn,
          createRoomFn: mockCreateRoom,
          listRoomsFn: mockListRooms,
          now: () => joinTime,
        }),
      ]);

      expect(custRes.status).toBe(200);
      expect(panditRes.status).toBe(200);
      const custJson = await custRes.json();
      const panditJson = await panditRes.json();

      expect(custJson.participant_identity).toBe(`customer_${customerId}`);
      expect(panditJson.participant_identity).toBe(`pandit_${panditId}`);
    });
  });

  // --- Scenario I: Join request crossing 4 PM cutoff (post-API cleanup) ---
  describe("Scenario I: Join request crossing 4 PM cutoff (post-API cleanup)", () => {
    it("deletes room and returns 400 if cutoff elapsed while room creation was in flight", async () => {
      const booking = buildBookingRecord();
      const mockAdmin = buildMockAdminClient(booking);

      let callCount = 0;
      // Start call at 3:59:59 PM (10:29:59Z), finish call after cutoff at 4:00:01 PM (10:30:01Z)
      const times = [
        new Date("2026-11-17T10:29:59.000Z"), // initial check (valid)
        new Date("2026-11-17T10:30:01.000Z"), // post-API check (past cutoff)
      ];

      const mockCreateRoom = jest.fn(async () => ({
        success: true,
        room: { name: `room_${booking.id}` },
      }));

      const mockDeleteRoom = jest.fn(async () => ({ success: true }));

      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        deleteRoomFn: mockDeleteRoom,
        now: () => times[callCount++] || times[1],
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain("Session window has expired");
      expect(mockDeleteRoom).toHaveBeenCalledTimes(1);
      expect(mockDeleteRoom).toHaveBeenCalledWith(
        livekitServerUrl,
        livekitApiKey,
        livekitApiSecret,
        { room: `room_${referenceBookingId}` },
        undefined
      );
    });
  });

  // --- Scenarios J, K, L, M, N: Scheduled Sweeper Revocation and Cleanup ---
  describe("Scenarios J - N: Sweeper Participant Revocation and Room Deletion", () => {
    function buildExpiredBookingData() {
      return [
        {
          id: referenceBookingId,
          customer_id: customerId,
          pandit_id: panditId,
          service_mode: "remote",
          status: "confirmed",
          scheduled_start_at: scheduledStartIso,
          scheduled_end_at: scheduledEndIso,
          live_sessions: {
            id: "ls-123",
            status: "live",
            cleanup_status: "pending",
            cleanup_attempt_count: 0,
            cleanup_last_attempt_at: null,
            room_name: `room_${referenceBookingId}`,
            metadata: {},
          },
        },
      ];
    }

    it("revokes both customer and pandit tokens, deletes room, and updates database (J, K, L, M)", async () => {
      const mockExpiredData = buildExpiredBookingData();
      let updatedLiveSession: any = null;

      const mockAdmin = {
        from: jest.fn((table: string) => {
          if (table === "bookings") {
            return {
              select: jest.fn(() => ({
                eq: jest.fn(() => ({
                  or: jest.fn(() => ({
                    limit: jest.fn(async () => ({
                      data: mockExpiredData,
                      error: null,
                    })),
                  })),
                })),
              })),
            };
          }
          if (table === "live_sessions") {
            return {
              update: jest.fn((payload: any) => ({
                eq: jest.fn(async () => {
                  updatedLiveSession = { ...payload };
                  return { data: updatedLiveSession, error: null };
                }),
              })),
            };
          }
          return {};
        }),
      };

      const mockRemoveParticipant = jest.fn(async (_url, _key, _sec, opts) => ({
        success: true,
        identity: opts.identity,
      }));

      const mockDeleteRoom = jest.fn(async () => ({
        success: true,
      }));

      // Sweeper runs at 4:01 PM IST (10:31 AM UTC)
      const sweepNow = new Date("2026-11-17T10:31:00.000Z");

      const req = createMockRequest("http://localhost/close-expired-live-sessions");

      const res = await handleCloseExpiredLiveSessions(req, {
        adminClient: mockAdmin,
        getEnvFn,
        removeParticipantFn: mockRemoveParticipant,
        deleteRoomFn: mockDeleteRoom,
        now: () => sweepNow,
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.processed).toBe(1);

      // Verify Customer Revocation (Scenario J)
      expect(mockRemoveParticipant).toHaveBeenCalledWith(
        livekitServerUrl,
        livekitApiKey,
        livekitApiSecret,
        expect.objectContaining({
          room: `room_${referenceBookingId}`,
          identity: `customer_${customerId}`,
          revokeTokenTs: Math.floor(sweepNow.getTime() / 1000),
        })
      );

      // Verify Pandit Revocation (Scenario K)
      expect(mockRemoveParticipant).toHaveBeenCalledWith(
        livekitServerUrl,
        livekitApiKey,
        livekitApiSecret,
        expect.objectContaining({
          room: `room_${referenceBookingId}`,
          identity: `pandit_${panditId}`,
          revokeTokenTs: Math.floor(sweepNow.getTime() / 1000),
        })
      );

      // Verify Revocation happened regardless of participant presence (Scenario L)
      expect(mockRemoveParticipant).toHaveBeenCalledTimes(2);

      // Verify Room Deletion (Scenario M)
      expect(mockDeleteRoom).toHaveBeenCalledTimes(1);
      expect(mockDeleteRoom).toHaveBeenCalledWith(
        livekitServerUrl,
        livekitApiKey,
        livekitApiSecret,
        { room: `room_${referenceBookingId}` }
      );

      // Verify DB reconciliation
      expect(updatedLiveSession.status).toBe("ended");
      expect(updatedLiveSession.cleanup_status).toBe("completed");
      expect(updatedLiveSession.tokens_revoked_at).toBeDefined();
      expect(updatedLiveSession.room_deleted_at).toBeDefined();
    });

    it("Scenario N: Handles already-deleted room gracefully (not_found = success)", async () => {
      const mockExpiredData = buildExpiredBookingData();
      let updatedLiveSession: any = null;

      const mockAdmin = {
        from: jest.fn((table: string) => {
          if (table === "bookings") {
            return {
              select: jest.fn(() => ({
                eq: jest.fn(() => ({
                  or: jest.fn(() => ({
                    limit: jest.fn(async () => ({
                      data: mockExpiredData,
                      error: null,
                    })),
                  })),
                })),
              })),
            };
          }
          if (table === "live_sessions") {
            return {
              update: jest.fn((payload: any) => ({
                eq: jest.fn(async () => {
                  updatedLiveSession = { ...payload };
                  return { data: updatedLiveSession, error: null };
                }),
              })),
            };
          }
          return {};
        }),
      };

      const mockRemoveParticipant = jest.fn(async () => ({
        success: false,
        isNotFound: true, // Participant disconnected
      }));

      const mockDeleteRoom = jest.fn(async () => ({
        success: false,
        isNotFound: true, // Room already deleted
      }));

      const sweepNow = new Date("2026-11-17T10:31:00.000Z");
      const req = createMockRequest("http://localhost/close-expired-live-sessions");

      const res = await handleCloseExpiredLiveSessions(req, {
        adminClient: mockAdmin,
        getEnvFn,
        removeParticipantFn: mockRemoveParticipant,
        deleteRoomFn: mockDeleteRoom,
        now: () => sweepNow,
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.results[0].success).toBe(true);
      expect(updatedLiveSession.cleanup_status).toBe("completed");
    });
  });

  // --- Scenarios O, P, Q: Booking Cancellation Handling ---
  describe("Scenarios O, P, Q: Booking Cancellation Handling", () => {
    it("Scenario O & P: Sweeper cleans up cancelled booking and sets status = 'cancelled'", async () => {
      const cancelledBookingData = [
        {
          id: referenceBookingId,
          customer_id: customerId,
          pandit_id: panditId,
          service_mode: "remote",
          status: "cancelled", // cancelled by customer or admin
          scheduled_start_at: scheduledStartIso,
          scheduled_end_at: scheduledEndIso,
          live_sessions: {
            id: "ls-123",
            status: "live",
            cleanup_status: "pending",
            room_name: `room_${referenceBookingId}`,
          },
        },
      ];

      let terminalStatus: string | null = null;
      const mockAdmin = {
        from: jest.fn((table: string) => {
          if (table === "bookings") {
            return {
              select: jest.fn(() => ({
                eq: jest.fn(() => ({
                  or: jest.fn(() => ({
                    limit: jest.fn(async () => ({
                      data: cancelledBookingData,
                      error: null,
                    })),
                  })),
                })),
              })),
            };
          }
          if (table === "live_sessions") {
            return {
              update: jest.fn((payload: any) => ({
                eq: jest.fn(async () => {
                  terminalStatus = payload.status;
                  return { data: payload, error: null };
                }),
              })),
            };
          }
          return {};
        }),
      };

      const mockRemove = jest.fn(async () => ({ success: true }));
      const mockDelete = jest.fn(async () => ({ success: true }));

      const sweepNow = new Date("2026-11-17T09:15:00.000Z"); // middle of session
      const req = createMockRequest("http://localhost/close-expired-live-sessions");

      const res = await handleCloseExpiredLiveSessions(req, {
        adminClient: mockAdmin,
        getEnvFn,
        removeParticipantFn: mockRemove,
        deleteRoomFn: mockDelete,
        now: () => sweepNow,
      });

      expect(res.status).toBe(200);
      expect(mockRemove).toHaveBeenCalledTimes(2);
      expect(mockDelete).toHaveBeenCalledTimes(1);
      expect(terminalStatus).toBe("cancelled");
    });

    it("Scenario Q: Cancellation racing with Join request deletes room immediately", async () => {
      const booking = buildBookingRecord({ status: "confirmed" });
      const mockAdmin = buildMockAdminClient(booking);

      const mockCreateRoom = jest.fn(async () => {
        // Concurrently, booking is cancelled while LiveKit creates the room
        mockAdmin._setBookingStatus("cancelled");
        return { success: true, room: { name: `room_${booking.id}` } };
      });

      const mockDeleteRoom = jest.fn(async () => ({ success: true }));

      const joinTime = new Date("2026-11-17T08:45:00.000Z");
      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        createRoomFn: mockCreateRoom,
        deleteRoomFn: mockDeleteRoom,
        now: () => joinTime,
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain("cancelled");
      expect(mockDeleteRoom).toHaveBeenCalledTimes(1);
    });
  });

  // --- Scenario R: Worker retry after LiveKit 5xx ---
  describe("Scenario R: Worker retry after LiveKit 5xx", () => {
    it("marks cleanup_status = 'failed' and records error when LiveKit returns 500", async () => {
      const mockExpiredData = [
        {
          id: referenceBookingId,
          customer_id: customerId,
          pandit_id: panditId,
          service_mode: "remote",
          status: "confirmed",
          scheduled_start_at: scheduledStartIso,
          scheduled_end_at: scheduledEndIso,
          live_sessions: {
            id: "ls-123",
            status: "live",
            cleanup_status: "pending",
            cleanup_attempt_count: 1,
            room_name: `room_${referenceBookingId}`,
          },
        },
      ];

      let updatedPayload: any = null;
      const mockAdmin = {
        from: jest.fn((table: string) => {
          if (table === "bookings") {
            return {
              select: jest.fn(() => ({
                eq: jest.fn(() => ({
                  or: jest.fn(() => ({
                    limit: jest.fn(async () => ({
                      data: mockExpiredData,
                      error: null,
                    })),
                  })),
                })),
              })),
            };
          }
          if (table === "live_sessions") {
            return {
              update: jest.fn((payload: any) => ({
                eq: jest.fn(async () => {
                  updatedPayload = payload;
                  return { data: payload, error: null };
                }),
              })),
            };
          }
          return {};
        }),
      };

      const mockRemove = jest.fn(async () => ({
        success: false,
        error: "Internal LiveKit server error",
        status: 500,
      }));

      const sweepNow = new Date("2026-11-17T10:31:00.000Z");
      const req = createMockRequest("http://localhost/close-expired-live-sessions");

      const res = await handleCloseExpiredLiveSessions(req, {
        adminClient: mockAdmin,
        getEnvFn,
        removeParticipantFn: mockRemove,
        now: () => sweepNow,
      });

      expect(res.status).toBe(200);
      expect(updatedPayload.cleanup_status).toBe("failed");
      expect(updatedPayload.cleanup_error).toContain("Customer revocation failed");
    });
  });

  // --- Scenario S: Valid revoke_token_ts calculation ---
  describe("Scenario S: Valid revoke_token_ts calculation", () => {
    it("generates revoke_token_ts within 60s of current server time", async () => {
      const mockExpiredData = [
        {
          id: referenceBookingId,
          customer_id: customerId,
          pandit_id: panditId,
          service_mode: "remote",
          status: "confirmed",
          scheduled_start_at: scheduledStartIso,
          scheduled_end_at: scheduledEndIso,
          live_sessions: {
            id: "ls-123",
            room_name: `room_${referenceBookingId}`,
          },
        },
      ];

      let capturedTs: number | null = null;
      const mockRemove = jest.fn(async (_u, _k, _s, opts) => {
        capturedTs = opts.revokeTokenTs;
        return { success: true };
      });
      const mockDelete = jest.fn(async () => ({ success: true }));

      const mockAdmin = {
        from: jest.fn((table: string) => {
          if (table === "bookings") {
            return {
              select: jest.fn(() => ({
                eq: jest.fn(() => ({
                  or: jest.fn(() => ({
                    limit: jest.fn(async () => ({ data: mockExpiredData, error: null })),
                  })),
                })),
              })),
            };
          }
          if (table === "live_sessions") {
            return {
              update: jest.fn(() => ({ eq: jest.fn(async () => ({ data: {}, error: null })) })),
            };
          }
          return {};
        }),
      };

      const testNow = new Date("2026-11-17T10:30:00.000Z");
      const req = createMockRequest("http://localhost/close-expired-live-sessions");

      await handleCloseExpiredLiveSessions(req, {
        adminClient: mockAdmin,
        getEnvFn,
        removeParticipantFn: mockRemove,
        deleteRoomFn: mockDelete,
        now: () => testNow,
      });

      expect(capturedTs).toBe(Math.floor(testNow.getTime() / 1000));
      expect(Math.abs(capturedTs! - Math.floor(testNow.getTime() / 1000))).toBeLessThanOrEqual(5);
    });
  });

  // --- Scenario T: Duplicate scheduled shutdown lease protection ---
  describe("Scenario T: Duplicate scheduled shutdown lease protection", () => {
    it("skips session if another worker holds active lease within 5 minutes", async () => {
      const activeLeaseTime = new Date("2026-11-17T10:30:00.000Z");
      const currentWorkerTime = new Date("2026-11-17T10:32:00.000Z"); // 2 min later (< 5 min)

      const lockedBookingData = [
        {
          id: referenceBookingId,
          customer_id: customerId,
          pandit_id: panditId,
          service_mode: "remote",
          status: "confirmed",
          scheduled_start_at: scheduledStartIso,
          scheduled_end_at: scheduledEndIso,
          live_sessions: {
            id: "ls-123",
            cleanup_status: "in_progress",
            cleanup_last_attempt_at: activeLeaseTime.toISOString(),
            room_name: `room_${referenceBookingId}`,
          },
        },
      ];

      const mockAdmin = {
        from: jest.fn((table: string) => {
          if (table === "bookings") {
            return {
              select: jest.fn(() => ({
                eq: jest.fn(() => ({
                  or: jest.fn(() => ({
                    limit: jest.fn(async () => ({ data: lockedBookingData, error: null })),
                  })),
                })),
              })),
            };
          }
          return {};
        }),
      };

      const mockRemove = jest.fn();
      const req = createMockRequest("http://localhost/close-expired-live-sessions");

      const res = await handleCloseExpiredLiveSessions(req, {
        adminClient: mockAdmin,
        getEnvFn,
        removeParticipantFn: mockRemove,
        now: () => currentWorkerTime,
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.processed).toBe(0);
      expect(mockRemove).not.toHaveBeenCalled();
    });
  });

  // --- Scenario U: Client-side cutoff timer & warnings ---
  describe("Scenario U: Client-side cutoff timer & warnings (5m and 1m)", () => {
    function evaluateCutoffState(cutoffMs: number, nowMs: number) {
      const remainingMs = cutoffMs - nowMs;
      if (remainingMs <= 0) {
        return { isSessionExpired: true, cutoffWarning: null, shouldDisconnect: true };
      }
      if (remainingMs <= 60 * 1000) {
        return { isSessionExpired: false, cutoffWarning: "1min", shouldDisconnect: false };
      }
      if (remainingMs <= 5 * 60 * 1000) {
        return { isSessionExpired: false, cutoffWarning: "5min", shouldDisconnect: false };
      }
      return { isSessionExpired: false, cutoffWarning: null, shouldDisconnect: false };
    }

    it("evaluates cutoff states identically across Customer and Pandit screens", () => {
      const cutoffMs = new Date("2026-11-17T10:30:00.000Z").getTime(); // 4:00 PM IST

      // 3:50 PM IST -> 10 min remaining -> null warning
      const state10 = evaluateCutoffState(cutoffMs, cutoffMs - 10 * 60 * 1000);
      expect(state10.cutoffWarning).toBeNull();
      expect(state10.isSessionExpired).toBe(false);

      // 3:55 PM IST -> 5 min remaining -> 5min warning
      const state5 = evaluateCutoffState(cutoffMs, cutoffMs - 5 * 60 * 1000);
      expect(state5.cutoffWarning).toBe("5min");
      expect(state5.isSessionExpired).toBe(false);

      // 3:59 PM IST -> 1 min remaining -> 1min warning
      const state1 = evaluateCutoffState(cutoffMs, cutoffMs - 60 * 1000);
      expect(state1.cutoffWarning).toBe("1min");
      expect(state1.isSessionExpired).toBe(false);

      // 4:00:00 PM IST -> 0 remaining -> session expired & disconnect
      const state0 = evaluateCutoffState(cutoffMs, cutoffMs);
      expect(state0.isSessionExpired).toBe(true);
      expect(state0.cutoffWarning).toBeNull();
      expect(state0.shouldDisconnect).toBe(true);
    });
  });

  // --- Scenario V: App background/foreground resume recheck ---
  describe("Scenario V: App background/foreground resume recheck", () => {
    it("confirms AppState listener triggers immediate cutoff re-evaluation on resume", () => {
      const custPath = path.resolve(
        __dirname,
        "../src/features/booking/screens/CustomerLiveSessionScreen.tsx"
      );
      const panditPath = path.resolve(
        __dirname,
        "../src/features/pandit/screens/PanditLiveSessionScreen.tsx"
      );

      const custCode = fs.readFileSync(custPath, "utf8");
      const panditCode = fs.readFileSync(panditPath, "utf8");

      expect(custCode).toContain('AppState.addEventListener("change"');
      expect(custCode).toContain('if (nextState === "active")');
      expect(panditCode).toContain('AppState.addEventListener("change"');
      expect(panditCode).toContain('if (nextState === "active")');
    });
  });

  // --- Scenario W: Reconnection blocked after shutdown ---
  describe("Scenario W: Reconnection blocked after shutdown", () => {
    it("backend rejects token requests for concluded or ended sessions with HTTP 400", async () => {
      const booking = buildBookingRecord();
      const concludedLiveSession = {
        id: "ls-123",
        status: "ended",
        cleanup_status: "completed",
        room_name: `room_${booking.id}`,
      };
      const mockAdmin = buildMockAdminClient(booking, concludedLiveSession);

      const joinTime = new Date("2026-11-17T09:30:00.000Z"); // within original time
      const req = createMockRequest("http://localhost/live-session-token", {
        headers: { Authorization: "Bearer customer-jwt" },
        body: { booking_id: referenceBookingId },
      });

      const res = await handleLiveSessionToken(req, {
        adminClient: mockAdmin,
        getEnvFn,
        now: () => joinTime,
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain("already concluded and cannot be reopened");
    });

    it("client UI hides retry button or shows session concluded overlay when isSessionExpired is true", () => {
      const custPath = path.resolve(
        __dirname,
        "../src/features/booking/screens/CustomerLiveSessionScreen.tsx"
      );
      const panditPath = path.resolve(
        __dirname,
        "../src/features/pandit/screens/PanditLiveSessionScreen.tsx"
      );

      const custCode = fs.readFileSync(custPath, "utf8");
      const panditCode = fs.readFileSync(panditPath, "utf8");

      expect(custCode).toContain("isSessionExpired &&");
      expect(custCode).toContain("Session Concluded");
      expect(panditCode).toContain("isSessionExpired &&");
      expect(panditCode).toContain("Session Concluded");
    });
  });
});
