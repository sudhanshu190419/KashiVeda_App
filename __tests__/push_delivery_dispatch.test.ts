// __tests__/push_delivery_dispatch.test.ts
import { generateKeyPairSync } from "crypto";
import {
  buildAndroidFcmPayload,
  getGoogleOAuthAccessToken,
  pemToPkcs8Der,
  resetCachedAccessToken,
  resolveAndroidChannel,
  sendFcmV1Message,
} from "../supabase/functions/_shared/fcm.ts";
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_DEVICE_LEASE_SECONDS,
  DEFAULT_VISIBILITY_TIMEOUT_SECONDS,
  dispatchPushNotifications,
  handleDispatchPushNotifications,
  isValidUuid,
  MAX_BATCH_SIZE,
  MAX_DELIVERY_ATTEMPTS,
  MAX_DEVICES_PER_NOTIFICATION,
} from "../supabase/functions/dispatch-push-notifications/index.ts";

describe("Phase 7D: Server-Side FCM Push Delivery Hardening", () => {
  let testPrivateKeyPem: string;
  let testServiceAccountJson: string;

  beforeAll(() => {
    // Generate valid 2048-bit PKCS#8 RSA key for testing Web Crypto RS256 signatures
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    testPrivateKeyPem = privateKey;

    testServiceAccountJson = JSON.stringify({
      type: "service_account",
      project_id: "kashiveda-87bf7",
      private_key_id: "test_key_id_12345",
      private_key: testPrivateKeyPem,
      client_email: "firebase-adminsdk-test@kashiveda-87bf7.iam.gserviceaccount.com",
      token_uri: "https://oauth2.googleapis.com/token",
    });
  });

  beforeEach(() => {
    resetCachedAccessToken();
    jest.clearAllMocks();
  });

  describe("1. Channel Resolution and Android Payload Building", () => {
    it("maps puja and booking transactional events to 'puja_updates'", () => {
      expect(resolveAndroidChannel("booking.confirmed")).toBe("puja_updates");
      expect(resolveAndroidChannel("booking.payment_succeeded")).toBe("puja_updates");
      expect(resolveAndroidChannel("booking.rescheduled")).toBe("puja_updates");
      expect(resolveAndroidChannel("booking.cancelled")).toBe("puja_updates");
      expect(resolveAndroidChannel("pandit.assignment_created")).toBe("puja_updates");
      expect(resolveAndroidChannel("pandit.application_approved")).toBe("puja_updates");
    });

    it("maps scheduled reminders to 'booking_reminders'", () => {
      expect(resolveAndroidChannel("booking.upcoming_reminder")).toBe("booking_reminders");
      expect(resolveAndroidChannel("booking.ritual_reminder")).toBe("booking_reminders");
      expect(resolveAndroidChannel("live.session_reminder")).toBe("booking_reminders");
    });

    it("maps astrology and kundli events to 'astrology_insights'", () => {
      expect(resolveAndroidChannel("astrology.subscription_expiring")).toBe("astrology_insights");
      expect(resolveAndroidChannel("daily_horoscope")).toBe("astrology_insights");
      expect(resolveAndroidChannel("kundli.generated")).toBe("astrology_insights");
    });

    it("maps announcements to 'general_announcements'", () => {
      expect(resolveAndroidChannel("admin.announcement")).toBe("general_announcements");
      expect(resolveAndroidChannel("general.announcement")).toBe("general_announcements");
      expect(resolveAndroidChannel("announcement")).toBe("general_announcements");
    });

    it("builds compliant FCM HTTP v1 payload with high priority, #E05A1B, and stringified data", () => {
      const payload = buildAndroidFcmPayload({
        fcmToken: "sample_token_xyz_123",
        title: "Puja Confirmed",
        body: "Your Rudrabhishek puja is booked.",
        notificationId: "11111111-2222-3333-4444-555555555555",
        type: "booking.confirmed",
        relatedBookingId: "99999999-8888-7777-6666-555555555555",
        createdAt: "2026-11-19T00:00:00Z",
      });

      expect(payload.token).toBe("sample_token_xyz_123");
      expect(payload.notification.title).toBe("Puja Confirmed");
      expect(payload.notification.body).toBe("Your Rudrabhishek puja is booked.");

      // Android specific attributes
      expect(payload.android.priority).toBe("high");
      expect(payload.android.notification.channel_id).toBe("puja_updates");
      expect(payload.android.notification.icon).toBe("ic_notification");
      expect(payload.android.notification.color).toBe("#E05A1B");
      expect(payload.android.notification.default_sound).toBe(true);

      // FCM v1 constraint: data keys and values must all be strings
      expect(typeof payload.data.notification_id).toBe("string");
      expect(typeof payload.data.type).toBe("string");
      expect(typeof payload.data.related_booking_id).toBe("string");
      expect(typeof payload.data.created_at).toBe("string");
    });
  });

  describe("2. Google OAuth2 Service Account Access Token", () => {
    it("converts PEM PKCS#8 private key to DER binary bytes", () => {
      const der = pemToPkcs8Der(testPrivateKeyPem);
      expect(der).toBeInstanceOf(Uint8Array);
      expect(der.length).toBeGreaterThan(500);
    });

    it("rejects service account credentials with mismatched project_id", async () => {
      const wrongProjectJson = JSON.stringify({
        project_id: "wrong-project-123",
        client_email: "test@wrong.iam.gserviceaccount.com",
        private_key: testPrivateKeyPem,
      });

      await expect(getGoogleOAuthAccessToken(wrongProjectJson)).rejects.toThrow(
        "Service account project_id mismatch: expected 'kashiveda-87bf7', received 'wrong-project-123'"
      );
    });

    it("successfully creates RS256 signed JWT assertion and exchanges for access token", async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "ya29.mock_oauth_access_token_12345",
          expires_in: 3600,
          token_type: "Bearer",
        }),
      });

      const token = await getGoogleOAuthAccessToken(
        testServiceAccountJson,
        mockFetch as unknown as typeof fetch
      );

      expect(token).toBe("ya29.mock_oauth_access_token_12345");
      expect(mockFetch).toHaveBeenCalledTimes(1);

      const [url, requestInit] = mockFetch.mock.calls[0];
      expect(url).toBe("https://oauth2.googleapis.com/token");
      expect(requestInit.method).toBe("POST");
      expect(requestInit.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");

      const body = requestInit.body.toString();
      expect(body).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
      expect(body).toContain("assertion=");
    });

    it("reuses cached access token before expiry without making extra HTTP calls", async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "ya29.cached_token_abc",
          expires_in: 3600,
        }),
      });

      const token1 = await getGoogleOAuthAccessToken(
        testServiceAccountJson,
        mockFetch as unknown as typeof fetch,
        1000
      );
      const token2 = await getGoogleOAuthAccessToken(
        testServiceAccountJson,
        mockFetch as unknown as typeof fetch,
        1050
      );

      expect(token1).toBe("ya29.cached_token_abc");
      expect(token2).toBe("ya29.cached_token_abc");
      expect(mockFetch).toHaveBeenCalledTimes(1); // Cached, no second network request
    });
  });

  describe("3. Strict FCM Error Classification (Finding 4)", () => {
    it("identifies explicit FcmError UNREGISTERED as permanent failure", async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({
          error: {
            code: 404,
            message: "Requested entity was not found.",
            status: "NOT_FOUND",
            details: [
              {
                "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                errorCode: "UNREGISTERED",
              },
            ],
          },
        }),
      });

      const payload = buildAndroidFcmPayload({
        fcmToken: "unregistered_token",
        title: "Test",
        body: "Test",
        notificationId: "123",
        type: "booking.confirmed",
      });

      const result = await sendFcmV1Message(
        "kashiveda-87bf7",
        "ya29.test_token",
        payload,
        mockFetch as unknown as typeof fetch
      );

      expect(result.success).toBe(false);
      expect(result.isPermanentError).toBe(true);
      expect(result.errorCode).toBe("UNREGISTERED");
    });

    it("identifies explicit FcmError INVALID_ARGUMENT on token as permanent failure", async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({
          error: {
            code: 400,
            message: "The registration token is not a valid FCM registration token",
            status: "INVALID_ARGUMENT",
            details: [
              {
                "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                errorCode: "INVALID_ARGUMENT",
              },
            ],
          },
        }),
      });

      const payload = buildAndroidFcmPayload({
        fcmToken: "invalid_syntax_token",
        title: "Test",
        body: "Test",
        notificationId: "123",
        type: "booking.confirmed",
      });

      const result = await sendFcmV1Message(
        "kashiveda-87bf7",
        "ya29.test_token",
        payload,
        mockFetch as unknown as typeof fetch
      );

      expect(result.success).toBe(false);
      expect(result.isPermanentError).toBe(true);
      expect(result.errorCode).toBe("INVALID_ARGUMENT");
    });

    it("does NOT deactivate token for generic 400 malformed payload error", async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({
          error: {
            code: 400,
            message: "Field notification.title must be between 1 and 200 characters",
            status: "INVALID_ARGUMENT",
            details: [
              {
                "@type": "type.googleapis.com/google.rpc.BadRequest",
                fieldViolations: [{ field: "message.notification.title" }],
              },
            ],
          },
        }),
      });

      const payload = buildAndroidFcmPayload({
        fcmToken: "valid_token",
        title: "",
        body: "Test",
        notificationId: "123",
        type: "booking.confirmed",
      });

      const result = await sendFcmV1Message(
        "kashiveda-87bf7",
        "ya29.test_token",
        payload,
        mockFetch as unknown as typeof fetch
      );

      expect(result.success).toBe(false);
      expect(result.isPermanentError).toBe(false); // Payload error, token is NOT invalid!
    });

    it("does NOT deactivate token for generic 404 project configuration error", async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({
          error: {
            code: 404,
            message: "Project 'kashiveda-87bf7' not found or Firebase API not enabled",
            status: "NOT_FOUND",
          },
        }),
      });

      const payload = buildAndroidFcmPayload({
        fcmToken: "valid_token",
        title: "Test",
        body: "Test",
        notificationId: "123",
        type: "booking.confirmed",
      });

      const result = await sendFcmV1Message(
        "kashiveda-87bf7",
        "ya29.test_token",
        payload,
        mockFetch as unknown as typeof fetch
      );

      expect(result.success).toBe(false);
      expect(result.isPermanentError).toBe(false); // Project config error, token is NOT invalid!
    });

    it("identifies 429 rate limit as transient retryable failure", async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 429,
        json: async () => ({
          error: { code: 429, message: "Resource has been exhausted (e.g. check quota)." },
        }),
      });

      const payload = buildAndroidFcmPayload({
        fcmToken: "token",
        title: "Test",
        body: "Test",
        notificationId: "123",
        type: "booking.confirmed",
      });

      const result = await sendFcmV1Message(
        "kashiveda-87bf7",
        "ya29.test_token",
        payload,
        mockFetch as unknown as typeof fetch
      );

      expect(result.success).toBe(false);
      expect(result.isPermanentError).toBe(false);
      expect(result.isTransientError).toBe(true);
    });

    it("identifies 500 internal server error as transient failure", async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({
          error: { code: 500, message: "Internal server error" },
        }),
      });

      const payload = buildAndroidFcmPayload({
        fcmToken: "token",
        title: "Test",
        body: "Test",
        notificationId: "123",
        type: "booking.confirmed",
      });

      const result = await sendFcmV1Message(
        "kashiveda-87bf7",
        "ya29.test_token",
        payload,
        mockFetch as unknown as typeof fetch
      );

      expect(result.success).toBe(false);
      expect(result.isPermanentError).toBe(false);
      expect(result.isTransientError).toBe(true);
    });
  });

  describe("4. Finding 2: Safety Check Order (Zero Queue Read When Disabled)", () => {
    it("NEVER calls read_push_notification_queue or OAuth when FCM_SEND_ENABLED != true", async () => {
      const mockRpc = jest.fn();
      const mockAdminClient = {
        rpc: mockRpc,
      };

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "false"; // Disabled
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.fcm_send_enabled).toBe(false);
      expect(report.claimed_messages).toBe(0);
      expect(report.processed_notifications).toBe(0);

      // CRITICAL ASSERTION: read_push_notification_queue must NOT have been called
      expect(mockRpc).not.toHaveBeenCalledWith("read_push_notification_queue", expect.anything());
      expect(mockRpc).not.toHaveBeenCalled();
    });
  });

  describe("5. Finding 3: Atomic Per-Device Delivery Claim & Concurrency", () => {
    it("simulates concurrent workers: Worker 1 claims, Worker 2 is locked out", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devId = "33333333-4444-5555-6666-777777777777";

      // Worker 2 tries to process a message that Worker 1 is already actively claiming
      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 101, read_ct: 1, message: { notification_id: notifId } }],
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            // Worker 2 receives locked_by_other_worker
            return Promise.resolve({
              data: {
                claimed: false,
                status: "locked_by_other_worker",
                delivery_id: "del_123",
                claimed_by: "worker_alpha",
              },
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.confirmed",
                      title: "Test",
                      body: "Test",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({
                      data: [{ id: devId, fcm_token: "tok_1", app_role: "customer" }],
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(0); // Worker 2 did NOT send!
      // Assert FCM send was NEVER called by Worker 2
      expect(mockFetch).not.toHaveBeenCalledWith(
        expect.stringContaining("messages:send"),
        expect.anything()
      );
      // Finding 3: locked_by_other_worker MUST NOT archive the queue message
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 101 });
      // Finding 1: claim_device_delivery must have been called with worker ID and lease seconds
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("claim_device_delivery", {
        p_notification_id: notifId,
        p_device_token_id: devId,
        p_recipient_id: userId,
        p_worker_id: expect.any(String),
        p_lease_seconds: expect.any(Number),
      });
    });

    it("verifies worker ownership during finalize and does NOT archive queue message if finalization fails", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devId = "33333333-4444-5555-6666-777777777777";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 105, read_ct: 1, message: { notification_id: notifId } }],
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            return Promise.resolve({
              data: {
                claimed: true,
                status: "claimed",
                delivery_id: "del_owner_105",
              },
              error: null,
            });
          }
          if (fn === "finalize_device_delivery") {
            // Simulate stale worker or DB failure
            return Promise.resolve({
              data: {
                finalized: false,
                reason: "stale_worker_ownership_lost",
              },
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.confirmed",
                      title: "Puja Confirmed",
                      body: "Your booking is confirmed.",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({
                      data: [{ id: devId, fcm_token: "tok_1", app_role: "customer" }],
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockImplementation((url: string) => {
        if (url.includes("oauth2.googleapis.com")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ name: "projects/kashiveda-87bf7/messages/fcm_msg_105" }),
        });
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      // Finalize failed to record authoritative DB state: message must NOT be archived
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 105 });
      // Finalize must have been called with worker ownership parameter
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("finalize_device_delivery", {
        p_delivery_id: "del_owner_105",
        p_status: "sent",
        p_fcm_message_id: "projects/kashiveda-87bf7/messages/fcm_msg_105",
        p_error_message: null,
        p_worker_id: expect.any(String),
      });
    });

    it("fails closed and does not archive message when claim_device_delivery returns malformed response", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devId = "33333333-4444-5555-6666-777777777777";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 106, read_ct: 1, message: { notification_id: notifId } }],
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            // Malformed response without claimed or status
            return Promise.resolve({
              data: { invalid_payload: true },
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.confirmed",
                      title: "Puja Confirmed",
                      body: "Your booking is confirmed.",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({
                      data: [{ id: devId, fcm_token: "tok_1", app_role: "customer" }],
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockImplementation((url: string) => {
        if (url.includes("oauth2.googleapis.com")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ name: "projects/kashiveda-87bf7/messages/fcm_msg_106" }),
        });
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(0);
      // Malformed claim fails closed: message must NOT be archived
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 106 });
    });

    it("skips device when claim returns already_sent", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devId = "33333333-4444-5555-6666-777777777777";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 102, read_ct: 2, message: { notification_id: notifId } }],
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            return Promise.resolve({
              data: {
                claimed: false,
                status: "already_sent",
                delivery_id: "del_123",
              },
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.confirmed",
                      title: "Test",
                      body: "Test",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({
                      data: [{ id: devId, fcm_token: "tok_1", app_role: "customer" }],
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(0);
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 102 });
      expect(mockFetch).not.toHaveBeenCalledWith(
        expect.stringContaining("messages:send"),
        expect.anything()
      );
    });
  });

  describe("6. Bounded Retries, Queue Reads & Delivery Attempt Separation", () => {
    it("exposes bounded, explicit defaults for batch size, visibility timeout, and device leases", () => {
      expect(DEFAULT_BATCH_SIZE).toBe(3);
      expect(MAX_BATCH_SIZE).toBe(5);
      expect(MAX_DEVICES_PER_NOTIFICATION).toBe(3);
      expect(DEFAULT_VISIBILITY_TIMEOUT_SECONDS).toBe(60);
      expect(DEFAULT_DEVICE_LEASE_SECONDS).toBe(30);
      expect(MAX_DELIVERY_ATTEMPTS).toBe(5);
    });

    it("validates UUID format correctly", () => {
      expect(isValidUuid("11111111-2222-3333-4444-555555555555")).toBe(true);
      expect(isValidUuid("abcdef01-2345-6789-abcd-ef0123456789")).toBe(true);
      expect(isValidUuid("invalid-uuid-string")).toBe(false);
      expect(isValidUuid(null)).toBe(false);
      expect(isValidUuid(12345)).toBe(false);
      expect(isValidUuid(undefined)).toBe(false);
      expect(isValidUuid("")).toBe(false);
    });

    it("archives malformed non-UUID message to dead-letter (dead_letter_malformed_payload)", async () => {
      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 991, read_ct: 1, message: { notification_id: "not-a-valid-uuid" } }],
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.dead_letter_messages).toBe(1);
      expect(report.deliveries_sent).toBe(0);
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 991 });
      expect(report.details?.[0].status).toBe("dead_letter_malformed_payload");
    });

    it("archives missing notification record to dead-letter (dead_letter_notification_not_found)", async () => {
      const validUuid = "99999999-8888-7777-6666-555555555555";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 992, read_ct: 1, message: { notification_id: validUuid } }],
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: null, // Genuinely not found in DB
                    error: null,
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.dead_letter_messages).toBe(1);
      expect(report.deliveries_sent).toBe(0);
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 992 });
      expect(report.details?.[0].status).toBe("dead_letter_notification_not_found");
    });

    it("does NOT dead-letter a valid notification when read_ct = 5 with no actual delivery failures", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devId = "33333333-4444-5555-6666-777777777777";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") return Promise.resolve({ data: 0, error: null });
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 101, read_ct: 5, message: { notification_id: notifId } }], // read_ct = 5
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            return Promise.resolve({
              data: { claimed: true, status: "claimed", delivery_id: "del_101", attempt_count: 1 },
              error: null,
            });
          }
          if (fn === "finalize_device_delivery") {
            return Promise.resolve({ data: { finalized: true }, error: null });
          }
          if (fn === "archive_push_notification_message") {
            return Promise.resolve({ data: true, error: null });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: notifId, recipient_id: userId, type: "booking.confirmed", title: "Test", body: "Test" },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      order: async () => ({
                        data: [{ id: devId, fcm_token: "tok_1", app_role: "customer" }],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "push_notification_deliveries") {
            return {
              select: () => ({
                eq: async () => ({ data: [], error: null }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("oauth2.googleapis.com")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
          });
        }
        if (typeof url === "string" && url.includes("fcm.googleapis.com")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ name: "projects/kashiveda-87bf7/messages/msg_101" }),
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(1);
      expect(report.dead_letter_messages).toBe(0); // MUST NOT be dead-lettered despite read_ct = 5
      expect(report.details?.[0].status).toBe("dispatched");
      // Must be archived as cleanly completed, NOT dead-lettered
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 101 });
    });

    it("does NOT dead-letter when read_ct = 25 under active worker contention", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devId = "33333333-4444-5555-6666-777777777777";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") return Promise.resolve({ data: 0, error: null });
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 102, read_ct: 25, message: { notification_id: notifId } }], // read_ct = 25
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            return Promise.resolve({
              data: { claimed: false, status: "locked_by_other_worker", delivery_id: "del_102" },
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: notifId, recipient_id: userId, type: "booking.confirmed", title: "Test", body: "Test" },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      order: async () => ({
                        data: [{ id: devId, fcm_token: "tok_1", app_role: "customer" }],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "push_notification_deliveries") {
            return {
              select: () => ({
                eq: async () => ({ data: [], error: null }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(0);
      expect(report.dead_letter_messages).toBe(0); // MUST NOT be dead-lettered despite read_ct = 25
      expect(report.details?.[0].status).toBe("retry_scheduled");
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 102 });
    });

    it("does NOT dead-letter across multiple transient database failures (lookups and claims)", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";

      // Case A: Transient DB error on notification lookup
      const clientA = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") return Promise.resolve({ data: 0, error: null });
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 103, read_ct: 10, message: { notification_id: notifId } }],
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockReturnValue({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: { message: "connection timeout" } }),
            }),
          }),
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const repA = await dispatchPushNotifications(clientA, {
        adminClient: clientA,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      expect(repA.dead_letter_messages).toBe(0);
      expect(clientA.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", expect.anything());

      // Case B: Transient DB error on user_device_tokens lookup
      const clientB = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") return Promise.resolve({ data: 0, error: null });
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 104, read_ct: 15, message: { notification_id: notifId } }],
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((tbl: string) => {
          if (tbl === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: notifId, recipient_id: userId, type: "booking.confirmed", title: "T", body: "B" },
                    error: null,
                  }),
                }),
              }),
            };
          }
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    order: async () => ({ data: null, error: { message: "pool connection error" } }),
                  }),
                }),
              }),
            }),
          };
        }),
      };

      const repB = await dispatchPushNotifications(clientB, {
        adminClient: clientB,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      expect(repB.dead_letter_messages).toBe(0);
      expect(clientB.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", expect.anything());
    });

    it("retains queue message when one device succeeds while another device fails transiently", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devA = "dev-token-uuid-a";
      const devB = "dev-token-uuid-b";

      const deliveriesTable: Array<{ device_token_id: string; status: string; attempt_count: number }> = [];

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string, args: any) => {
          if (fn === "reconcile_push_notification_outbox") return Promise.resolve({ data: 0, error: null });
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 201, read_ct: 1, message: { notification_id: notifId } }],
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            return Promise.resolve({
              data: {
                claimed: true,
                status: "claimed",
                delivery_id: `del_${args.p_device_token_id}`,
                attempt_count: 1,
              },
              error: null,
            });
          }
          if (fn === "finalize_device_delivery") {
            const devId = args.p_delivery_id.replace("del_", "");
            deliveriesTable.push({ device_token_id: devId, status: args.p_status, attempt_count: 1 });
            return Promise.resolve({ data: { finalized: true }, error: null });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: notifId, recipient_id: userId, type: "booking.confirmed", title: "Booking", body: "Confirmed" },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      order: async () => ({
                        data: [
                          { id: devA, fcm_token: "tok_a", app_role: "customer" },
                          { id: devB, fcm_token: "tok_b", app_role: "customer" },
                        ],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "push_notification_deliveries") {
            return {
              select: () => ({
                eq: async () => ({ data: [...deliveriesTable], error: null }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockImplementation((url: string, opts?: any) => {
        if (typeof url === "string" && url.includes("oauth2.googleapis.com")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
          });
        }
        if (typeof url === "string" && url.includes("fcm.googleapis.com")) {
          const body = JSON.parse(opts?.body || "{}");
          if (body?.message?.token === "tok_a") {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({ name: "projects/kashiveda-87bf7/messages/msg_a_123" }),
            });
          } else {
            return Promise.resolve({
              ok: false,
              status: 503,
              json: async () => ({ error: { code: 503, message: "Service Unavailable", status: "UNAVAILABLE" } }),
            });
          }
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.deliveries_sent).toBe(1);
      expect(report.deliveries_failed).toBe(1);
      expect(report.dead_letter_messages).toBe(0);
      expect(report.details?.[0].status).toBe("retry_scheduled");
      // Message must NOT be archived; must remain in queue for DevB retry
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 201 });

      const devADelivery = deliveriesTable.find((d) => d.device_token_id === devA);
      const devBDelivery = deliveriesTable.find((d) => d.device_token_id === devB);
      expect(devADelivery?.status).toBe("sent");
      expect(devBDelivery?.status).toBe("failed");
    });

    it("does not resend to the successful device on subsequent retry invocation", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devA = "dev-token-uuid-a";
      const devB = "dev-token-uuid-b";

      // Pre-existing state: DevA was sent in prior invocation; DevB had failed (attempt 1)
      const deliveriesTable: Array<{ device_token_id: string; status: string; attempt_count: number }> = [
        { device_token_id: devA, status: "sent", attempt_count: 1 },
        { device_token_id: devB, status: "failed", attempt_count: 1 },
      ];

      const claimedDevices: string[] = [];
      const sentTokens: string[] = [];

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string, args: any) => {
          if (fn === "reconcile_push_notification_outbox") return Promise.resolve({ data: 0, error: null });
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 201, read_ct: 2, message: { notification_id: notifId } }], // read_ct = 2 on retry
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            claimedDevices.push(args.p_device_token_id);
            return Promise.resolve({
              data: {
                claimed: true,
                status: "claimed",
                delivery_id: `del_${args.p_device_token_id}`,
                attempt_count: 2,
              },
              error: null,
            });
          }
          if (fn === "finalize_device_delivery") {
            const devId = args.p_delivery_id.replace("del_", "");
            const existing = deliveriesTable.find((d) => d.device_token_id === devId);
            if (existing) existing.status = args.p_status;
            return Promise.resolve({ data: { finalized: true }, error: null });
          }
          if (fn === "archive_push_notification_message") {
            return Promise.resolve({ data: true, error: null });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: notifId, recipient_id: userId, type: "booking.confirmed", title: "Booking", body: "Confirmed" },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      order: async () => ({
                        data: [
                          { id: devA, fcm_token: "tok_a", app_role: "customer" },
                          { id: devB, fcm_token: "tok_b", app_role: "customer" },
                        ],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "push_notification_deliveries") {
            return {
              select: () => ({
                eq: async () => ({ data: [...deliveriesTable], error: null }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockImplementation((url: string, opts?: any) => {
        if (typeof url === "string" && url.includes("oauth2.googleapis.com")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
          });
        }
        if (typeof url === "string" && url.includes("fcm.googleapis.com")) {
          const body = JSON.parse(opts?.body || "{}");
          sentTokens.push(body?.message?.token);
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ name: "projects/kashiveda-87bf7/messages/msg_b_retry" }),
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.deliveries_sent).toBe(1);
      // DevA MUST NOT have been claimed or sent again!
      expect(claimedDevices).toEqual([devB]);
      expect(sentTokens).toEqual(["tok_b"]);
      // DevB is now sent, so all devices are resolved -> message archived cleanly
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 201 });
      expect(report.details?.[0].status).toBe("dispatched");
    });

    it("does NOT archive message and preserves retry when delivery is locked, even if queue read_ct is high", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devId = "33333333-4444-5555-6666-777777777777";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 888, read_ct: 100, message: { notification_id: notifId } }], // High read_ct under contention
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            return Promise.resolve({
              data: {
                claimed: false,
                status: "locked_by_other_worker",
                delivery_id: "del_123",
              },
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.confirmed",
                      title: "Test",
                      body: "Test",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      limit: async () => ({
                        data: [{ id: devId, fcm_token: "tok_1", app_role: "customer" }],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      // Lock contention must NOT consume delivery retry budget and must NOT archive queue message
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 888 });
      expect(report.details?.[0].status).toBe("retry_scheduled");
    });

    it("archives message when device claim returns max_attempts_exceeded (5 real delivery attempts exhausted)", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";
      const devId = "33333333-4444-5555-6666-777777777777";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 889, read_ct: 3, message: { notification_id: notifId } }],
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            return Promise.resolve({
              data: {
                claimed: false,
                status: "max_attempts_exceeded",
                delivery_id: "del_123",
                attempt_count: 5,
              },
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.confirmed",
                      title: "Test",
                      body: "Test",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      limit: async () => ({
                        data: [{ id: devId, fcm_token: "tok_1", app_role: "customer" }],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_failed).toBe(1);
      expect(report.dead_letter_messages).toBe(1);
      // Since all devices exhausted delivery attempts, message is archived to dead-letter
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 889 });
      expect(report.details?.[0].status).toBe("dead_letter_delivery_attempts_exhausted");
    });

    it("executes per-device delivery concurrently via Promise.all across multiple devices", async () => {
      const notifId = "22222222-3333-4444-5555-666666666666";
      const userId = "33333333-4444-5555-6666-777777777777";
      const dev1 = "dev-token-uuid-1";
      const dev2 = "dev-token-uuid-2";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string, args: any) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 995, read_ct: 1, message: { notification_id: notifId } }],
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            return Promise.resolve({
              data: {
                claimed: true,
                status: "claimed",
                delivery_id: `del_${args.p_device_token_id}`,
                attempt_count: 1,
              },
              error: null,
            });
          }
          if (fn === "finalize_device_delivery") {
            return Promise.resolve({
              data: { finalized: true, delivery_id: args.p_delivery_id },
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.confirmed",
                      title: "Puja Confirmed",
                      body: "Your booking is confirmed",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      limit: async () => ({
                        data: [
                          { id: dev1, fcm_token: "tok_concurrent_1", app_role: "customer" },
                          { id: dev2, fcm_token: "tok_concurrent_2", app_role: "customer" },
                        ],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockImplementation((url: string) => {
        if (url.includes("oauth2.googleapis.com")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
          });
        }
        if (url.includes("messages:send")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ name: "projects/kashiveda-87bf7/messages/msg_fcm_123" }),
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(2);
      expect(report.claimed_messages).toBe(1);
      expect(report.processed_notifications).toBe(1);
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 995 });
      expect(report.details?.[0].status).toBe("dispatched");
    });
  });

  describe("7. Finding 6: Database Error Handling", () => {
    it("does NOT archive message when notification lookup has database error", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 888, read_ct: 1, message: { notification_id: notifId } }],
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: null,
                    error: { message: "Connection reset by peer" }, // Database error!
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(0);
      // Verify message was NOT archived so it can be retried
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 888 });
    });

    it("does NOT default to enabled when preferences query has database error", async () => {
      const notifId = "11111111-2222-3333-4444-555555555555";
      const userId = "22222222-3333-4444-5555-666666666666";

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 777, read_ct: 1, message: { notification_id: notifId } }],
              error: null,
            });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.upcoming_reminder",
                      title: "Reminder",
                      body: "Starts soon",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_notification_preferences") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: null,
                    error: { message: "Database timeout reading preferences" },
                  }),
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "FCM_SEND_ENABLED") return "true";
          if (key === "FCM_SERVICE_ACCOUNT_KEY") return testServiceAccountJson;
          return undefined;
        },
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(0);
      // Message must NOT be archived; retry scheduled
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 777 });
    });
  });

  describe("8. HTTP Endpoint Authorization & Request Handling", () => {
    it("rejects unauthenticated requests with 401", async () => {
      const req = new Request("http://localhost/dispatch-push-notifications", {
        method: "POST",
      });

      const deps = {
        getEnvFn: (key: string) => {
          if (key === "SUPABASE_SERVICE_ROLE_KEY") return "expected_service_role_key";
          return undefined;
        },
      };

      const res = await handleDispatchPushNotifications(req, deps);
      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error).toContain("Unauthorized");
    });

    it("accepts valid service_role authorization header and returns 200", async () => {
      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({ data: [], error: null });
          }
          return Promise.resolve({ data: null, error: null });
        }),
      };

      const req = new Request("http://localhost/dispatch-push-notifications", {
        method: "POST",
        headers: {
          Authorization: "Bearer correct_service_role_key_999",
        },
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "SUPABASE_SERVICE_ROLE_KEY") return "correct_service_role_key_999";
          if (key === "FCM_SEND_ENABLED") return "false";
          return undefined;
        },
      };

      const res = await handleDispatchPushNotifications(req, deps);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.data.claimed_messages).toBe(0);
    });

    it("accepts valid x-worker-secret header and returns 200", async () => {
      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string) => {
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({ data: [], error: null });
          }
          return Promise.resolve({ data: null, error: null });
        }),
      };

      const req = new Request("http://localhost/dispatch-push-notifications", {
        method: "POST",
        headers: {
          "x-worker-secret": "internal_secret_xyz",
        },
      });

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (key: string) => {
          if (key === "INTERNAL_WORKER_SECRET") return "internal_secret_xyz";
          if (key === "FCM_SEND_ENABLED") return "false";
          return undefined;
        },
      };

      const res = await handleDispatchPushNotifications(req, deps);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
    });
  });

  describe("9. Multi-Device Fan-Out, Complete Device Coverage & Pagination Across Invocations", () => {
    const notifId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const userId = "11111111-2222-3333-4444-555555555555";

    const createNotificationDb = (devicesList: Array<{ id: string; fcm_token: string; app_role: string }>) => {
      const deliveriesTable: Array<{ device_token_id: string; status: string; attempt_count: number }> = [];

      const mockAdminClient = {
        rpc: jest.fn().mockImplementation((fn: string, args: any) => {
          if (fn === "reconcile_push_notification_outbox") {
            return Promise.resolve({ data: 0, error: null });
          }
          if (fn === "read_push_notification_queue") {
            return Promise.resolve({
              data: [{ msg_id: 501, read_ct: 1, message: { notification_id: notifId } }],
              error: null,
            });
          }
          if (fn === "claim_device_delivery") {
            const existing = deliveriesTable.find((d) => d.device_token_id === args.p_device_token_id);
            if (existing && existing.status === "sent") {
              return Promise.resolve({
                data: { claimed: false, status: "already_sent", delivery_id: `del_${args.p_device_token_id}` },
                error: null,
              });
            }
            return Promise.resolve({
              data: {
                claimed: true,
                status: "claimed",
                delivery_id: `del_${args.p_device_token_id}`,
                attempt_count: 1,
              },
              error: null,
            });
          }
          if (fn === "finalize_device_delivery") {
            const devId = args.p_delivery_id.replace("del_", "");
            const existing = deliveriesTable.find((d) => d.device_token_id === devId);
            if (existing) {
              existing.status = args.p_status;
            } else {
              deliveriesTable.push({ device_token_id: devId, status: args.p_status, attempt_count: 1 });
            }
            return Promise.resolve({ data: { finalized: true, delivery_id: args.p_delivery_id }, error: null });
          }
          return Promise.resolve({ data: true, error: null });
        }),
        from: jest.fn().mockImplementation((table: string) => {
          if (table === "notifications") {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: notifId,
                      recipient_id: userId,
                      type: "booking.confirmed",
                      title: "Booking Confirmed",
                      body: "Your puja is booked",
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "user_device_tokens") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: () => ({
                      order: async () => ({
                        data: devicesList,
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "push_notification_deliveries") {
            return {
              select: () => ({
                eq: async () => ({
                  data: [...deliveriesTable],
                  error: null,
                }),
              }),
            };
          }
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
        }),
      };

      return { mockAdminClient, deliveriesTable };
    };

    const mockFetch = jest.fn().mockImplementation((url: string) => {
      if (url.includes("oauth2.googleapis.com")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ access_token: "ya29.test", expires_in: 3600 }),
        });
      }
      if (url.includes("messages:send")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ name: "projects/kashiveda-87bf7/messages/fcm_msg_123" }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });

    it("processes recipient with 1 device in single invocation and archives message", async () => {
      const devices = [{ id: "dev-1", fcm_token: "tok-1", app_role: "customer" }];
      const { mockAdminClient, deliveriesTable } = createNotificationDb(devices);

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(1);
      expect(deliveriesTable).toHaveLength(1);
      expect(deliveriesTable[0]).toEqual({ device_token_id: "dev-1", status: "sent", attempt_count: 1 });
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });
      expect(report.details?.[0].status).toBe("dispatched");
    });

    it("processes recipient with 3 devices (exact MAX limit) concurrently in single invocation and archives message", async () => {
      const devices = [
        { id: "dev-1", fcm_token: "tok-1", app_role: "customer" },
        { id: "dev-2", fcm_token: "tok-2", app_role: "customer" },
        { id: "dev-3", fcm_token: "tok-3", app_role: "customer" },
      ];
      const { mockAdminClient, deliveriesTable } = createNotificationDb(devices);

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      const report = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report.success).toBe(true);
      expect(report.deliveries_sent).toBe(3);
      expect(deliveriesTable).toHaveLength(3);
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });
      expect(report.details?.[0].status).toBe("dispatched");
    });

    it("processes recipient with 4 devices across two invocations with zero duplicate sends", async () => {
      const devices = [
        { id: "dev-1", fcm_token: "tok-1", app_role: "customer" },
        { id: "dev-2", fcm_token: "tok-2", app_role: "customer" },
        { id: "dev-3", fcm_token: "tok-3", app_role: "customer" },
        { id: "dev-4", fcm_token: "tok-4", app_role: "customer" },
      ];
      const { mockAdminClient, deliveriesTable } = createNotificationDb(devices);

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      // INVOCATION 1: Processes first chunk of 3 devices
      const report1 = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report1.success).toBe(true);
      expect(report1.deliveries_sent).toBe(3);
      expect(deliveriesTable).toHaveLength(3);
      // Message must NOT be archived because 1 device (dev-4) remains!
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });
      expect(report1.details?.[0].status).toBe("chunk_processed_pending_remaining");
      expect(report1.details?.[0].remainingDevices).toBe(1);

      // INVOCATION 2: Reads queue again; processes remaining device (dev-4)
      const report2 = await dispatchPushNotifications(mockAdminClient, deps);

      expect(report2.success).toBe(true);
      expect(report2.deliveries_sent).toBe(1);
      expect(deliveriesTable).toHaveLength(4);
      // All 4 devices are now delivered; message IS archived
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });
      expect(report2.details?.[0].status).toBe("dispatched");

      // Verify each device received delivery exactly once
      const deliveredIds = deliveriesTable.map((d) => d.device_token_id).sort();
      expect(deliveredIds).toEqual(["dev-1", "dev-2", "dev-3", "dev-4"]);
    });

    it("processes recipient with 5 devices across two invocations with zero duplicate sends", async () => {
      const devices = [
        { id: "dev-1", fcm_token: "tok-1", app_role: "customer" },
        { id: "dev-2", fcm_token: "tok-2", app_role: "customer" },
        { id: "dev-3", fcm_token: "tok-3", app_role: "customer" },
        { id: "dev-4", fcm_token: "tok-4", app_role: "customer" },
        { id: "dev-5", fcm_token: "tok-5", app_role: "customer" },
      ];
      const { mockAdminClient, deliveriesTable } = createNotificationDb(devices);

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      // INVOCATION 1: Processes first 3 devices (dev-1, dev-2, dev-3)
      const report1 = await dispatchPushNotifications(mockAdminClient, deps);
      expect(report1.deliveries_sent).toBe(3);
      expect(report1.details?.[0].remainingDevices).toBe(2);
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });

      // INVOCATION 2: Processes remaining 2 devices (dev-4, dev-5)
      const report2 = await dispatchPushNotifications(mockAdminClient, deps);
      expect(report2.deliveries_sent).toBe(2);
      expect(deliveriesTable).toHaveLength(5);
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });

      // Verify no duplicates
      const deliveredIds = deliveriesTable.map((d) => d.device_token_id).sort();
      expect(deliveredIds).toEqual(["dev-1", "dev-2", "dev-3", "dev-4", "dev-5"]);
    });

    it("processes recipient with 7 devices (more than 2x limit) across three invocations", async () => {
      const devices = [
        { id: "dev-1", fcm_token: "tok-1", app_role: "customer" },
        { id: "dev-2", fcm_token: "tok-2", app_role: "customer" },
        { id: "dev-3", fcm_token: "tok-3", app_role: "customer" },
        { id: "dev-4", fcm_token: "tok-4", app_role: "customer" },
        { id: "dev-5", fcm_token: "tok-5", app_role: "customer" },
        { id: "dev-6", fcm_token: "tok-6", app_role: "customer" },
        { id: "dev-7", fcm_token: "tok-7", app_role: "customer" },
      ];
      const { mockAdminClient, deliveriesTable } = createNotificationDb(devices);

      const deps = {
        adminClient: mockAdminClient,
        getEnvFn: (k: string) => (k === "FCM_SEND_ENABLED" ? "true" : k === "FCM_SERVICE_ACCOUNT_KEY" ? testServiceAccountJson : undefined),
        fetchFn: mockFetch as unknown as typeof fetch,
      };

      // Invocations: 3 -> 3 -> 1
      const rep1 = await dispatchPushNotifications(mockAdminClient, deps);
      expect(rep1.deliveries_sent).toBe(3);
      expect(rep1.details?.[0].remainingDevices).toBe(4);
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });

      const rep2 = await dispatchPushNotifications(mockAdminClient, deps);
      expect(rep2.deliveries_sent).toBe(3);
      expect(rep2.details?.[0].remainingDevices).toBe(1);
      expect(mockAdminClient.rpc).not.toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });

      const rep3 = await dispatchPushNotifications(mockAdminClient, deps);
      expect(rep3.deliveries_sent).toBe(1);
      expect(deliveriesTable).toHaveLength(7);
      expect(mockAdminClient.rpc).toHaveBeenCalledWith("archive_push_notification_message", { p_msg_id: 501 });

      const deliveredIds = deliveriesTable.map((d) => d.device_token_id).sort();
      expect(deliveredIds).toEqual(["dev-1", "dev-2", "dev-3", "dev-4", "dev-5", "dev-6", "dev-7"]);
    });
  });
});
