# KASHIVEDA — ADMIN PUJA DURATION CONFIGURATION AUDIT
## Comprehensive Read-Only Technical Investigation Report

**Audit Target:** Puja Duration Lifecycle across Database, Admin Panel (`c:\Projects\kashi-veda-admin`), Mobile App, and LiveKit.  
**Investigation Mode:** STRICTLY READ-ONLY (No migrations, code edits, or deployments applied).  
**Date:** 15 November 2026  

---

## A. Existing Capability Direct Answers

| Question | Status | Summary |
|---|---|---|
| **Admin can configure duration?** | **YES** | Implemented in Next.js Admin Panel at `/puja-catalog`. Form input `Default Duration (Minutes) *` exists in `RitualFormModal` and persists via `savePujaService`. |
| **Duration is stored in database?** | **YES** | Stored in PostgreSQL column `public.puja_services.default_duration_minutes INTEGER CHECK (default_duration_minutes > 0)`. |
| **Duration is saved per Puja?** | **YES** | Every master ritual row in `public.puja_services` maintains its own independent duration value. |
| **Different Pujas can have different durations?** | **YES** | Rudrabhishek (e.g. 90m), Griha Pravesh (e.g. 120m), and daily aartis can each have different durations in `puja_services`. |
| **Booking end time is calculated automatically?** | **YES** | Authoritative database RPC `create_or_validate_booking` calculates `v_scheduled_end_at := p_scheduled_start_at + (v_duration_minutes \|\| ' minutes')::interval`. |
| **LiveKit uses the calculated end time?** | **YES** | Edge Function `live-session-token` dynamically derives its hard session cutoff from `booking.scheduled_end_at + 30 minutes`. |

---

## B. Source-Code Evidence

### 1. Database Schema & Migrations (`c:\Projects\KashiVeda\supabase\migrations`)
- **`public.puja_services`:**  
  [`004_puja_catalog.sql:27-37`](file:///c:/Projects/KashiVeda/supabase/migrations/004_puja_catalog.sql#L27-L37): Defines `default_duration_minutes INTEGER CHECK (default_duration_minutes > 0)`.
- **`public.pandit_puja_services`:**  
  [`004_puja_catalog.sql:55-66`](file:///c:/Projects/KashiVeda/supabase/migrations/004_puja_catalog.sql#L55-L66): Defines `duration_minutes INTEGER CHECK (duration_minutes > 0)`.
- **`public.bookings`:**  
  [`006_bookings.sql:19-20, 35`](file:///c:/Projects/KashiVeda/supabase/migrations/006_bookings.sql#L19-L35): Defines `scheduled_start_at TIMESTAMPTZ NOT NULL`, `scheduled_end_at TIMESTAMPTZ NOT NULL`, and `CONSTRAINT chk_booking_scheduled_time CHECK (scheduled_end_at > scheduled_start_at)`.  
  *(Note: `public.bookings` stores the start and end timestamps statically; there is no separate `duration_minutes` column on `bookings`).*
- **Slot Discovery RPC (`get_pandit_available_slots`):**  
  [`033_pandit_available_slots_rpc.sql:13-17, 97-98`](file:///c:/Projects/KashiVeda/supabase/migrations/033_pandit_available_slots_rpc.sql#L13-L98): Accepts `p_duration_minutes INTEGER DEFAULT 60` and evaluates slot availability:  
  `WHILE (v_curr_slot + (v_duration || ' minutes')::interval) <= v_window_end LOOP`.
- **Authoritative Booking Creation RPC (`create_or_validate_booking`):**  
  [`069_cutover_temple_specific_puja_pricing.sql:611-617`](file:///c:/Projects/KashiVeda/supabase/migrations/069_cutover_temple_specific_puja_pricing.sql#L611-L617) (and [`061_require_full_payment_within_24_hours.sql:171-177`](file:///c:/Projects/KashiVeda/supabase/migrations/061_require_full_payment_within_24_hours.sql#L171-L177)):  
  ```sql
  -- Authoritative Duration Resolution: Pandit override or Master Catalog default
  v_duration_minutes := COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes);
  IF v_duration_minutes IS NULL OR v_duration_minutes <= 0 THEN
      v_duration_minutes := 60;
  END IF;

  v_scheduled_end_at := p_scheduled_start_at + (v_duration_minutes || ' minutes')::interval;
  ```
- **RLS Security Policies:**  
  [`012_rls_and_permissions.sql:522-532`](file:///c:/Projects/KashiVeda/supabase/migrations/012_rls_and_permissions.sql#L522-L532):  
  `puja_services_select_public` allows public read of active services.  
  `puja_services_all_admin` restricts INSERT, UPDATE, DELETE strictly to `public.is_admin()`.

---

### 2. Admin Panel (`c:\Projects\kashi-veda-admin`)
- **Puja Catalog Route:**  
  [`c:\Projects\kashi-veda-admin\app\(dashboard)\puja-catalog\page.tsx`](file:///c:/Projects/kashi-veda-admin/app/\(dashboard\)/puja-catalog/page.tsx): Main dashboard page for Master Puja Catalog management.
- **Catalog View & Table:**  
  [`c:\Projects\kashi-veda-admin\components\admin\puja-catalog\puja-catalog-view.tsx:295, 355`](file:///c:/Projects/kashi-veda-admin/components/admin/puja-catalog/puja-catalog-view.tsx#L295-L355): Displays `Duration` column with `<Clock className="h-3 w-3" /> {item.default_duration_minutes}m`.
- **Add / Edit Ritual Modal:**  
  [`c:\Projects\kashi-veda-admin\components\admin\puja-catalog\modals\ritual-form-modal.tsx:188-205`](file:///c:/Projects/kashi-veda-admin/components/admin/puja-catalog/modals/ritual-form-modal.tsx#L188-L205):  
  ```tsx
  <div>
    <label className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
      Default Duration (Minutes) *
    </label>
    <input
      type="number"
      min="15"
      step="15"
      value={durationMinutes}
      onChange={(e) => setDurationMinutes(parseInt(e.target.value) || 60)}
      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
      required
    />
    <span className="text-[11px] text-muted-foreground mt-0.5 block">
      Standard ritual baseline time (e.g. 60, 90, 120 mins). Pandits inherit this by default.
    </span>
  </div>
  ```
- **Server Action & Database Persistence:**  
  [`c:\Projects\kashi-veda-admin\lib\actions\puja-catalog-management.ts:240-330`](file:///c:/Projects/kashi-veda-admin/lib/actions/puja-catalog-management.ts#L240-L330):  
  Function `savePujaService` validates `duration > 0`, enforces Admin role (`await requireAdmin(supabase)`), executes `supabase.from("puja_services").insert/update`, and logs the operation to `admin_audit_logs`.
- **TypeScript Types:**  
  [`c:\Projects\kashi-veda-admin\lib\types\puja-catalog.ts:27, 39`](file:///c:/Projects/kashi-veda-admin/lib/types/puja-catalog.ts#L27-L39): Declares `default_duration_minutes: number`.

---

### 3. Customer Mobile App (`c:\Projects\KashiVeda\src`)
- **Discovery Service:**  
  [`src/features/discovery/services/discoveryService.ts:131`](file:///c:/Projects/KashiVeda/src/features/discovery/services/discoveryService.ts#L131): `fetchPujaDetail` selects `default_duration_minutes` from `puja_services`.
- **Booking Wizard Slot Selection:**  
  [`src/features/booking/screens/BookingWizardScreen.tsx:815-821`](file:///c:/Projects/KashiVeda/src/features/booking/screens/BookingWizardScreen.tsx#L815-L821):  
  Passes `durationMinutes={puja.default_duration_minutes || 60}` to `BookingTimeSlotSelector`.
- **Slot Discovery Invocation:**  
  [`src/features/booking/components/BookingTimeSlotSelector.tsx:38-40`](file:///c:/Projects/KashiVeda/src/features/booking/components/BookingTimeSlotSelector.tsx#L38-L40):  
  Invokes `bookingService.fetchPanditAvailability(panditId, dateStr, durationMinutes)`.
- **Booking Creation Submission:**  
  [`src/features/booking/services/bookingService.ts:223-248`](file:///c:/Projects/KashiVeda/src/features/booking/services/bookingService.ts#L223-L248):  
  Invokes `create_or_validate_booking` passing ONLY `p_scheduled_start_at`. The client **does not and cannot pass `p_scheduled_end_at`**.
- **Upcoming Puja Home Card:**  
  [`src/features/booking/hooks/useUpcomingOnlinePuja.ts:108-115`](file:///c:/Projects/KashiVeda/src/features/booking/hooks/useUpcomingOnlinePuja.ts#L108-L115):  
  Calculates join window: `windowStartMs = startMs - 15m`, `windowEndMs = endMs + 30m`.
- **LiveKit Token & Hard Cutoff:**  
  [`supabase/functions/live-session-token/index.ts:504-525, 574-585`](file:///c:/Projects/KashiVeda/supabase/functions/live-session-token/index.ts#L504-L585):  
  Evaluates `windowStartMs = startMs - earlyBufferMins` (30m Pandit, 15m Customer).  
  Evaluates `windowEndMs = endMs + 30 * 60 * 1000`.  
  Caps token TTL at `windowEndMs` and rejects join requests when `now > windowEndMs`.

---

## C. Current Booking Flow

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Admin User
    actor Devotee as Customer (App)
    participant AdminApp as Next.js Admin Panel
    participant MobApp as React Native Mobile App
    participant DB as Supabase PostgreSQL (RPC)
    participant LK as LiveKit Edge Function

    Admin->>AdminApp: Configures Puja "Rudrabhishek" duration = 90 mins
    AdminApp->>DB: UPDATE public.puja_services SET default_duration_minutes = 90
    
    Devotee->>MobApp: Selects "Rudrabhishek", Mode = Remote, Pandit = X
    MobApp->>DB: fetchPujaDetail (reads default_duration_minutes = 90)
    MobApp->>DB: get_pandit_available_slots(pandit_id, date, p_duration_minutes = 90)
    DB-->>MobApp: Returns slots with >= 90 mins contiguous availability
    
    Devotee->>MobApp: Picks 2:30 PM slot & confirms booking
    MobApp->>DB: create_or_validate_booking(p_scheduled_start_at = 2:30 PM)
    Note over DB: Resolves duration = 90 mins<br/>Calculates scheduled_end_at = 4:00 PM<br/>Checks working hours & overlap for 2:30-4:00 PM<br/>Saves immutable timestamps in public.bookings
    DB-->>MobApp: Returns booking record (KV-BK-...)

    Note over Devotee, LK: On Puja Day (17 Nov)
    Devotee->>LK: Calls live-session-token
    Note over LK: startMs = 2:30 PM (Customer opens 2:15 PM)<br/>endMs = 4:00 PM<br/>Cutoff windowEndMs = 4:30 PM (endMs + 30m)
```

---

## D. Identified Gaps

### 1. Stagnant Pandit Offering Duration Override (Primary Functional Discrepancy)
- **Problem:** When a Pandit application is approved ([`029_pandit_mode_specific_pricing.sql:468`](file:///c:/Projects/KashiVeda/supabase/migrations/029_pandit_mode_specific_pricing.sql#L468) and [`065_finalize_pandit_approval_hardening.sql:360`](file:///c:/Projects/KashiVeda/supabase/migrations/065_finalize_pandit_approval_hardening.sql#L360)), the database copies the catalog duration into `pandit_puja_services.duration_minutes`:
  `COALESCE(v_puja.default_duration_minutes, 60)`.
- In `create_or_validate_booking` ([`069_cutover_temple_specific_puja_pricing.sql:612`](file:///c:/Projects/KashiVeda/supabase/migrations/069_cutover_temple_specific_puja_pricing.sql#L612)):
  `v_duration_minutes := COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes);`
- **The Defect:** If the Admin later changes `default_duration_minutes` from 60 to 90 minutes in `kashi-veda-admin`:
  - `puja_services` is updated to 90.
  - `BookingWizardScreen.tsx:818` reads 90 from `puja_services` and queries 90-minute slots.
  - BUT `pandit_puja_services.duration_minutes` still has 60!
  - `create_or_validate_booking` prioritizes `v_pandit_puja.duration_minutes` (60) via `COALESCE`, calculating `scheduled_end_at = start + 60m` instead of `start + 90m`!
- **Root Cause:** Pandits have no UI or workflow to customize duration; storing a static snapshot in `pandit_puja_services` shadows future Admin catalog updates.

### 2. Lack of Explicit `duration_minutes` Snapshot Column on `public.bookings`
- Currently, `public.bookings` contains `scheduled_start_at` and `scheduled_end_at`, but no explicit `duration_minutes` column.
- The duration is derived mathematically: `EXTRACT(EPOCH FROM (scheduled_end_at - scheduled_start_at)) / 60`. While mathematically correct, an explicit snapshot column prevents any ambiguity in customer receipts and reporting.

### 3. No Mode-Specific Duration Differentiation
- `puja_services` has one global `default_duration_minutes`.
- An Online Puja (`remote`) is typically shorter (45–60 minutes), whereas a Home Puja (`home`) for the same ritual often requires 120–180 minutes due to setup, havan, and family rituals. Currently, the Admin cannot set different baseline durations per service mode.

---

## E. Recommended Approach (Minimal Production Design)

To make Admin configuration 100% authoritative without breaking existing features:

1. **Reconcile Duration Resolution in `create_or_validate_booking`:**
   In future database updates, update the resolution logic:
   ```sql
   -- If Pandit has an explicit, intentional override different from default, use it;
   -- otherwise, default directly to the Admin-managed master catalog:
   v_duration_minutes := COALESCE(v_puja.default_duration_minutes, v_pandit_puja.duration_minutes, 60);
   ```
   Or set `pandit_puja_services.duration_minutes = NULL` on initial approval so `COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes)` cleanly resolves to `v_puja.default_duration_minutes`.

2. **Add `duration_minutes` Snapshot to `public.bookings` (Optional Polish):**
   When creating a booking, store `duration_minutes: v_duration_minutes` directly on `public.bookings`.

3. **Preserve Immutability of Existing Bookings:**
   Never dynamically join `puja_services.default_duration_minutes` to calculate historical booking schedules. The existing design already stores static `scheduled_start_at` and `scheduled_end_at`, which guarantees zero retro-active corruption.

---

## F. Example Illustrative Workflow

*(The durations below are purely illustrative to demonstrate timing mechanics).*

| Parameter | Value | Source |
|---|---|---|
| **Puja Service** | Rudrabhishek | Master Catalog (`public.puja_services`) |
| **Admin-Configured Duration** | 90 minutes | Admin Panel (`/puja-catalog`) |
| **Customer Selected Start** | 2:30 PM IST (14:30) | Customer Slot Picker (`BookingTimeSlotSelector`) |
| **Calculated Booking End** | 4:00 PM IST (16:00) | `create_or_validate_booking` RPC (`start + 90m`) |
| **Pandit Joining Window Opens** | 2:00 PM IST (14:00) | `startMs - 30m` (`live-session-token`) |
| **Customer Joining Window Opens**| 2:15 PM IST (14:15) | `startMs - 15m` (`live-session-token`) |
| **Session Conclusion / Ritual End**| 4:00 PM IST (16:00) | `booking.scheduled_end_at` |
| **LiveKit Hard Shutdown Cutoff** | 4:30 PM IST (16:30) | `endMs + 30m` (`live-session-token`) |

---

## G. Regression and Compatibility Risks

1. **Existing Confirmed Bookings:**
   - **Risk:** ZERO.
   - **Reason:** Existing bookings have fixed `scheduled_start_at` and `scheduled_end_at` stored in PostgreSQL. Changing a catalog duration does not trigger any update on existing rows in `public.bookings`.
2. **Pandit Availability & Slot Discovery:**
   - **Risk:** Low / Expected.
   - **Reason:** When duration increases from 60m to 90m, slots with only 60m free space will disappear from the customer picker. This is correct business behavior (prevents booking a 90m ritual in a 60m gap).
3. **Double-Booking Prevention:**
   - **Risk:** ZERO.
   - **Reason:** Overlap checks use `[scheduled_start_at, scheduled_end_at]` intervals against other bookings and Pandit blocks.
4. **Booking Dakshina Pricing:**
   - **Risk:** ZERO.
   - **Reason:** Pricing is dakshina configured by Pandit/mode, not a per-minute calculation.
5. **LiveKit Integration:**
   - **Risk:** ZERO.
   - **Reason:** `live-session-token` dynamically calculates `windowEndMs = endMs + 30m`. It naturally expands or contracts based on `booking.scheduled_end_at`.

---

## H. Final Verification Verdict

### **PARTIALLY SUPPORTED — SMALL CHANGES REQUIRED**

- **Why it is Supported:**  
  The complete Admin UI (`c:\Projects\kashi-veda-admin`), the database table (`public.puja_services.default_duration_minutes`), the slot discovery RPC (`get_pandit_available_slots`), the booking calculation logic (`create_or_validate_booking`), and the LiveKit window computation (`live-session-token`) **already exist and are fully wired end-to-end**.
- **Why Small Changes are Required:**  
  The `pandit_puja_services.duration_minutes` shadow copy populated during onboarding currently intercepts `COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes)`. Reconciling this fallback so that Admin catalog changes immediately govern new bookings is the only required adjustment.

