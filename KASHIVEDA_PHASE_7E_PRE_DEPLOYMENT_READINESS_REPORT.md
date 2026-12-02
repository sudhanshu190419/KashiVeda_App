# KASHIVEDA – PHASE 7E: EDGE FUNCTION PRE-DEPLOYMENT READINESS REPORT

**Project Reference:** `wfovneedmwetxnzhhobh`  
**Firebase Project ID:** `kashiveda-87bf7`  
**Edge Function:** `dispatch-push-notifications`  
**Platform:** Android ONLY  
**Date:** November 19, 2026  
**Auditor Mode:** Strictly Read-Only Pre-Deployment Inspection  
**Overall Status:** **PASS – Ready for manual deployment**

---

## 1. Executive Summary

This report documents the pre-deployment readiness audit for the **`dispatch-push-notifications`** Supabase Edge Function.

All implementation source files, shared libraries, configuration files, and test suites were audited for security, compatibility with the production database (verified post-Migration 091), and deployment stability.

**Key Findings:**
1. **Implementation Compatibility**: The local TypeScript dispatcher is 100% aligned with the verified production schema (`public.push_notification_outbox`, `public.push_notification_deliveries`, `public.user_device_tokens`) and RPC signatures (`claim_device_delivery`, `finalize_device_delivery`, `read_push_notification_queue`, `archive_push_notification_message`, `reconcile_push_notification_outbox`).
2. **Security & Gateway Configuration**: `verify_jwt = false` is correctly configured in `supabase/config.toml` because invocations originate from the database cron worker (`pg_net`). The function independently and strictly validates authorization at the application layer via `x-worker-secret` or `service_role` Bearer token.
3. **Existing Production Secrets**: Empirical inspection via Supabase CLI confirms that `INTERNAL_WORKER_SECRET`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` are **already configured** in project `wfovneedmwetxnzhhobh`.
4. **Missing Secrets to Provision**: Only two secrets need to be configured by the user: `FCM_SERVICE_ACCOUNT_KEY` (raw JSON) and `FCM_SEND_ENABLED` (`"false"`).
5. **Fail-Closed Safety Active**: `push_notification_dispatch_enabled` is absent in production `public.platform_settings`, ensuring the active cron job immediately exits without executing HTTP dispatches.

---

## 2. Implementation Audit & Compatibility

| Component / Subsystem | Source Location | Verification Assessment | Status |
| :--- | :--- | :--- | :--- |
| **HTTP Handler & Routing** | `dispatch-push-notifications/index.ts:800-882` | Handles OPTIONS (CORS), POST, GET. Validates headers and parses optional batch limits. | **PASS** |
| **Authentication Barrier** | `dispatch-push-notifications/index.ts:810-827` | Requires valid `service_role` Bearer token OR matching `x-worker-secret`. Rejects with 401 otherwise. | **PASS** |
| **Safety Interlock** | `dispatch-push-notifications/index.ts:136-153` | Checks `FCM_SEND_ENABLED === 'true'` before queue read. If false, returns cleanly with 0 operations. | **PASS** |
| **Google OAuth2 Token Client** | `_shared/fcm.ts:154-245` | Implements RS256 JWT assertion exchange via Web Crypto API. Caches token for 55 minutes. Validates project `kashiveda-87bf7`. | **PASS** |
| **FCM HTTP v1 Protocol** | `_shared/fcm.ts:247-375` | Target endpoint `https://fcm.googleapis.com/v1/projects/kashiveda-87bf7/messages:send`. Enforces 8,000ms `AbortController` timeout. | **PASS** |
| **Channel & Priority Builder** | `_shared/fcm.ts:85-148` | Maps transactional puja updates to `puja_updates`, reminders to `booking_reminders`, astrology to `astrology_insights`. Priority: high, color: `#E05A1B`. | **PASS** |
| **Queue Consumption & Slicing** | `dispatch-push-notifications/index.ts:187-500` | Reads from `read_push_notification_queue`. Slices pending devices to chunks of 3 (`MAX_DEVICES_PER_NOTIFICATION`). | **PASS** |
| **Concurrent Device Dispatch** | `dispatch-push-notifications/index.ts:520-678` | Concurrent per-device processing via `Promise.all(...)` bounding latency to a single FCM call. | **PASS** |
| **Atomic Claim & Leases** | `dispatch-push-notifications/index.ts:522-578` | Calls `claim_device_delivery` with 30s lease. Skips `already_sent`, preserves lock contention, checks 5 attempts. | **PASS** |
| **Strict Worker Finalization** | `dispatch-push-notifications/index.ts:603-643` | Calls `finalize_device_delivery` verifying worker ownership and active lease. | **PASS** |
| **Settled Delivery Deduplication**| `dispatch-push-notifications/index.ts:467-482` | Excludes devices with status `sent`/`suppressed`/`skipped` or $\ge 5$ attempts. Eliminates duplicate pushes across retries. | **PASS** |
| **Poison Quarantine** | `dispatch-push-notifications/index.ts:253-326` | Non-UUID or missing payloads and non-existent notifications archived to dead-letter immediately. | **PASS** |

---

## 3. Required Secrets & Environment Variables

| Secret / Variable | Required? | Category | Purpose | Where to Obtain / Expected Format |
| :--- | :---: | :--- | :--- | :--- |
| **`FCM_SERVICE_ACCOUNT_KEY`** | **YES** | Custom Secret | Google OAuth2 service account credentials used to sign JWTs and authenticate against FCM HTTP v1. | **Firebase Console** $\rightarrow$ Project Settings $\rightarrow$ Service Accounts $\rightarrow$ "Generate new private key". Full JSON string containing `project_id`, `client_email`, `private_key`. |
| **`INTERNAL_WORKER_SECRET`** | **YES** | Custom Secret | Shared authentication secret verified in `x-worker-secret` header for automated database cron calls. | **Already configured** in Supabase Edge Functions for `wfovneedmwetxnzhhobh`. Matches `internal_worker_secret` in Supabase Vault. |
| **`FCM_SEND_ENABLED`** | **YES** | Custom Config | Safety toggle gating live push dispatch. Must be set to `"false"` during Phase 7E. | Manually set to literal string `"false"`. |
| **`SUPABASE_URL`** | System | Auto-Injected | Supabase project API URL (`https://wfovneedmwetxnzhhobh.supabase.co`). | Automatically provided by Supabase Edge Runtime. |
| **`SUPABASE_SERVICE_ROLE_KEY`** | System | Auto-Injected | Privileged database key used server-side to initialize admin client. | Automatically provided by Supabase Edge Runtime. |
| **`SUPABASE_ANON_KEY`** | System | Auto-Injected | Standard publishable key. | Automatically provided by Supabase Edge Runtime. |

### Secret Storage Architecture: Edge Functions vs. Vault
- **Supabase Edge Function Secrets**: Used by the Deno runtime environment (`Deno.env.get()`). `FCM_SERVICE_ACCOUNT_KEY`, `INTERNAL_WORKER_SECRET`, and `FCM_SEND_ENABLED` belong here.
- **Supabase Vault Secrets**: Used by PostgreSQL database functions (`vault.decrypted_secrets`). `supabase_url`, `internal_worker_secret`, and `supabase_publishable_key` reside here. (Verified present in production on 2026-10-18).

---

## 4. Production Secret Availability Status (Empirical Audit)

An empirical check against Supabase Cloud project `wfovneedmwetxnzhhobh` reveals the current secret status:

```text
Configured Edge Function Secrets in wfovneedmwetxnzhhobh:
- INTERNAL_WORKER_SECRET   [PRESENT] (Updated: 2026-10-18)
- SUPABASE_ANON_KEY        [PRESENT] (System)
- SUPABASE_SERVICE_ROLE_KEY[PRESENT] (System)
- SUPABASE_URL             [PRESENT] (System)

Missing Edge Function Secrets:
- FCM_SERVICE_ACCOUNT_KEY  [MISSING] -> User must configure
- FCM_SEND_ENABLED         [MISSING] -> User must configure to "false"
```
*(No secret values were exposed or copied during this audit).*

---

## 5. Firebase Service-Account Formatting Rules

When storing `FCM_SERVICE_ACCOUNT_KEY`:
1. **Raw JSON String**: Must be the raw, valid JSON object downloaded from Firebase Console.
   ```json
   {
     "type": "service_account",
     "project_id": "kashiveda-87bf7",
     "private_key_id": "...",
     "private_key": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n",
     "client_email": "firebase-adminsdk-...@kashiveda-87bf7.iam.gserviceaccount.com",
     "client_id": "...",
     "auth_uri": "https://accounts.google.com/o/oauth2/auth",
     "token_uri": "https://oauth2.googleapis.com/token",
     "auth_provider_x509_cert_url": "https://www.googleapis.com/oauth2/v1/certs",
     "client_x509_cert_url": "..."
   }
   ```
2. **Project ID Validation**: Must have `"project_id": "kashiveda-87bf7"`. The code strictly validates this before requesting OAuth tokens.
3. **Private Key Format**: Must be an unencrypted PKCS#8 RSA key with standard PEM headers. `pemToPkcs8Der()` automatically strips headers and handles newlines.
4. **No Double Escaping**: When using the Supabase Dashboard Web UI, paste the JSON directly into the value field without adding outer quotes or manually escaping backslashes.

---

## 6. Gateway Authorization & `verify_jwt` Configuration

### Why `verify_jwt = false` is Required
1. **Cron Dispatch Mechanism**: The database cron job `cron_dispatch_push_notifications()` dispatches the Edge Function asynchronously via `pg_net` (`net.http_post`). This automated background process does **not** carry an authenticated user JWT.
2. **Gateway Blocking**: If `verify_jwt = true` were configured at the Supabase API Gateway, Kong would reject the cron job with HTTP `401 Unauthorized` before the request reaches the function.
3. **Application-Layer Defense**:
   Inside `handleDispatchPushNotifications()`, the function validates:
   - Request has header `x-worker-secret` matching `INTERNAL_WORKER_SECRET`, **OR**
   - Request has `Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>`.
   - If neither matches, the handler immediately returns `401 Unauthorized`.
   - The publishable/anon key passed as the `apikey` header satisfies gateway routing without granting privileged access.

---

## 7. Manual Deployment Commands & Instructions

### 7.1 Step 1: Configure Missing Secrets

#### Option A: Via Supabase Dashboard (Recommended)
1. Open the [Supabase Dashboard](https://supabase.com/dashboard/project/wfovneedmwetxnzhhobh).
2. In the left navigation, click **Edge Functions** $\rightarrow$ **Manage Secrets** (or Project Settings $\rightarrow$ Edge Functions $\rightarrow$ Secrets).
3. Verify that `INTERNAL_WORKER_SECRET` is already present.
4. Click **Add Secret**:
   - **Name**: `FCM_SEND_ENABLED`
   - **Value**: `false`
5. Click **Add Secret**:
   - **Name**: `FCM_SERVICE_ACCOUNT_KEY`
   - **Value**: *(Paste the full contents of your `kashiveda-87bf7` service account JSON file)*
6. Click **Save**.

#### Option B: Via Supabase CLI
```bash
# Set the safety toggle to false
npx supabase secrets set FCM_SEND_ENABLED=false --project-ref wfovneedmwetxnzhhobh

# Set the Firebase service account JSON (from file)
npx supabase secrets set FCM_SERVICE_ACCOUNT_KEY="$(cat path/to/kashiveda-87bf7-firebase-adminsdk.json)" --project-ref wfovneedmwetxnzhhobh
```

---

### 7.2 Step 2: Deploy the Edge Function

Execute the following deployment command from the project root:

```bash
npx supabase functions deploy dispatch-push-notifications --project-ref wfovneedmwetxnzhhobh --no-verify-jwt
```

**Verification Flags Explained:**
- `dispatch-push-notifications`: Matches the folder name in `supabase/functions/` and `config.toml`.
- `--project-ref wfovneedmwetxnzhhobh`: Targets the production Supabase project directly.
- `--no-verify-jwt`: Explicitly instructs Supabase Cloud to disable gateway-level JWT verification, matching `verify_jwt = false` in `supabase/config.toml`.

---

## 8. Test Execution & Static Analysis Verification

### 8.1 Automated Jest Tests

```bash
npm test -- __tests__/device_token_registration.test.ts __tests__/fcm_native_integration.test.ts __tests__/notification_event_producers.test.ts __tests__/push_delivery_dispatch.test.ts
```

```text
PASS __tests__/push_delivery_dispatch.test.ts
PASS __tests__/device_token_registration.test.ts
PASS __tests__/notification_event_producers.test.ts
PASS __tests__/fcm_native_integration.test.ts

Test Suites: 4 passed, 4 total
Tests:       98 passed, 98 total
Snapshots:   0 total
Time:        1.928 s
Ran all test suites matching /__tests__\device_token_registration.test.ts|__tests__\fcm_native_integration.test.ts|__tests__\notification_event_producers.test.ts|__tests__\push_delivery_dispatch.test.ts/i.
```

- **`push_delivery_dispatch.test.ts`**: **42 passed, 42 total**
  - Section 1: Channel Resolution & Android Payload Building (5 tests)
  - Section 2: Google OAuth2 Service Account Access Token (4 tests)
  - Section 3: Strict FCM Error Classification (6 tests)
  - Section 4: Safety Check Order (Zero Queue Read When Disabled) (1 test)
  - Section 5: Atomic Per-Device Delivery Claim & Concurrency (4 tests)
  - Section 6: Bounded Retries, Queue Reads & Poison Separation (12 tests)
  - Section 7: Database Error Handling on Lookups & Preferences (2 tests)
  - Section 8: HTTP Endpoint Authorization & Request Handling (3 tests)
  - Section 9: Multi-Device Fan-Out, Coverage & Pagination (5 tests)
- **`device_token_registration.test.ts`**: **28 passed, 28 total**
- **`fcm_native_integration.test.ts`**: **14 passed, 14 total**
- **`notification_event_producers.test.ts`**: **14 passed, 14 total**

### 8.2 ESLint Code Quality
```bash
npx eslint --no-ignore supabase/functions/_shared/fcm.ts supabase/functions/dispatch-push-notifications/index.ts
```
**Result**: Exit code 0, **0 errors, 0 warnings**.

### 8.3 TypeScript Compiler Audit
```bash
npx tsc --noEmit --project tsconfig.json
```
- `supabase/functions/dispatch-push-notifications/index.ts`: **0 errors**.
- `supabase/functions/_shared/fcm.ts`: **0 errors**.
- `__tests__/push_delivery_dispatch.test.ts`: **0 errors**.
*(All diagnostics reported by `tsc` are strictly pre-existing issues in unrelated mobile screens).*

---

## 9. Remaining Blockers & Pre-Deployment Checklist

Before deploying the Edge Function:
1. [ ] Configure `FCM_SEND_ENABLED=false` in Supabase Secrets.
2. [ ] Configure `FCM_SERVICE_ACCOUNT_KEY` (raw JSON) in Supabase Secrets.
3. [ ] Verify `INTERNAL_WORKER_SECRET` is present in Supabase Secrets (confirmed already set).
4. [ ] Run `npx supabase functions deploy dispatch-push-notifications --project-ref wfovneedmwetxnzhhobh --no-verify-jwt`.
5. [ ] Confirm that `push_notification_dispatch_enabled` remains **ABSENT** from `public.platform_settings` until Phase 7F.

---

## 10. Final Readiness Decision

### **PASS – Ready for manual deployment**

The `dispatch-push-notifications` Edge Function implementation is hardened, tested, secure, and ready for deployment by the user.

