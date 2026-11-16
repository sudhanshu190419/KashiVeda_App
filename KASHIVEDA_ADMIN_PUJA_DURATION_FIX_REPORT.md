# KASHIVEDA — ADMIN PUJA DURATION FIX & VERIFICATION REPORT
## Authoritative Ritual Duration Precedence in Booking End-Time Calculation

**Document Type:** Final Implementation, Database Validation & Engineering Audit Report  
**Target:** Authoritative Puja Duration Precedence in Scheduled End Time & LiveKit Integration  
**Migration:** `supabase/migrations/077_authoritative_puja_duration.sql`  
**Live PostgreSQL Validation:** Executed against PostgreSQL 18.4 (Port 5435) — **100% PASS**  
**Dedicated Contract Test Suite:** `__tests__/authoritative_puja_duration.test.ts` (20/20 Tests Passing — 100%)  
**Adjacent Regression Suites:**  
- `__tests__/booking_24h_payment_rules.test.ts` (20/20 Passing — 100%)  
- `__tests__/pandit_temple_specific_pricing.test.tsx` (22/22 Passing — 100%)  
- `__tests__/online_puja_upcoming_card.test.tsx` (10/10 Passing — 100%)  
**Remote Deployment Status:** Strictly local validation; zero remote database modifications or deployments (`supabase db push` was not executed).  
**Date:** 15 November 2026  

---

## 1. Executive Summary & Problem Resolved

During Pandit onboarding approval (migrations `029` and `065`), the database copied `puja_services.default_duration_minutes` into `pandit_puja_services.duration_minutes`. When an Admin later updated the standard ritual duration in the Next.js Admin Panel (`c:\Projects\kashi-veda-admin` at `/puja-catalog`), the authoritative booking RPC `public.create_or_validate_booking` evaluated:

```sql
v_duration_minutes := COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes);
```

Because `v_pandit_puja.duration_minutes` was non-null, the database used the stale Pandit offering duration rather than the updated Admin catalog duration. This created a critical architectural desynchronization:
1. The Mobile customer slot picker queried slots using the Admin's updated catalog duration (e.g., 90 minutes).
2. The database created the booking with the stale offering duration (e.g., 60 minutes).
3. The LiveKit Edge Function (`live-session-token`) calculated its video session cutoff from `scheduled_end_at + 30 minutes`, terminating the call 30 minutes before the 90-minute ritual could conclude.

**Resolution:**  
Migration `077_authoritative_puja_duration.sql` replaces `public.create_or_validate_booking` with the authoritative precedence order:
```sql
v_duration_minutes := COALESCE(v_puja.default_duration_minutes, v_pandit_puja.duration_minutes, 60);
IF v_duration_minutes IS NULL OR v_duration_minutes <= 0 THEN
    v_duration_minutes := 60;
END IF;
v_scheduled_end_at := p_scheduled_start_at + (v_duration_minutes || ' minutes')::interval;
```

---

## 2. Live Local PostgreSQL Database Validation (PostgreSQL 18.4)

### Database Environment Setup
To validate Migration 077 without risk of data loss or remote interference, a dedicated, disposable PostgreSQL 18.4 instance was initialized via `initdb -A trust` on Port 5435 using runner `scratch/validate_migration_077_database.py`.

### Step-by-Step Validation Log & Evidence

| Step | Operation / SQL Query | Result | Status |
|---|---|---|---|
| **1. Initial Check** | Check whether Migration 077 was previously applied to local/remote database | Not previously applied | **CONFIRMED** |
| **2. Apply Migration** | Execute `supabase/migrations/077_authoritative_puja_duration.sql` | `CREATE OR REPLACE FUNCTION`, `REVOKE`, `GRANT` executed with Exit Code 0 | **PASS** |
| **3. Catalog Duration Precedence** | `SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = 'create_or_validate_booking'` | Verified `v_duration_minutes := COALESCE(v_puja.default_duration_minutes, v_pandit_puja.duration_minutes, 60);` | **PASS** |
| **4. Catalog Security Definer** | `SELECT prosecdef FROM pg_proc WHERE proname = 'create_or_validate_booking'` | `prosecdef = true` | **PASS** |
| **5. Catalog search_path** | `SELECT proconfig FROM pg_proc WHERE proname = 'create_or_validate_booking'` | `search_path=public, extensions` | **PASS** |
| **6. ACL Revocation** | `SELECT has_function_privilege('anon', 'public.create_or_validate_booking(...)', 'execute')` | `false` (Execution revoked from anon & public) | **PASS** |
| **7. ACL Grants** | `SELECT has_function_privilege('authenticated', ...), has_function_privilege('service_role', ...)` | `true`, `true` (Execution granted to authenticated and service_role) | **PASS** |
| **8. Live Booking Execution** | Master duration = 90m, Offering duration = 60m (stale), Start = 2:30 PM (`14:30:00+05:30`) | Booking created: `scheduled_end_at` = 4:00 PM (`16:00:00+05:30`). Duration = **90 minutes** | **PASS** |
| **9. Overlap Rejection** | Attempt conflicting booking for same Pandit at 3:00 PM (`15:00:00+05:30`) within the 90m window | Raised SQL EXCEPTION: `Selected Pandit already has a booking or pending reservation during this time window.` | **PASS** |
| **10. Adjacent Booking** | Attempt adjacent booking for same Pandit starting at 4:00 PM (`16:00:00+05:30`) | Booking successfully permitted without false conflict | **PASS** |
| **11. Immutability Check** | Query pre-existing confirmed booking created prior to migration (`10:00:00` - `11:30:00`) | Timestamps completely unchanged: `2026-11-14 10:00:00+05:30` to `2026-11-14 11:30:00+05:30` | **PASS** |

### Live Booking Query Result Details:
```json
{
  "booking_id": "e09c46db-cdf9-4628-bdf6-72057cadf1b4",
  "scheduled_start_at": "2026-11-17 14:30:00+05:30",
  "scheduled_end_at": "2026-11-17 16:00:00+05:30",
  "calculated_duration_minutes": 90,
  "master_duration_minutes": 90,
  "pandit_offering_duration_minutes": 60,
  "status": "payment_pending",
  "puja_price": 1500.00,
  "advance_amount": 750.00,
  "balance_amount": 750.00
}
```

---

## 3. Function Contract, Signature & Invariants Verification

A unified diff between the previous effective definition in `069_cutover_temple_specific_puja_pricing.sql:430-740` and `077_authoritative_puja_duration.sql` confirms surgical precision:

```diff
--- 069_cutover_temple_specific_puja_pricing.sql
+++ 077_authoritative_puja_duration.sql
@@ -179,8 +179,8 @@
         RAISE EXCEPTION 'Invalid service mode: %', p_service_mode;
     END IF;
 
-    -- Authoritative Duration Resolution: Pandit override or Master Catalog default
-    v_duration_minutes := COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes);
+    -- Authoritative Duration Resolution: Master Catalog default takes priority over Pandit offering
+    v_duration_minutes := COALESCE(v_puja.default_duration_minutes, v_pandit_puja.duration_minutes, 60);
     IF v_duration_minutes IS NULL OR v_duration_minutes <= 0 THEN
         v_duration_minutes := 60;
     END IF;
```

### Invariants Verified:
1. **Exact Parameter Signature Retained:**
   ```sql
   public.create_or_validate_booking(
       p_pandit_id UUID,
       p_puja_service_id UUID,
       p_service_mode public.service_mode,
       p_scheduled_start_at TIMESTAMPTZ,
       p_address_id UUID DEFAULT NULL,
       p_temple_id UUID DEFAULT NULL,
       p_samagri_package_id UUID DEFAULT NULL,
       p_custom_samagri_item_ids UUID[] DEFAULT NULL,
       p_custom_samagri_quantities NUMERIC[] DEFAULT NULL,
       p_prasad_item_ids UUID[] DEFAULT NULL,
       p_prasad_quantities NUMERIC[] DEFAULT NULL
   ) RETURNS JSONB
   ```
2. **SECURITY DEFINER & Search Path:**
   - `SECURITY DEFINER` confirmed.
   - `SET search_path = public, extensions` confirmed.
3. **Execution ACLs:**
   - `REVOKE ALL ON FUNCTION public.create_or_validate_booking(...) FROM PUBLIC, anon;`
   - `GRANT EXECUTE ON FUNCTION public.create_or_validate_booking(...) TO authenticated, service_role;`
4. **Authorization & Security Checks:**
   - Caller authenticated via `auth.uid()`.
   - Caller profile must be active in `public.profiles`.
   - Concurrency lock: `SELECT * FROM public.pandit_profiles WHERE id = p_pandit_id FOR UPDATE`.
   - Pandit verification status (`'approved'`) and public availability (`'available'`).
   - Catalog allowed modes: `p_service_mode = ANY(v_puja.allowed_modes)`.
5. **Preservation of Business Logic:**
   - PostGIS geographic radius check for Home mode against `pandit_service_areas`.
   - Temple-specific offerings & pricing from `pandit_temple_puja_offerings` and `pandit_temples` (Migration 069).
   - Weekly operating hours (`pandit_availability_rules`) and unavailability blocks (`pandit_unavailability_blocks`).
   - 24-hour upfront payment rule (100% advance if scheduled `<= now() + 24 hours`).
   - Samagri package/custom items mutual exclusivity and itemized snapshots in `booking_line_items`.
   - Prasad snapshots in `booking_line_items`.
   - Idempotent payment order creation in `payment_orders`.

### Slot Discovery Manipulation Resilience
- **Query Examined:** `public.get_pandit_available_slots(p_pandit_id, p_date, p_duration_minutes DEFAULT 60)`.
- **Tamper-Proof Guarantee:** While `get_pandit_available_slots` accepts `p_duration_minutes` for advisory slot discovery, `create_or_validate_booking` **does not accept duration or scheduled end time from the client**.
- Even if a client calls `get_pandit_available_slots` with a spoofed 15-minute duration to find an otherwise blocked time slot, when that client calls `create_or_validate_booking`, the RPC retrieves the full 90-minute Admin catalog duration from `puja_services`, computes `v_scheduled_end_at = p_scheduled_start_at + 90 minutes`, and verifies the full 90-minute window against operating hours, unavailabilities, and overlapping bookings. Any conflicting booking attempt is rejected at the database level.

---

## 4. Verification of Existing Booking Preservation

Migration `077_authoritative_puja_duration.sql` strictly preserves the immutability of all past and existing bookings:
1. **Zero Database Updates:** The migration contains no `UPDATE`, `DELETE`, or schema modifications against `public.bookings` or `public.payment_orders`.
2. **Static Column Storage:** `public.bookings` stores `scheduled_start_at` and `scheduled_end_at` as static `TIMESTAMPTZ` values set at booking creation time. Modifying `puja_services.default_duration_minutes` in the Admin panel does not mutate existing rows.
3. **Reschedule Immutability:** In `056_booking_reschedule_rpcs.sql:1003`, `public.request_booking_reschedule` calculates duration as `v_duration := v_booking.scheduled_end_at - v_booking.scheduled_start_at`. It preserves the originally booked duration rather than re-evaluating the master catalog.
4. **LiveKit Schedule Integrity:** Active LiveKit token creation reads `booking.scheduled_end_at + 30 minutes` directly from the booking record. Past and existing scheduled calls will run for their originally confirmed duration without disruption.

---

## 5. Investigation of Adjacent UI & TypeScript Baseline Status

### A. UI Test (`service_mode_discovery_booking.test.tsx` — 10 Passed, 8 Failed)
- **Result:** Exit Code 1.
- **Failures:** Concentrated exclusively in Sections 1, 2, and 3 due to legacy hardcoded string assertions (e.g. `"Schedule Ritual Now"` vs `"Schedule Puja"`, `"Book a Pandit to perform your puja at home"` vs modern sacred mode cards).
- **Core Booking Logic (10/10 Passed):** All 10 tests in **Section 4 ("State Management & Discovery Isolation")** and **Section 5 ("BookingWizardScreen Dynamic Steps")** passed without error.
- **Causality:** Pre-existing UI baseline string mismatch originating from visual rehauls (`b433cfb` and `0945b79`); not caused by Migration 077. Assertions preserved per instructions.

### B. TypeScript Compilation (`npx tsc --noEmit` — 57 Errors)
- **Result:** Exit Code 1.
- **Touched Files:** **0 errors** in `__tests__/authoritative_puja_duration.test.ts`, `077_authoritative_puja_duration.sql`, `HomeScreen.tsx`, and `OnlinePujaUpcomingCard.tsx`.
- **Baseline Errors:** Pre-existing design-system typography variant deprecations (`labelSmall`, `bodySmall`, `titleLarge`), missing Node types in older test files, and Deno globals in Edge Functions.

---

## 6. Comprehensive Test Suite Matrix

| Test Suite / Validation Target | Result | Passing / Total | Classification |
|---|---|---|---|
| **Live PostgreSQL 18.4 Database Validation** | **PASS** | **11 / 11 checks** | **Disposable PostgreSQL Cluster (Port 5435)** |
| `__tests__/authoritative_puja_duration.test.ts` | **PASS** | **20 / 20** | **Dedicated Contract & Logic Suite** |
| `__tests__/booking_24h_payment_rules.test.ts` | **PASS** | **20 / 20** | **Adjacent 24h & Advance Rules Suite** |
| `__tests__/pandit_temple_specific_pricing.test.tsx` | **PASS** | **22 / 22** | **Migration 069 Triad Regression Suite** |
| `__tests__/online_puja_upcoming_card.test.tsx` | **PASS** | **10 / 10** | **LiveKit Home Card UI Suite** |
| `__tests__/service_mode_discovery_booking.test.tsx` | **FAIL** | **10 / 18** | **Pre-existing UI string mismatches; Booking Flow 10/10 Pass** |
| `npx tsc --noEmit` | **FAIL** | **57 errors** | **Pre-existing repository-wide type issues; 0 in touched files** |

---

## 7. Deployment Instructions (When Authorized)

Per project engineering rules, migrations are not pushed to remote environments without explicit user direction. When deployment is authorized:

```bash
# Push migration 077 to remote Supabase
npx supabase db push

# Or apply directly via psql / Supabase SQL Editor:
# Execute contents of supabase/migrations/077_authoritative_puja_duration.sql
```
