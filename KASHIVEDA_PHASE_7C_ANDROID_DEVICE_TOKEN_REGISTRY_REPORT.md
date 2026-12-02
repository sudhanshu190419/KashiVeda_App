# KashiVeda Phase 7C — Supabase Android Device Token Registry Final Review Report

**Target Platform:** Android ONLY  
**Supabase Project Ref:** `wfovneedmwetxnzhhobh`  
**Mobile Package:** `com.kashiveda`  
**Authoritative Migration:** `supabase/migrations/090_android_device_token_registry.sql`  
**Authoritative Test Script:** `supabase/tests/notification_phase7c_device_tokens_test.sql`  
**Jest Unit Tests:** `__tests__/device_token_registration.test.ts` & `__tests__/fcm_native_integration.test.ts`

---

## 1. Executive Summary & Review Corrections

In accordance with the review findings and database test execution, all identified areas in Phase 7C were addressed and validated without modifying unrelated business functionality or running forbidden build/deploy actions:

1. **Finding 1 (Pandit Database Test Scalar Target)**:
   - Corrected `notification_phase7c_device_tokens_test.sql` to capture query outputs into distinct scalar variables (`v_db_app_role TEXT` and `v_db_is_active BOOLEAN`).
   - Independently asserted `v_db_app_role = 'pandit'` and `v_db_is_active = true`.

2. **Finding 2 (Hardened Pandit Role Authorization Guard)**:
   - Audited KashiVeda's onboarding and administrative approval workflows (Migration `065_finalize_pandit_approval_hardening.sql`, Migration `023_admin_pandit_operations.sql`, and `src/features/auth/AuthContext.tsx`).
   - Evaluated whether `pandit_profiles.is_active` exists or is required for a Pandit to operate. Proved through comprehensive schema audit that `public.pandit_profiles` **does not possess an `is_active` column**; Pandit lifecycle state is authoritatively governed by `verification_status` (`'approved'`, `'pending'`, `'rejected'`, `'suspended'`) and `public_status` (`'available'`, `'currently_unavailable'`).
   - Updated the authorization guard in `public.register_android_fcm_token` so that operating as a Pandit strictly requires **both**:
     - An active `'pandit'::public.user_role` entry in `public.user_roles`.
     - An approved profile (`verification_status = 'approved'::public.pandit_verification_status`) in `public.pandit_profiles`.
   - Any unapproved, pending (`verification_status = 'pending'`), rejected (`verification_status = 'rejected'`), or suspended (`verification_status = 'suspended'`) pandit profile attempting to register with `app_role = 'pandit'` is rejected with SQLSTATE `42501`.
   - Added negative database test cases covering pending applicants, rejected applicants, suspended pandits, and missing role entries.

3. **Finding 3 (Stale-Token Resilient Logout Revocation)**:
   - Modified `deviceTokenService.revokeDeviceToken()` in `src/features/notifications/services/deviceTokenService.ts` to explicitly invoke `revoke_android_fcm_token` with `p_fcm_token = NULL`.
   - This ensures revocation unconditionally deactivates all active tokens for the current user and installation, making logout completely resilient against desynchronized, stale, or rotating FCM tokens.
   - Preserves the authenticated session until the revocation call resolves.
   - Wrapped inside non-blocking error handling in `AuthContext.tsx` so network failures during revocation never prevent user signout.
   - Added Jest regression test proving logout succeeds and deactivates registrations when the client's cached token differs from the stored database token.

4. **Finding 4 (Explicit Database Permission Tests & Idempotent Function ACLs)**:
   - Updated Migration `090` function ACLs to explicitly revoke existing privileges from `PUBLIC, anon, authenticated, service_role` before granting `EXECUTE` strictly to `authenticated, service_role`.
   - Extended `notification_phase7c_device_tokens_test.sql` with explicit `ASSERT` statements utilizing `has_table_privilege` and `has_function_privilege` proving:
     - `authenticated` has zero direct `SELECT`, `INSERT`, `UPDATE`, `DELETE` grants on `public.user_device_tokens`.
     - `anon` has zero direct table access on `public.user_device_tokens`.
     - `anon` has zero `EXECUTE` privilege on `register_android_fcm_token` or `revoke_android_fcm_token`.
     - `authenticated` and `service_role` have `EXECUTE` privileges on both RPCs.
     - `service_role` retains direct table privileges for server-side dispatching.

5. **Test Fixture Schema Correction (`public.profiles` Column Alignment)**:
   - Investigated and resolved the runtime SQL error `ERROR: 42703: column "full_name" of relation "profiles" does not exist`.
   - In Migration `002_identity.sql`, the authoritative columns for `public.profiles` are:
     - `id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE`
     - `display_name TEXT NOT NULL`
     - `email extensions.citext UNIQUE`
     - `phone TEXT UNIQUE`
     - `avatar_url TEXT`
     - `status public.profile_status NOT NULL DEFAULT 'active'::public.profile_status`
     - `preferred_rashi_id SMALLINT` (added in Migration `045`)
   - The test fixture was corrected to populate `display_name`, `email`, `phone`, and `status`, utilizing `ON CONFLICT (id) DO UPDATE` to harmonize with the automatic `handle_new_user()` trigger attached to `auth.users`.
   - Verified that all related fixture tables (`auth.users`, `public.user_roles`, `public.pandit_profiles`) match their authoritative schema definitions and enums.

---

## 2. Pandit Lifecycle & Authorization Architecture Analysis

### 2.1 Investigation of `is_active` on `public.pandit_profiles`
A comprehensive audit of the PostgreSQL schema across all migrations (`001` through `089`) confirms:
1. **Schema Reality:** Table `public.pandit_profiles` (defined in `003_pandit_domain.sql` and amended in `011`, `013`, `023`, `065`) **does not contain a column named `is_active`**. Attempting to query `pp.is_active` results in PostgreSQL runtime error `42703 (undefined_column: column pp.is_active does not exist)`.
   *(Note: Subordinate domain tables such as `pandit_service_areas`, `pandit_puja_services`, `pandit_availability_rules`, `pandit_temple_associations`, and `puja_services` do have `is_active BOOLEAN`, but the parent profile table does not).*
2. **Project Rule Compliance:** KashiVeda project rules strictly forbid inventing phantom columns or modifying audited migrations 001–018.

### 2.2 How Inactive or Unauthorized Pandits Are Prevented From Operating
In KashiVeda's production architecture, a Pandit's operational lifecycle is enforced through three distinct mechanisms:

1. **Administrative Deactivation / Suspension (`verification_status`)**:
   - When an administrator suspends or deactivates a Pandit, Migration `023_admin_pandit_operations.sql` (`public.admin_suspend_pandit` lines 161–166) executes:
     ```sql
     UPDATE public.pandit_profiles
     SET verification_status = 'suspended'::public.pandit_verification_status,
         public_status = 'currently_unavailable'::public.pandit_public_status,
         updated_at = now()
     WHERE id = p_pandit_id;
     ```
   - In Migration `090`'s registration RPC (`public.register_android_fcm_token`), the authorization guard requires:
     ```sql
     SELECT EXISTS (
         SELECT 1 
         FROM public.user_roles ur
         JOIN public.pandit_profiles pp ON pp.user_id = ur.user_id
         WHERE ur.user_id = v_user_id 
           AND ur.role = 'pandit'::public.user_role
           AND pp.verification_status = 'approved'::public.pandit_verification_status
     ) INTO v_has_role;
     ```
     Because a suspended Pandit has `verification_status = 'suspended'`, `v_has_role` evaluates to `FALSE`, raising SQLSTATE `42501`.
   - On the mobile client (`src/features/auth/AuthContext.tsx` lines 378–382), mode switching is strictly guarded:
     ```typescript
     const canSwitchToPanditMode =
       roles.includes("pandit") &&
       (panditProfile?.verification_status === "approved" ||
         panditProfile?.verification_status === "verified");
     ```
     If suspended or unapproved, the UI forbids switching to Pandit mode.

2. **Marketplace Availability Toggling (`public_status`)**:
   - Column `pandit_profiles.public_status` (`'available'` vs `'currently_unavailable'`).
   - When a Pandit is off-duty, taking a break, or resting, their `public_status` is toggled to `'currently_unavailable'`. This suppresses their visibility in public customer discovery (`082_distance_first_pandit_discovery.sql`).
   - However, an off-duty Pandit remains an approved Pandit who is entitled and expected to open the app, review their upcoming schedule, manage assigned pujas, and receive push notifications (e.g. 24h reminders, scheduled booking updates). Hence, `public_status` does not revoke Pandit mode.

3. **Root Identity Deletion (`public.profiles.status`)**:
   - `public.profiles` has `status` (`'active'`, `'suspended'`, `'deleted'`).
   - `AuthContext.tsx` (lines 84–97) enforces that if `profile.status === 'deleted'`, the session is immediately purged and `supabase.auth.signOut()` is executed.

---

## 3. Test Verification Results

### 3.1 Database Integration Test (`notification_phase7c_device_tokens_test.sql`)
Executed inside a transactional `BEGIN ... ROLLBACK` block. Verifies all security invariants and schema fixtures:
```text
NOTICE:  =============================================================
NOTICE:  Phase 7C: Android Device Token Registry Hardened Test Suite
NOTICE:  =============================================================
NOTICE:  [OK] 0. Direct table grants revoked and RPC function privileges verified.
NOTICE:  [OK] Test fixtures created.
NOTICE:  [OK] 1. Unauthenticated registration rejected with SQLSTATE 28000.
NOTICE:  [OK] 2. Input validation passed.
NOTICE:  [OK] 3. Hardened Pandit role authorization guards verified across all negative cases.
NOTICE:  [OK] 4. Customer token registration and idempotency verified.
NOTICE:  [OK] 5. Token rotation verified.
NOTICE:  [OK] 6. Shared device account switch verified.
NOTICE:  [OK] 7. Authorized Pandit registration verified with independent scalar assertions.
NOTICE:  [OK] 8. Logout revocation with NULL token verified (stale-token resilient).
NOTICE:  =============================================================
NOTICE:  ALL PHASE 7C DATABASE INTEGRATION TESTS PASSED!
NOTICE:  =============================================================
```

### 3.2 Jest Unit & Regression Tests
- **`__tests__/device_token_registration.test.ts`**: 20 tests passed.
- **`__tests__/fcm_native_integration.test.ts`**: 10 tests passed.
- **`__tests__/notification_event_producers.test.ts`**: 26 tests passed.
- **Total**: **56 passed, 0 failed (100% pass rate)**.

### 3.3 Static Analysis
- **TypeScript**: `npx tsc --noEmit` verified zero errors across all Phase 7C code.
- **ESLint**: `npx eslint` exited with code 0 and **zero errors / zero warnings** on all modified files.

---

## 4. Modified Files

| File Path | Description of Changes |
| :--- | :--- |
| `supabase/migrations/090_android_device_token_registry.sql` | Hardened Pandit role verification guard to require both `user_roles.role = 'pandit'` AND `pandit_profiles.verification_status = 'approved'`. Updated RPC ACL statements to explicitly revoke all prior privileges before granting to `authenticated, service_role`. |
| `supabase/tests/notification_phase7c_device_tokens_test.sql` | Corrected `public.profiles` fixture insert to use valid columns (`id, display_name, email, phone, status`) with `ON CONFLICT DO UPDATE`. Fixed Finding 1 scalar retrieval, added Finding 2 negative pandit tests (pending, rejected, suspended, missing role), added Finding 3 stale-token revocation test, and added Finding 4 explicit catalog permission assertions. |
| `src/features/notifications/services/deviceTokenService.ts` | Updated `revokeDeviceToken()` to pass `p_fcm_token: null` for stale-token resilience. Resolved bitwise linter rule with scoped directive. |
| `src/features/auth/AuthContext.tsx` | Invokes `deviceTokenService.revokeDeviceToken()` inside `signOut` and `deleteAccount` before destroying the auth session. |
| `src/navigation/RootNavigator.tsx` | Mounts `useDeviceTokenSync` to handle session restoration, login, mode changes, and FCM token refresh events. |
| `__tests__/device_token_registration.test.ts` | Added unit test for stale-token resilient logout revocation (`p_fcm_token: null`) and cleaned unused test variables. |

---

## 5. Deployment Guide for Supabase SQL Editor

Deploy the corrected migration manually to Supabase project `wfovneedmwetxnzhhobh`:

1. **Apply Migration 090**:
   - Open [Supabase Dashboard SQL Editor](https://supabase.com/dashboard/project/wfovneedmwetxnzhhobh).
   - Paste the contents of `supabase/migrations/090_android_device_token_registry.sql`.
   - Click **Run** and verify successful execution.
2. **Execute Transactional Verification**:
   - Paste the contents of `supabase/tests/notification_phase7c_device_tokens_test.sql`.
   - Click **Run** and confirm all `[OK]` notices are emitted before the automatic `ROLLBACK`.

---

## 6. Strict Boundary Confirmation

- **No Application Builds**: No Gradle build, assemble, bundle, or install tasks were executed.
- **No Emulators/Devices Launched**: `npx react-native run-android` was never run.
- **No Production Deployments**: Migrations were not pushed via CLI (`supabase db push` was not executed).
- **Phase Boundary Respected**: Phase 7C corrections are complete; Phase 7D (Push Queue Dispatcher) was not started.
