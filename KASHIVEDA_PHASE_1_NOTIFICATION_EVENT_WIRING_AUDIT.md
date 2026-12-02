# Kashi Veda — Phase 1 Notification Event Wiring Audit

**Type:** Read-only investigation
**Scope:** Does any real business event create the `notifications` rows that the new
in-app notification centre displays?
**Files reviewed:** `KASHIVEDA_NOTIFICATION_SYSTEM_READINESS_AUDIT.md`,
`KASHIVEDA_PHASE_1_IN_APP_NOTIFICATIONS_IMPLEMENTATION_REPORT.md`,
`supabase/migrations/*.sql` (001–083), `supabase/functions/**`,
`src/features/notifications/**`, `src/features/booking/**`, `src/features/pandit/**`.

**Changes made:** none. No files edited, no migrations created, no rows inserted, no
workflows altered, no credentials read or printed.

---

## 0. Bottom line

**No business event in the system writes a notification record.**

- There is **no `INSERT INTO public.notifications`** anywhere in the repository — not in
  migrations, not in any Edge Function, not in the client.
- There is **no trigger** on `bookings`, `payment_orders`, `refunds`, `kundli_orders`, or any
  other table that writes to `notifications`. The 40 triggers in the schema all target
  `updated_at` maintenance, video limits, refund dispatch, kundli document status, or the
  payment reconciliation queue.
- There is **no RPC** that inserts, enqueues, or creates notifications.
- The `pgmq` queue `push_notifications` exists (`016_cron_and_queues.sql:207`) but **has no
  producer** — nothing ever calls `pgmq.send(...)` for it, and no Edge Function consumes it.

Consequently the notification centre is **structurally complete but functionally starved**:
it reads `public.notifications` where `recipient_id = auth.uid()` **and
`channel = 'in_app'`**, and that table is never written to, so the list is always empty and
the Home bell badge is always zero.

A second, independent defect would hide rows even if they existed: the table default is
`channel = 'push'` (`010_engagement.sql:38`), while the centre filters on
`channel = 'in_app'`. Any future insert that omits `channel` would default to `push` and be
invisible to the notification centre.

---

## 1. Event-by-event findings

Legend for "Notification inserted": **No** = verified absent; the event completes all of its
own state transitions but writes nothing to `notifications`.

| # | Business event | Source (authoritative) | Triggered by | Notification inserted | `channel='in_app'` | `recipient_id` | `title`/`body`/`type` | `related_booking_id` | Centre can display |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Puja booking confirmed | `public.confirm_booking_payment` — latest definition `083_fix_confirm_booking_payment_astrology_enum.sql:33` | Client checkout completion, `razorpay-webhook`, `process-webhook-events`, `reconcile-payment-orders` | **No** | n/a | n/a | n/a | n/a | **No** |
| 2 | Payment captured & verified | `supabase/functions/razorpay-webhook/index.ts:269`, `process-webhook-events/index.ts:136`, `reconcile-payment-orders/index.ts:312`, `verify-payment-order` → `confirm_booking_payment` | Razorpay webhook / signature-verified verify call / reconciliation sweeper | **No** | n/a | n/a | n/a | n/a | **No** |
| 3 | Booking cancelled | `public.cancel_booking_and_calculate_refund` (`024_financial_backend_hardening.sql:40`), `public.pandit_cancel_booking` (`024:398`) | `src/features/booking/services/bookingService.ts:864`; pandit cancellation RPC | **No** | n/a | n/a | n/a | n/a | **No** |
| 4 | Booking rescheduled | `public.request_booking_reschedule` (`056_...:909`, body writes at `056:1167-1171`) | `src/features/booking/services/bookingService.ts:887` | **No** | n/a | n/a | n/a | n/a | **No** |
| 5 | Pandit assigned to booking | No assignment event exists. `pandit_id` is fixed at creation inside `create_or_validate_booking` (`056:620-655`, `INSERT ... pandit_id VALUES p_pandit_id`) | Customer chooses the pandit during booking | **No** | n/a | n/a | n/a | n/a | **No** |
| 6 | Refund processed | `public.reconcile_processed_refund` (`025_financial_refund_recovery.sql:184`); dispatch via trigger `trg_refund_automatic_dispatch` (`060_secure_automatic_refund_dispatch.sql:95`) → `trg_dispatch_requested_refund` → `execute-razorpay-refund` | Refund claim/reconcile cycle and automatic dispatch trigger | **No** | n/a | n/a | n/a | n/a | **No** |
| 7 | Kundli order status updated | `public.confirm_kundli_and_enable_payout` (`013_domain_schema_completion.sql:816`); trigger `trg_kundli_document_uploaded` (`019_kundli_document_upload_trigger.sql`) sets `document_uploaded`; `admin_cancel_kundli_order` (`026:24`); `admin_reassign_kundli_pandit` (`026:215`); `admin_upload_kundli_document` (`026:337`) | Pandit uploads document, admin actions | **No** | n/a | n/a | n/a | n/a | **No** |

**Result: 0 of 7 events generate usable in-app notifications.**

### Per-event detail

**1. Puja booking confirmed.**
`confirm_booking_payment` performs the authoritative state change — booking →
`confirmed`, `confirmed_at = now()` (`056:1634-1637`) — and marks the payment order paid. Its
side effects are limited to `bookings`, `payment_orders`, and (for balance flows) refund/credit
handling. There is no write to `notifications`. Verified: no `INSERT` and no function call that
would create a row.

**2. Payment captured and verified.**
Verification lives entirely server-side. `razorpay-webhook` validates the gateway signature and
then calls `confirm_booking_payment` (`razorpay-webhook/index.ts:267-280`);
`process-webhook-events` and `reconcile-payment-orders` do the same for queued/replayed events.
None of these functions reference `notifications` in any form (grep over
`supabase/functions/**` returns zero matches for `notifications`).

**3. Booking cancelled.**
`cancel_booking_and_calculate_refund` records cancellation, computes the refund, and (via
`refunds` insertion) can trigger the automatic refund dispatch. `pandit_cancel_booking` covers
the pandit-initiated path. Neither writes a notification.

**4. Booking rescheduled.**
`request_booking_reschedule` writes `scheduled_start_at`, `scheduled_end_at`,
`reschedule_count`, and sets `status = 'rescheduled'` (`056:1167-1171`). No notification row.

**5. Pandit assigned to a booking.**
There is **no assignment event to hook**. `bookings.pandit_id` is populated at booking creation
from the customer's chosen pandit (`056:643`, `p_pandit_id`), so a booking is never in an
"unassigned → assigned" transition that could emit an event. The nearest admin-style action,
`admin_reassign_kundli_pandit` (`026:215`), is kundli-specific and also writes no notification.

**6. Refund processed.**
`reconcile_processed_refund` transitions the refund to processed after the gateway confirms.
Automatic dispatch is a DB trigger on `refunds` insertion (`060:95-99`) that calls the
`execute-razorpay-refund` Edge Function. Neither the trigger nor the function writes to
`notifications`.

**7. Kundli order status updated.**
Status changes come from the upload trigger (`paid|in_progress → document_uploaded`,
`019:25-31`), `confirm_kundli_and_enable_payout`, and the three admin RPCs in `026`. All mutate
`kundli_orders` only.

---

## 2. Existing notification machinery

| Component | Status | Evidence |
|---|---|---|
| `public.notifications` table | **Exists**, 12 columns, 6 indexes | `010_engagement.sql:35-56` |
| `notification_channel` enum | Exists, includes `'in_app'`, `'push'`, `'whatsapp'`, `'email'` | `001_extensions_and_enums.sql:355-360` |
| `notification_status` enum | Exists: `queued`, `sent`, `failed`, `read` | `001_extensions_and_enums.sql:367-372` |
| Column default `channel` | **`'push'`** — not `'in_app'` | `010_engagement.sql:38` |
| RLS | Enabled; recipient SELECT/UPDATE, admin SELECT | `012_rls_and_permissions.sql:343, 1207-1222` |
| Realtime publication | `notifications` added | `015_realtime_setup.sql:47+` |
| Notification-producing trigger | **None** | 40 triggers enumerated; none target `notifications` |
| Notification-producing RPC | **None** | no `notifications` reference inside any function body |
| Notification-producing Edge Function | **None** | grep over `supabase/functions/**` → 0 matches |
| `push_notifications` pgmq queue | Created, **never produced to, never consumed** | `016_cron_and_queues.sql:207-208` |
| Client write path | **Read/update only** | `notificationsService` exposes `fetchPage`, `fetchUnreadCount`, `markAsRead`, `markManyAsRead` — no insert |

### Why the centre shows nothing

`src/features/notifications/services/notificationsService.ts` queries:

```
supabase.from('notifications')
  .select('*')
  .eq('recipient_id', recipientId)
  .eq('channel', 'in_app')
  .order('created_at', { ascending: false })
```

Both filters are mandatory. With no producer, the result set is empty by construction, so:

- notification list → always the empty state,
- `fetchUnreadCount` → always `0`,
- Home bell dot → never renders (`unreadCount > 0` guard),
- Realtime subscription (`INSERT` on `notifications`) → never fires.

### Type vocabulary mismatch (latent)

The centre understands 13 notification types (`booking.confirmed`,
`booking.payment_succeeded`, `booking.cancelled`, `booking.rescheduled`,
`booking.pandit_assigned`, `payment.refund_processed`, `kundli.order_status`,
`admin.announcement`, …) and routes them to screens. `notifications.type` is a free-text
`TEXT` column (`010_engagement.sql:39`), so nothing enforces that string vocabulary; whichever
producer is eventually added must emit exactly these values or the UI falls back to a generic
label and no navigation target.

---

## 3. Verified vs assumed

**Verified from files (high confidence)**

- No `INSERT INTO public.notifications` anywhere in `supabase/migrations`, `supabase/functions`,
  or `src` (including dynamic-SQL and `EXECUTE format(...)` forms).
- No trigger, RPC, cron job, or Edge Function writes notifications.
- The `push_notifications` queue is created and never used.
- `channel` defaults to `'push'`; the centre filters `'in_app'`.
- All seven events complete their own DB state transitions without notifying.
- The client never inserts notifications.

**Assumed / not verifiable locally (medium–low confidence)**

- That the **deployed** remote database matches these migrations. If a notification producer
  exists only in the remote project (e.g. added outside version control), this audit would not
  see it. Not verifiable without querying the live project, which was out of scope.
- That no rows currently exist in `public.notifications`. Not counted — doing so would require
  live credentials, which were deliberately not accessed.
- That the `pgmq` extension and queues are actually provisioned in the remote project.

**Out of scope**

- Whether Realtime is enabled on the remote project (`015` is local intent only).
- Any historical/backfill data.

---

## 4. Impact

The Phase 1 notification centre, its tests, RLS, Realtime wiring and navigation are complete and
correct **as a consumer**. The missing piece is entirely on the **producer** side: nothing in the
booking, payment, refund, or kundli lifecycles emits a notification. Users will see an empty
notification list and no bell badge regardless of booking activity.

## 5. Options (documented only — nothing implemented)

1. **In-database producers.** Add `INSERT INTO public.notifications (... channel 'in_app' ...)`
   inside the authoritative RPCs (`confirm_booking_payment`, `cancel_booking_and_calculate_refund`,
   `request_booking_reschedule`, `reconcile_processed_refund`) so notification creation is atomic
   with the business state change.
2. **Trigger-based producers.** `AFTER UPDATE OF status ON public.bookings` (and
   `kundli_orders`), mapping status transitions to the centre's type vocabulary.
3. **Server-side producers in Edge Functions.** Emit after webhook verification succeeds — but
   this risks divergence from DB truth and duplicates on replay, so the RPC/trigger placement is
   preferable.
4. **Fix the channel default** (or always set `channel` explicitly) so rows cannot silently land
   as `'push'` and become invisible to the in-app centre.

Any of these would be a schema/behaviour change and is therefore explicitly **not** performed by
this audit.

---

## 6. Evidence index

| Claim | File:line |
|---|---|
| Notifications table definition | `supabase/migrations/010_engagement.sql:35-56` |
| `channel` default `'push'` | `supabase/migrations/010_engagement.sql:38` |
| `type` is free-text | `supabase/migrations/010_engagement.sql:39` |
| `in_app` enum member | `supabase/migrations/001_extensions_and_enums.sql:355-360` |
| RLS enable + policies | `supabase/migrations/012_rls_and_permissions.sql:343, 1207-1222` |
| Realtime publication | `supabase/migrations/015_realtime_setup.sql:47+` |
| Unused `push_notifications` queue | `supabase/migrations/016_cron_and_queues.sql:207-208` |
| Booking RPC latest def | `supabase/migrations/083_fix_confirm_booking_payment_astrology_enum.sql:33` |
| Booking confirmed transition | `supabase/migrations/056_...:1634-1637` |
| Payment webhook → confirm RPC | `supabase/functions/razorpay-webhook/index.ts:267-280` |
| Replay → confirm RPC | `supabase/functions/process-webhook-events/index.ts:136` |
| Reconciliation → confirm RPC | `supabase/functions/reconcile-payment-orders/index.ts:312` |
| Client cancel call | `src/features/booking/services/bookingService.ts:864` |
| Client reschedule call | `src/features/booking/services/bookingService.ts:887` |
| Reschedule status write | `supabase/migrations/056_...:1167-1171` |
| Pandit fixed at creation | `supabase/migrations/056_...:620-655` |
| Refund reconcile | `supabase/migrations/025_financial_refund_recovery.sql:184` |
| Refund dispatch trigger | `supabase/migrations/060_secure_automatic_refund_dispatch.sql:95-99` |
| Kundli document status trigger | `supabase/migrations/019_kundli_document_upload_trigger.sql:25-31` |
| Kundli admin RPCs | `supabase/migrations/026_kundli_admin_operations.sql:24, 215, 337` |
| Centre read filter | `src/features/notifications/services/notificationsService.ts` (`fetchPage`) |
| Client write surface (no insert) | `src/features/notifications/services/notificationsService.ts` |
