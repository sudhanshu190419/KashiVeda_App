# KASHIVEDA — Complete In-App Notification Coverage Audit

**Type:** read-only audit. No source file, migration, trigger, Edge Function, schema, policy or workflow was modified. No notification was created. No production data was read or written.

**Audited:** `C:\Projects\KashiVeda` — migrations `001`–`084`, all 10 Edge Functions, every `src/features/*` service/hook/screen, the notification feature, the pg_cron schedules and the pgmq queues.

**Sources of truth used:** the SQL migration files (authoritative schema and RPCs), the Edge Function TypeScript, the React Native services that call them, and the existing reports `KASHIVEDA_NOTIFICATION_SYSTEM_READINESS_AUDIT.md`, `KASHIVEDA_PHASE_1B_NOTIFICATION_PRODUCERS_IMPLEMENTATION_REPORT.md`, `KASHIVEDA_MIGRATION_084_FINAL_VALIDATION_REPORT.md`.

---

## 0. Method, and what counts as "implemented"

An event was only recorded as real when a database write, RPC, trigger, cron job or Edge Function could actually produce the state named in the event. Screens and buttons were treated as UI only. Concretely:

- `booking_status` has 10 values but only `draft`, `payment_pending`, `confirmed`, `rescheduled`, `completed` and `cancelled` are ever written by a migration or Edge Function. **`upcoming`, `in_progress`, `disputed`, `resolved` are never written anywhere** — they are dead enum values, so no notification can hang off them.
- `kundli_order_status` has 9 values; **`in_progress`, `customer_confirmed` and `disputed` are never written**. `confirm_kundli_and_enable_payout` *accepts* `customer_confirmed` as input but nothing sets it.
- `astrology_subscription_status.payment_failed` is **never written**; `expired` is written only by the daily housekeeping cron, `cancelled` only by the admin-cancel and reconciliation RPCs.
- `astrology_deliveries` rows are created as `queued` by the daily dispatch cron and **no code path ever marks them `sent`** — there is no delivery worker.
- The only code in the entire repository that inserts into `public.notifications` is `public.create_in_app_notification` (migration 084), called exclusively by three triggers.

---

## 1. Notification infrastructure as it exists today

### 1.1 `public.notifications` (migration 010, extended by 084)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `recipient_id` | uuid → `profiles(id)` | customer or pandit user id |
| `channel` | `notification_channel` | `in_app`, `push`, `whatsapp`, `email`; **column default is `push`** — every producer must write `in_app` explicitly |
| `type` | **TEXT (free-form)** | no CHECK, no enum: a new type needs no migration, but see §10 risk #1 |
| `title`, `body` | text | English source copy |
| `related_booking_id` | uuid → `bookings(id)` | **only** booking linkage; no kundli/astrology/payout reference |
| `status` | `notification_status` | `queued`, `sent`, `failed`, `read` |
| `provider_message_id`, `sent_at`, `read_at`, `created_at` | | |
| `event_key` | text, UNIQUE (084) | required by the writer; the dedupe key |

Security posture (unchanged, verified): RLS enabled; 3 policies (`select_recipient`, `update_recipient`, `select_admin`); `authenticated` holds `SELECT` and `UPDATE(read_at)` only; **no INSERT policy and no INSERT grant**; the table is in the `supabase_realtime` publication.

### 1.2 The only producer path

`public.create_in_app_notification(recipient, type, title, body, related_booking_id, event_key)` — `SECURITY DEFINER`, `search_path=''`, EXECUTE revoked from `PUBLIC`/`anon`/`authenticated`, idempotent on a required `event_key`, always writes `channel='in_app'`.

Attached triggers:

| Trigger | Table | Event |
| --- | --- | --- |
| `trg_notify_booking_event` | `bookings` AFTER UPDATE OF status | confirmed / cancelled / rescheduled |
| `trg_notify_refund_processed` | `refunds` AFTER UPDATE OF status → `processed` | refund completed |
| `trg_notify_kundli_status` | `kundli_orders` AFTER UPDATE OF status | 7 kundli statuses |

### 1.3 Scheduling and queues that already exist

| Job / queue | Schedule | What it does | Notification today |
| --- | --- | --- | --- |
| `daily_astrology_subscription_housekeeping` | `5 0 * * *` | active → `expired` | none |
| `daily_astrology_delivery_dispatch` | `30 0 * * *` | inserts `astrology_deliveries` rows (`queued`) | none |
| `stale_payment_order_housekeeping` | `*/10 * * * *` | expires payment orders, cancels `payment_pending` bookings | none (and suppressed by design, see 084 C2) |
| `cron_dispatch_queued_refunds` | periodic | claims + dispatches refunds | none |
| `cron_dispatch_webhook_worker` / `cron_dispatch_reconciliation_worker` | periodic | webhook + reconciliation workers | none |
| `cron_dispatch_livekit_shutdown_worker` | every minute | closes due/cancelled LiveKit sessions | none |
| pgmq `whatsapp_messages`, `push_notifications`, `astrology_deliveries`, `pandit_payouts` | declared in 016 | — | **no consumer Edge Function exists for any of them** |

**Reminder infrastructure does not exist.** There is no cron job, queue or trigger that looks at `bookings.scheduled_start_at`, `live_sessions.scheduled_start_at` or `astrology_subscriptions.ends_at` to produce a time-based event.

### 1.4 Client-side constraints discovered (these gate every recommendation below)

1. `src/features/notifications/types.ts` declares exactly 13 types. `NOTIFICATION_TYPE_ICON` and `TYPE_LABEL` are `Record<NotificationType, …>` and are indexed with **no fallback**:
   ```ts
   const iconConfig = NOTIFICATION_TYPE_ICON[notification.type];   // undefined for an unknown type
   const typeLabel  = isHi ? TYPE_LABEL[notification.type].hi : …; // throws
   ```
   Because `notifications.type` is free TEXT, a producer emitting a new string crashes the notification list item. **Any new type must ship in the client map first.**
2. `getNavTarget()` only deep-links booking types (via `related_booking_id`) and `kundli.order_status`; everything else returns `null` and is non-tappable.
3. Kundli notifications pass `related_booking_id = NULL` (there is no kundli column), so `getNavTarget` falls through to the `KundliOrders` list — never the specific order.
4. `admin.announcement` is mapped to `null` (non-tappable) and has no producer, no table and no admin RPC.
5. Admin accounts cannot use the mobile app at all: `AdminNoticeScreen` signs them out and points to `https://admin.kashiveda.org`.

---

## 2. Module A — Puja booking and payment

**Real transitions:** `draft` → `payment_pending` (`create_or_validate_booking`) → `confirmed` (`confirm_booking_payment`, migration 083) → `completed` (`mark_booking_completed`) or `cancelled` (`cancel_booking_and_calculate_refund`, `pandit_cancel_booking`, `expire_stale_payment_orders`) or `rescheduled` (`request_booking_reschedule` + prepone fee + approve). Balance payments use a second order (`create_booking_balance_payment_order`) with **no booking status change**.

| # | Business event | Trigger / authoritative source | Recipient | Exists? | Covered by a producer? | PG tested | Prod verified | Recommended type | Deep link | Timing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | Booking created, awaiting payment | `bookings` INSERT + `payment_orders` `created` | Customer | Yes | No | n/a | No | none | — | no notification |
| A2 | Advance payment confirmed / booking confirmed | `bookings.status → confirmed` | Customer | Yes | **Yes** — `booking.confirmed` | Yes | No | `booking.confirmed` | `BookingDetail(bookingId)` | immediate |
| A3 | Pandit assigned | same transition, `pandit_profiles.user_id` | Pandit | Yes | **Yes** — `booking.pandit_assigned` | Yes | No | `booking.pandit_assigned` | `BookingDetail` | immediate |
| A4 | Payment failed / checkout abandoned | `payment_orders.status → failed/expired` (`stale_payment_order_housekeeping`) | Customer | Yes | **No** (booking cancellation is deliberately silenced by C2) | n/a | No | `booking.payment_failed` (type already exists) | `BookingDetail` → `Bookings` | immediate |
| A5 | Customer cancels a paid booking | `cancel_booking_and_calculate_refund` | Pandit (actor excluded) | Yes | **Yes** — `booking.cancelled` | Yes | No | `booking.cancelled` | `BookingDetail` | immediate |
| A6 | Pandit cancels a booking | `pandit_cancel_booking` | Customer | Yes | **Yes** — `booking.cancelled` | Yes | No | `booking.cancelled` | `BookingDetail` | immediate |
| A7 | Booking rescheduled | `bookings.status → rescheduled`, `reschedule_count` | Counterparty | Yes | **Yes** — `booking.rescheduled` | Yes | No | `booking.rescheduled` | `BookingDetail` | immediate |
| A8 | Balance payment received | `booking_balance` order → `paid` inside `confirm_booking_payment`; booking status unchanged | Customer | Yes | **No** | n/a | No | `booking.payment_succeeded` (exists) | `BookingDetail` | immediate |
| A9 | Booking completed by pandit | `mark_booking_completed` → `completed` | Customer | Yes | **No** | n/a | No | `booking.completed` (new) | `BookingDetail` | immediate |
| A10 | Review request after completion | same transition (fan-out) | Customer | Yes | **No** | n/a | No | `booking.review_request` (new) | `BookingDetail` | delayed (+2 h) |
| A11 | Customer submits a review | `submit_booking_review` → `reviews` INSERT | Pandit | Yes | **No** | n/a | No | `pandit.review_received` (new) | `PanditProfile` | immediate |
| A12 | Upcoming puja reminder | `bookings.scheduled_start_at` (no job exists) | Customer + Pandit | Yes | **No** | n/a | No | `booking.upcoming_reminder` (exists) | `BookingDetail` | scheduled T-24 h / T-1 h |
| A13 | Ritual starting reminder | `scheduled_start_at` − 30 min | Customer + Pandit | Yes | **No** | n/a | No | `booking.ritual_reminder` (exists) | `BookingDetail` | scheduled |
| A14 | Admin reassigns/updates assignment | none implemented | Pandit | No | No | n/a | No | `pandit.assignment_update` (exists, unused) | `BookingDetail` | — |

**Notes.** A2/A3 fire on any transition *into* `confirmed`, so a booking that is somehow re-confirmed cannot duplicate (unique `event_key`). A4 must be driven from `payment_orders`, not from the booking cancellation, because migration 084 C2 intentionally emits nothing for `payment_pending → cancelled`. A9/A10 need a new type in the client union before the trigger ships.
## 3. Module B — Online Puja / LiveKit sessions

**Real lifecycle:** `live_sessions` row (`status='created'`), `status='live'` set by `live-session-token` when **either party** first obtains a token (`actual_started_at`, `customer_token_issued_at`, `pandit_token_issued_at`), terminal `ended`/`cancelled` written by `close-expired-live-sessions` (invoked by the 1-minute cron, only for sessions past `scheduled_end_at + 30 min` or whose booking is cancelled). There is **no explicit "start session" or "end session" action** in the app, and no `live_sessions` trigger of any kind.

| # | Business event | Trigger / authoritative source | Recipient | Exists? | Covered? | PG tested | Prod verified | Recommended type | Deep link | Timing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B1 | Online session scheduled | `live_sessions` upsert with `scheduled_start_at` | C + P | Yes | No | n/a | No | none needed — `booking.confirmed` already tells both | — | — |
| B2 | Session reminder | `live_sessions.scheduled_start_at` (no job) | C + P | Yes | No | n/a | No | `live.session_reminder` (new) | `CustomerLiveSession` / `PanditLiveSession` | scheduled T-30 min |
| B3 | Session starting | `scheduled_start_at <= now()` (no job) | C + P | Yes | No | n/a | No | `live.session_starting` (new) | live screen | scheduled |
| B4 | Pandit joined the room | `live_sessions.pandit_token_issued_at` set by `live-session-token` | Customer | Yes | No | n/a | No | `live.pandit_joined` (new) | `CustomerLiveSession` | near-real-time |
| B5 | Session started (`status='live'`) | token issuance (same moment as B4 or earlier if customer joins first) | Pandit / Customer | Yes | No | n/a | No | avoid a separate event — B4 covers the customer's real need | — | — |
| B6 | Session ended | `live_sessions.status → ended` by `close-expired-live-sessions` | C + P | Yes | No | n/a | No | `live.session_ended` (new) | `BookingDetail` (billing summary) | immediate |
| B7 | Session cancelled | `status → cancelled` (booking cancelled path in the same worker) | C + P | Yes | No | n/a | No | `live.session_cancelled` (new) | `BookingDetail` | immediate |
| B8 | Live room cleanup failed | `cleanup_status='failed'` | Admin | Yes | No | n/a | No | ops alert (no mobile surface) | — | immediate |

**Notes.** B5 is not a distinct business moment in this codebase: `status='live'` means "a token was issued", not "the pandit is on stage". Notifying the customer at B5 would fire when *they* join their own room and read as a false "session started". B4 is the event the product actually needs. The customer/pandit live screens (`CustomerLiveSessionScreen`, `PanditLiveSessionScreen`) currently discover the session only by opening the booking.

## 4. Module C — Kundli order lifecycle

**Real transitions:** `create_kundli_order` (draft/payment_pending) → `paid` (`confirm_booking_payment`) → `document_uploaded` (`handle_kundli_document_uploaded` trigger on `kundli_documents`, also via `admin_upload_kundli_document`) → `completed` (`confirm_kundli_and_enable_payout`) or `cancelled` (`admin_cancel_kundli_order`). `in_progress`, `customer_confirmed`, `disputed` are never written.

| # | Business event | Trigger / authoritative source | Recipient | Exists? | Covered? | PG tested | Prod verified | Recommended type | Deep link | Timing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | Order created / awaiting payment | `create_kundli_order` | Customer | Yes | No | n/a | No | none | — | — |
| C2 | Payment confirmed | `kundli_orders.status → paid` | Customer | Yes | **Yes** — `kundli.order_status` | Yes | No | `kundli.order_status` | `KundliOrders` (order id not carried) | immediate |
| C3 | Work started | `in_progress` — **never written** | Customer | No | No | n/a | No | add an RPC first, then `kundli.order_status` | `KundliDetail` | immediate |
| C4 | Document uploaded / ready for review | `kundli_orders.status → document_uploaded` | Customer | Yes | **Yes** — `kundli.order_status` | Yes | No | `kundli.order_status` | `KundliOrders` | immediate |
| C5 | Ready for customer review | *same transition as C4* — no separate state | Customer | Yes | Yes (same row) | Yes | No | merge with C4 | — | — |
| C6 | Customer confirms the kundli | `customer_confirmed` — **never written** | Pandit | No | No | n/a | No | needs an RPC | — | — |
| C7 | Order completed | `confirm_kundli_and_enable_payout` → `completed` | Customer | Yes | **Yes** — `kundli.order_status` | Yes | No | `kundli.order_status` | `KundliOrders` | immediate |
| C8 | Order cancelled by admin | `admin_cancel_kundli_order` → `cancelled` | Customer | Yes | **Yes** — `kundli.order_status` | Yes | No | `kundli.order_status` | `KundliOrders` | immediate |
| C9 | Order disputed | `disputed` — **never written** | C + P | No | mapping exists, unreachable | n/a | No | `kundli.order_status` once a dispute RPC exists | — | — |
| C10 | Kundli order assigned to a pandit | `kundli_orders.pandit_id` on INSERT/`admin_reassign_kundli_pandit` | Pandit | Yes | **No** | n/a | No | `kundli.assigned` (new) | `PanditKundli` | immediate |
| C11 | Pandit uploads the prepared document | `kundli_documents` INSERT by pandit (`is_current`) | Admin | Yes | **No** | n/a | No | ops alert | — | immediate |
| C12 | Payout enabled after completion | `pandit_payouts` row created by `confirm_kundli_and_enable_payout` | Pandit | Yes | **No** | n/a | No | `pandit.payout_queued` (new) | `PanditEarnings` | immediate |

**Notes.** The kundli producer is a single generic type with seven body variants. That is workable, but the deep link is degraded: `related_booking_id` is `NULL` for kundli rows (the column FKs to `bookings`), so every kundli notification opens the order list rather than the order.

## 5. Module D — Daily Vedic Horoscope

**Real flow:** `daily_rashi_insights` (one row per date × rashi × language) written only by `admin_save_daily_rashi_insight` (migration 047, admin-guarded), with `status` `draft`/`scheduled`/`published` and `published_at`. Customers read today's row through `get_daily_rashi_insight`, which is **entitlement-gated** on an active `astrology_subscriptions` row whose plan has `daily_in_app_enabled = true`. So the "daily horoscope" and "astrology subscription" modules share one entitlement.

| # | Business event | Trigger / authoritative source | Recipient | Exists? | Covered? | PG tested | Prod verified | Recommended type | Deep link | Timing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | Admin publishes today's insight | `admin_save_daily_rashi_insight(p_status='published')` | Entitled customers | Yes | **No** | n/a | No | `astrology.daily_ready` (new) | `DailyHoroscope` | scheduled (06:00 IST) |
| D2 | Published insight is corrected | same RPC on an already-published row (`published_at` preserved) | Entitled customers | Yes | **No** | n/a | No | silent by default; optional `astrology.daily_updated` | `DailyHoroscope` | immediate, rate-limited |
| D3 | Horoscope becomes available to a customer | derived: `published` + entitlement active | Customer | Yes (pull) | No — **pull-based only** | n/a | No | covered by D1 | — | — |
| D4 | Special / festive horoscope announcement | no table, no RPC | All customers | No | No | n/a | No | `admin.announcement` (type exists, no producer) | none | immediate |
| D5 | A rashi is missing for today | ops | Admin | Yes | No | n/a | No | ops alert | — | daily |

**Notes.** Publishing is per (date, rashi, language) — a normal day is **12 publish calls, not 1**. A naive trigger on that RPC produces 12 notifications per subscriber. D1 must be a single aggregated daily event per entitled customer, keyed `astrology.daily_ready:<date>:<customer>`.

## 6. Module E — Astrology plans, purchases, entitlements

**Real flow:** `create_astrology_subscription_order` → `payment_orders` row (`astrology_subscription` purpose) → `confirm_booking_payment` (083) → `astrology_subscriptions` row `active` with frozen `starts_at`/`ends_at` (053) → daily cron `expired` (016) or admin cancel (027, refund-queued). There is **no customer-facing renewal flow** and **no code path that writes `payment_failed`**.

| # | Business event | Trigger / authoritative source | Recipient | Exists? | Covered? | PG tested | Prod verified | Recommended type | Deep link | Timing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E1 | Purchase initiated | `create_astrology_subscription_order` | Customer | Yes | No | n/a | No | none (checkout UI shows it) | — | — |
| E2 | Payment successful / entitlement activated | `astrology_subscriptions` INSERT `active` inside `confirm_booking_payment` | Customer | Yes | **No** | n/a | No | `astrology.subscription_activated` (new) | `AstrologySubscription` | immediate |
| E3 | Purchase verification successful | *same transaction as E2* — no separate event | Customer | Yes | No | n/a | No | merge into E2 | — | — |
| E4 | Entitlement expired | `cron_astrology_subscription_housekeeping` → `expired` | Customer | Yes | **No** | n/a | No | `astrology.subscription_expired` (new) | `AstrologySubscription` | immediate at cron |
| E5 | Expiring soon | derived from `ends_at` (no job) | Customer | Yes | No | n/a | No | `astrology.subscription_expiring` (new) | `AstrologySubscription` | scheduled T-3 d |
| E6 | Subscription cancelled by admin (with refund) | `admin_cancel_astrology_subscription` → `cancelled` | Customer | Yes | **No** | n/a | No | `astrology.subscription_cancelled` (new) | `AstrologySubscription` | immediate |
| E7 | Payment failed | no writer — order only expires/cancels | Customer | **No** | No | n/a | No | needs a write path first | — | — |
| E8 | Renewal | not implemented | Customer | No | No | n/a | No | proposed only | — | — |
| E9 | New paid content delivered to subscribers | `cron_astrology_delivery_dispatch` → `astrology_deliveries` (queued) | Subscriber | Yes | **No** — separate inbox, `AstrologyDeliveriesScreen`, not notifications | n/a | No | `astrology.content_delivered` (new) | `AstrologyDeliveries` | daily |
| E10 | Delivery permanently failed | no worker marks `failed` | Customer/admin | No | No | n/a | No | proposed only | — | — |

**Notes.** E9 is a design decision, not an accident: paid astrology content has its own delivery log and its own screen, and `channel` there is `in_app`/`whatsapp` — a different meaning of `in_app` from `notifications.channel`. Any notification for E9 would duplicate an inbox that already exists; the right move is a single "today's reading is ready" pointer, not a content copy.
## 7. Module F — Pandit onboarding and application approval

**Real flow:** `submit_pandit_application` (draft → submitted/under_review) → `approve_pandit_application` (065: creates/updates `pandit_profiles`, approves documents, creates temple associations as `pending`) or `reject_pandit_application` (with `rejection_reason`); bank account via `submit_pandit_bank_account` + `admin_verify_pandit_bank_account` (`pending`/`verified`/`rejected`); temple requests via `temple_addition_requests` → `admin_review_temple_request` (`pending`/`approved`/`rejected`); suspension/reactivation via `admin_suspend_pandit` / `admin_reactivate_pandit`.

| # | Business event | Trigger / authoritative source | Recipient | Exists? | Covered? | PG tested | Prod verified | Recommended type | Deep link | Timing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F1 | Application submitted | `pandit_applications.status → submitted` (`submit_pandit_application`) | Pandit (ack) + Admin | Yes | **No** | n/a | No | `pandit.application_submitted` (new) | `PanditApplicationStatus` | immediate |
| F2 | Application approved | `approve_pandit_application` → `approved`, `pandit_profiles` created | Pandit | Yes | **No** | n/a | No | `pandit.application_approved` (new) | `PanditDashboard` | immediate |
| F3 | Application rejected | `reject_pandit_application`, `rejection_reason` stored | Pandit | Yes | **No** | n/a | No | `pandit.application_rejected` (new) | `PanditApplicationStatus` | immediate |
| F4 | Documents rejected / more info needed | `pandit_documents.verification_status → rejected` | Pandit | Yes | **No** | n/a | No | `pandit.documents_action_required` (new) | `PanditApplicationStatus` | immediate |
| F5 | Bank account verified | `admin_verify_pandit_bank_account` → `verified` | Pandit | Yes | **No** | n/a | No | `pandit.bank_verified` (new) | `PanditPayoutSetup` | immediate |
| F6 | Bank account rejected | same RPC → `rejected` | Pandit | Yes | **No** | n/a | No | `pandit.bank_rejected` (new) | `PanditPayoutSetup` | immediate |
| F7 | Temple association approved | `pandit_temple_associations.status → approved` (065) | Pandit | Yes | **No** | n/a | No | `pandit.temple_approved` (new) | `PanditTemples` | immediate |
| F8 | Temple association rejected | same, → `rejected` | Pandit | Yes | **No** | n/a | No | `pandit.temple_rejected` (new) | `PanditTemples` | immediate |
| F9 | New temple request reviewed | `admin_review_temple_request` | Pandit | Yes | **No** | n/a | No | reuse F7/F8 | `PanditTemples` | immediate |
| F10 | Pandit suspended | `admin_suspend_pandit` → `verification_status='suspended'` | Pandit | Yes | **No** | n/a | No | `pandit.account_suspended` (new) | `PanditProfile` | immediate |
| F11 | Pandit reactivated | `admin_reactivate_pandit` | Pandit | Yes | **No** | n/a | No | `pandit.account_reactivated` (new) | `PanditProfile` | immediate |
| F12 | Profile video approved/rejected | `finalize-pandit-video`; no review status written | Pandit | Partial | No | n/a | No | only after a review field exists | — | — |

**Notes.** F1/F2/F3 are the highest-value missing producer in the product: a pandit currently learns the outcome of an application only by reopening `PanditApplicationStatusScreen` and polling. Admin-side rows (F1) have **no delivery surface today** (see §12 admin).

## 8. Module G — Pandit booking management and earnings

| # | Business event | Trigger / authoritative source | Recipient | Exists? | Covered? | PG tested | Prod verified | Recommended type | Deep link | Timing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| G1 | New booking assigned | `bookings.status → confirmed` | Pandit | Yes | **Yes** | Yes | No | `booking.pandit_assigned` | `BookingDetail` | immediate |
| G2 | Customer cancelled | `booking_cancellations` / status → cancelled | Pandit | Yes | **Yes** | Yes | No | `booking.cancelled` | `BookingDetail` | immediate |
| G3 | Rescheduled by customer | status → rescheduled | Pandit | Yes | **Yes** | Yes | No | `booking.rescheduled` | `BookingDetail` | immediate |
| G4 | Booking marked completed by the pandit | `mark_booking_completed` | Pandit (receipt/earnings) | Yes | No | n/a | No | `pandit.booking_settled` (new) | `PanditEarnings` | immediate |
| G5 | Manual payout recorded | `record_manual_pandit_payout` → `payouts.status='paid'` | Pandit | Yes | **No** | n/a | No | `pandit.payout_paid` (new) | `PanditEarnings` | immediate |
| G6 | Payout failed | `payouts.status='failed'` (no writer today) | Pandit | Partial | No | n/a | No | after a writer exists | — | — |
| G7 | Kundli order assigned | `kundli_orders.pandit_id` | Pandit | Yes | **No** | n/a | No | `kundli.assigned` (new) | `PanditKundli` | immediate |
| G8 | New customer review | `submit_booking_review` | Pandit | Yes | **No** | n/a | No | `pandit.review_received` (new) | `PanditProfile` | immediate |
| G9 | Availability block / slots — self-service | `pandit_availability_rules` writes | Pandit | Yes | No | n/a | No | not worth notifying | — | — |

## 9. Module H — Refunds, payments and reconciliation

**Real flow:** booking cancellation → `refunds` row `requested` → `trg_dispatch_requested_refund` → `claim_refund_for_execution` → `execute-razorpay-refund` → `reconcile_processed_refund` (`processed`) or `reconcile_failed_refund` (`failed`); overpayments → `queue_balance_overpayment_refund`; stuck refunds → `admin_unlock_stuck_refund`; webhook/reconciliation → `payment_reconciliation_queue`, `escalate_reconciliation_to_manual_review`.

| # | Business event | Trigger / authoritative source | Recipient | Exists? | Covered? | PG tested | Prod verified | Recommended type | Deep link | Timing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| H1 | Refund initiated by cancellation | `refunds` INSERT `requested` | Customer | Yes | **No** | n/a | No | `payment.refund_initiated` (new) | `BookingDetail` | immediate |
| H2 | Refund dispatched to gateway | `claim_refund_for_execution` / dispatch trigger | Customer | Yes | **No** | n/a | No | `payment.refund_dispatched` (**type exists, unused**) | `BookingDetail` | immediate |
| H3 | Refund processed | `refunds.status → processed` | Customer | Yes | **Yes** | Yes | No | `payment.refund_processed` | `BookingDetail` | immediate |
| H4 | Refund failed | `reconcile_failed_refund` → `failed` | Customer + Admin | Yes | **No** — the most important missing refund notification | n/a | No | `payment.refund_failed` (new) | `BookingDetail` | immediate |
| H5 | Refund stuck / manual review escalation | `escalate_reconciliation_to_manual_review`, `admin_unlock_stuck_refund` | Admin | Yes | **No** | n/a | No | ops alert | — | immediate |
| H6 | Overpayment refund queued | `queue_balance_overpayment_refund` | Customer | Yes | **No** | n/a | No | `payment.refund_initiated` | `BookingDetail` | immediate |
| H7 | Payment webhook permanently failed | `fail_payment_webhook_event` | Admin | Yes | **No** | n/a | No | ops alert | — | immediate |
| H8 | Gateway rate limit hit | `gateway_rate_limits` | Admin | Yes | **No** | n/a | No | ops alert | — | throttled |

## 10. Modules I and J — Prasad, catalog orders, admin announcements

| # | Business event | Source | Recipient | Exists? | Covered? | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| I1 | Prasad / samagri added to a booking | `booking_line_items` (`line_item_type` `prasad`, `samagri_item`, `samagri_package`) | Customer | Yes | No | part of the booking; `booking.confirmed` covers it |
| I2 | Prasad shipped / delivered | — | Customer | **No** | No | there is **no order, shipment or delivery model** — `prasad_items` is a catalog table only |
| I3 | Standalone shop order | — | Customer | **No** | No | not implemented despite `PrasadSelector` in the booking flow |
| J1 | Admin announcement published | — | Customers | **No** | No | `admin.announcement` exists in the client union and icon map, but there is no table, RPC, Edge Function or producer |
| J2 | Broadcast / campaign | — | Segments | **No** | No | not implemented |
| J3 | Admin operational alert | various RPCs | Admin | Partial | No | no mobile admin surface (`AdminNoticeScreen` signs admins out) |

## 11. Complete-matrix summary

| Module | Business events found | Notification-producing events today | Missing producers |
| --- | --- | --- | --- |
| A Puja booking/payment | 14 | 4 (A2, A3, A5/A6, A7) | 10 |
| B Online Puja / LiveKit | 8 | 0 | 7 (B5 intentionally merged) |
| C Kundli | 12 | 7 statuses via 1 producer (+C2, C4, C7, C8) | 4 real, 3 blocked on missing state |
| D Daily horoscope | 5 | 0 | 4 |
| E Astrology purchase/entitlement | 10 | 0 | 7, 3 not implemented |
| F Pandit onboarding | 12 | 0 | 11 |
| G Pandit booking/earnings | 9 | 3 (G1–G3) | 5 |
| H Refunds/reconciliation | 8 | 1 (H3) | 6 |
| I Prasad/orders | 3 | 0 | 1 real, 2 not implemented |
| J Announcements/admin ops | 3 | 0 | 2 real, 1 blocked on surface |
| **Total** | **84** | **15** (`booking.confirmed`, `booking.pandit_assigned`, `booking.cancelled` ×2 directions, `booking.rescheduled` ×2, `kundli.order_status` ×7, `payment.refund_processed`) | **~57 implementable today** |
## 12. Implemented versus missing notification matrix

### 12.1 Types declared in the client that nothing produces

| Type | Icon/label mounted | Producer | Verdict |
| --- | --- | --- | --- |
| `booking.confirmed` | yes | `trg_notify_booking_event` | **live** |
| `booking.pandit_assigned` | yes | `trg_notify_booking_event` | **live** |
| `booking.cancelled` | yes | `trg_notify_booking_event` | **live** |
| `booking.rescheduled` | yes | `trg_notify_booking_event` | **live** |
| `kundli.order_status` | yes | `trg_notify_kundli_status` | **live** |
| `payment.refund_processed` | yes | `trg_notify_refund_processed` | **live** |
| `booking.payment_succeeded` | yes | none | **dead type** — should carry balance payments (A8) |
| `booking.payment_failed` | yes | none | **dead type** — A4 |
| `booking.upcoming_reminder` | yes | none | **dead type** — A12, needs a scheduler |
| `booking.ritual_reminder` | yes | none | **dead type** — A13, needs a scheduler |
| `pandit.assignment_update` | yes | none | **dead type** — no admin reassignment exists |
| `payment.refund_dispatched` | yes | none | **dead type** — H2 |
| `admin.announcement` | yes (nav `null`) | none | **dead type** — no table, no RPC |

6 of 13 declared types are produced. 7 are mounts waiting for a producer.

### 12.2 Live producers, precisely

| Producer | Fires on | Rows per event | Dedupe key |
| --- | --- | --- | --- |
| booking trigger | `UPDATE OF status` when status changes | 1 customer + 1 pandit on confirmation; 1 counterparty on cancel/reschedule | `booking.confirmed:<id>`, `booking.pandit_assigned:<id>`, `booking.cancelled:{role}:<id>`, `booking.rescheduled:{role}:<id>:<count>` |
| refund trigger | `refunds` → `processed` | 1 customer | `payment.refund_processed:<refund id>` |
| kundli trigger | any status change | 1 customer | `kundli.order_status:<order id>:<status>` |

Deliberately silent today: `payment_pending → cancelled` (084 C2), any booking status not in {confirmed, cancelled, rescheduled}, refund `requested`/`failed`, kundli `draft`/`payment_pending`, and every actor's own action (self-notification suppression via `auth.uid()`).

### 12.3 Coverage by recipient class

| Recipient | Events that should reach them | Produced today | Coverage |
| --- | --- | --- | --- |
| Customer | ~34 | 5 (confirmed, cancelled, rescheduled, kundli, refund processed) | ~15% |
| Pandit | ~22 | 4 (assigned, cancelled, rescheduled, kundli? no — kundli goes to customer only) → 3 | ~14% |
| Admin | ~10 | 0 | 0% |

## 13. Customer notification requirements

**Must have (money or schedule is at stake):**

1. **Payment failed / checkout expired** — today a customer's order silently expires and the booking is cancelled with no message at all (C2 suppressed the only hook). This is the single most damaging gap.
2. **Refund failed** — the customer is told when a refund succeeds, never when it fails.
3. **Booking completed** — the ritual ends and nothing arrives; the app's own `booking.completed` state is invisible unless they open the booking.
4. **Upcoming puja reminder** (T-24 h and T-1 h) — `useUpcomingOnlinePuja` computes a `starting_soon` state in the UI only, and only while the app is open on the home screen.
5. **Pandit cancelled** — covered; must be preserved.

**Should have:** balance payment received (A8), refund initiated/dispatched (H1/H2), subscription activated/expiring/expired/cancelled (E2/E4/E5/E6), kundli ready-for-review wording fix (C4/C5 already reads "ready for review"), kundli deep link to the actual order, daily horoscope ready (D1) for entitled subscribers.

**Nice to have:** review request (A10), overpayment refund (H6), special announcements (J1) once a table exists.

**Copy guidance.** English is stored; Hindi is resolved client-side from `notificationCopy.ts`. Every new type must add (a) the `NotificationType` union member, (b) the icon, (c) the bilingual label, (d) the `notificationCopy` entry, (e) a nav target — in that order, before any producer emits it. Titles ≤ 40 chars, bodies ≤ 120, no PII beyond first name, amounts formatted as `₹`.

## 14. Pandit notification requirements

**Must have:**

1. **Application approved / rejected with reason** (F2/F3) — a pandit's entire onboarding outcome is currently silent.
2. **Bank account verified / rejected** (F5/F6) — blocking for payouts.
3. **Payout recorded/paid** (G5) — money arriving with no notification is the top trust risk on the supply side.
4. **Kundli order assigned** (C10) — currently the pandit discovers work only in `PanditKundliScreen`.
5. **New booking assigned** — covered (G1); **cancellation/reschedule** — covered (G2/G3).

**Should have:** temple association decisions (F7/F8), suspension/reactivation (F10/F11), document action required (F4), new review (G8), booking settled (G4), session reminder/starting (B2/B3), session ended (B6).

**Actor-exclusion rule.** The existing producers suppress the acting user via `auth.uid()`. Any new producer must keep that rule or pandits will be notified about their own actions.

## 15. Admin notification requirements

**Structural blocker first:** admins cannot access the mobile app (`AdminNoticeScreen` signs them out and links to `https://admin.kashiveda.org`). The `notifications_select_admin` policy exists, and `create_in_app_notification` can already write to an admin `recipient_id`, but there is **no surface that would ever display it**. Options, in order of cost:

1. Do nothing in-app; send admin alerts to the web portal / email / Slack instead. (Cheapest, honest.)
2. Add a read-only admin inbox route behind the existing role guard.
3. Reverse the `AdminNoticeScreen` decision — a product decision, not an engineering one.

**Events that need an admin audience regardless of surface:** new pandit application (F1), kundli document ready for review (C11), refund failed or stuck (H4/H5), reconciliation escalated to manual review (H5), webhook permanently failed (H7), gateway rate limited (H8), live-room cleanup failed (B8), missing daily insights (D5), withdrawal/payout anomalies.

## 16. Online Puja scheduling requirements

There is **no scheduling infrastructure for sessions or reminders** today; the only time-based jobs are the astrology housekeeping, refund dispatch, reconciliation and LiveKit shutdown workers.

**What exists and can be reused:** `pg_cron` (already scheduling 6+ jobs), `pgmq` (4 queues declared, no consumers), `live_sessions.scheduled_start_at` / `scheduled_end_at`, `bookings.scheduled_start_at`, and the 084 writer + `event_key` dedupe.

**Required design for reminders:**

| Need | Approach | Why |
| --- | --- | --- |
| T-24 h and T-1 h puja reminders | one `*/5 * * * *` pg_cron function scanning `bookings` for windows not yet notified, inserting with `event_key = booking.upcoming_reminder:<id>:<24h\|1h>` | idempotent by construction; no queue consumer needed |
| T-30 min session start | same pattern against `live_sessions.scheduled_start_at` (status `scheduled`/`created`) | handles reschedules correctly because the key includes the slot |
| Pandit joined | trigger/AFTER UPDATE on `live_sessions.pandit_token_issued_at` | the only reliable "pandit is in the room" signal |
| Session ended | after `close-expired-live-sessions` writes terminal status | already a single write point; add the notification beside it (guarded, same pattern as 084) |
| Session cancelled | same worker, `terminalStatus='cancelled'` | one code path, two messages |
| Expired booking cleanup | must NOT notify (084 C2) — keep as is | avoids noise for abandoned checkouts |

**Timing constraints to respect:** do not emit reminders for bookings already `completed`/`cancelled`/`rescheduled`; recompute on reschedule (include the new `reschedule_count` or the new `scheduled_start_at` in the key); cap to one reminder per booking per window; skip if a `live_sessions` row is already `ended`.

**Delivery semantics:** all of this is `in_app` only. There is no push consumer (`push_notifications` queue has no worker), so reminders are visible only when the app is opened — a real limitation for "session starting in 30 minutes".
## 17. Horoscope publishing and purchase requirements

### 17.1 Publishing (admin side)

- Publishing is `admin_save_daily_rashi_insight(p_status='published')`, **one row per date × rashi × language**. A full day is 12 calls; a bilingual day is 24. A row-level trigger here would emit 12–24 notifications per subscriber per day.
- Required: a **single aggregated daily job**, not a trigger. After the last necessary rashi is published (or on a fixed 06:00 IST cron), fan out one notification per entitled customer with `event_key = astrology.daily_ready:<date>:<customer_id>`. This is naturally idempotent even if the cron runs twice.
- "Updated" publishing must not re-notify: the same daily key blocks it, which is the desired behaviour. A deliberate "corrected" notice, if wanted, needs a separate `:v<n>` key and a rate limit.
- "Special horoscope announcement" (D4) has no model today — it needs either an `announcements` table or a distinct `astrology_content` row with a broadcast flag.

### 17.2 Purchase and entitlement (customer side)

- Activation is atomic inside `confirm_booking_payment` (083): `astrology_subscriptions` inserted `active`. A statement-level trigger on that table (INSERT → `active`) is the cleanest producer, and it also covers future grant paths.
- `payment_failed` is never written, so "payment failed" cannot be produced from the subscription table — it must come from `payment_orders.status IN ('failed','expired')` where `purpose='astrology_subscription'`.
- Expiry is a bulk `UPDATE` in `cron_astrology_subscription_housekeeping` — a per-row trigger would notify correctly, but the job updates every expired row in one statement, so the trigger must be `FOR EACH ROW` and must tolerate mass updates (84-style exception guard required).
- Expiring-soon (E5) has no data source yet other than `ends_at`; add a daily scan with `event_key = astrology.subscription_expiring:<subscription_id>:<ends_at::date>`.
- Renewal (E8) does not exist. Any renewal notification must wait for a renewal flow.
- Paid content delivery (E9) already has its own inbox (`astrology_deliveries` + `AstrologyDeliveriesScreen`) and is not a notification gap in the strict sense; if a nudge is wanted, it should be a pointer ("Today's reading is ready"), not a duplicate of the content.

## 18. Recommended implementation phases

**Phase 0 — client readiness (must precede any new type).** Extend `NotificationType`, `NOTIFICATION_TYPE_ICON`, `TYPE_LABEL`, `notificationCopy`, `getNavTarget`; make the renderer degrade gracefully for unknown types (`?? default icon/label`) so a server-side type can never crash the list; decide the kundli deep-link parameter. No server change.

**Phase 1 — money and trust (highest value, smallest surface).** Payment failed/expired (A4), refund failed (H4), refund initiated (H1), booking completed (A9), balance payment received (A8). All are statement triggers on tables that already exist, all can reuse the 084 writer and guard pattern verbatim.

**Phase 2 — pandit lifecycle.** Application approved/rejected (F2/F3), bank verified/rejected (F5/F6), payout paid (G5), kundli assigned (C10), new review (G8). One new trigger per table (`pandit_applications`, `pandit_bank_accounts`, `pandit_payouts`, `kundli_orders` INSERT, `reviews` INSERT).

**Phase 3 — scheduling.** A single pg_cron worker for booking reminders (T-24 h, T-1 h), session reminder (T-30 min), subscription expiring (T-3 d). No queue consumer required.

**Phase 4 — live sessions.** Pandit joined (B4), session ended (B6), session cancelled (B7) written next to the existing terminal-state write in `close-expired-live-sessions` and on the token-issuance upsert in `live-session-token`.

**Phase 5 — astrology lifecycle.** Subscription activated (E2), expired (E4), cancelled (E6), daily insight ready (D1 aggregated), content delivered nudge (E9).

**Phase 6 — admin and platform.** Admin delivery surface decision (§15), then F1/C11/H5/H7/H8/B8 alerts; announcements table + broadcast (J1/J2) last.

**Ordering constraints.** Phase 0 before every other phase. Phase 1 before Phase 4 (session-ended messages depend on booking-completion semantics). Phase 5 after Phase 3 (needs the scheduler). Admin work is blocked on a product decision, not on engineering.

## 19. Existing infrastructure that can be reused (do not duplicate)

| Asset | Reuse |
| --- | --- |
| `public.notifications` + `event_key` unique index | the only writer target; no new table needed for any event in this audit |
| `public.create_in_app_notification` | all producers call it; it already enforces `channel='in_app'`, a required event key and idempotency |
| Trigger + `EXCEPTION WHEN OTHERS → RAISE WARNING` pattern (084) | copy verbatim for every new producer: business transaction must never be reversed by a notification defect |
| `SECURITY DEFINER` + `search_path=''` + `REVOKE ALL` from `PUBLIC/anon/authenticated` | copy verbatim |
| `auth.uid()` actor exclusion | keeps self-notifications out of the feed |
| RLS (3 policies) + realtime publication + `useNotifications` | already supports unread badge, pagination, mark-as-read and Realtime — no change needed |
| `notificationCopy.ts` + `useLanguage` | bilingual rendering already solved |
| `pg_cron` | 6 jobs already registered; add reminder jobs alongside them |
| `pgmq` queues | usable for retryable fan-out, but **there is no consumer** — do not route notifications through a queue until a worker exists |
| `supabase/tests/notification_producers_test.sql` harness | the `BEGIN … ROLLBACK` + `set_config('request.jwt.claims')` pattern is directly reusable for new producers |
| Existing SQL tests / Jest producer assertions | same shape for each new trigger |

## 20. Risks and dependencies

1. **Unknown type crashes the notification list.** `TYPE_LABEL[type].hi` on a type absent from the union throws. A producer shipped before the client map is a user-visible crash on the Notifications screen. Phase 0 is mandatory.
2. **`event_key` is globally unique.** Two producers that compute the same key (for example, customer and pandit cancellation) would silently drop one row. Keys must encode the recipient role, as 084 already does.
3. **`related_booking_id` is the only link column.** Kundli, astrology, payout and application notifications cannot deep-link precisely; kundli rows always land on the order list. Fixing it needs either a schema column or a param convention — a product/design decision, not a free change.
4. **No push/WhatsApp delivery exists.** `push_notifications` and `whatsapp_messages` queues are declared but have no Edge Function consumer, and FCM/APNs is explicitly out of scope. Every notification in this audit is therefore `in_app` and only visible when the app is opened — which materially weakens time-sensitive reminders (B2/B3, A12).
5. **Admin has no mobile surface.** Any admin-facing producer would write rows nobody can see. Decide the channel before writing the producers.
6. **Bulk-update triggers.** `cron_astrology_subscription_housekeeping` and the refund dispatch workers update many rows in one statement. A per-row producer there must stay inside the 84-style guard, or a single failure could stall the cron transaction.
7. **C2 interacts with notification design.** `payment_pending → cancelled` is deliberately silent, so "payment failed" must be produced from `payment_orders`, never from the booking cancellation.
8. **Publish fan-out.** 12–24 `admin_save_daily_rashi_insight` calls per day; a row-level trigger would produce a notification storm. Aggregate.
9. **Legacy rows lack event keys.** `notifications.event_key` is nullable for rows written before 084; any backfill-style key computation must ignore them. (No backfill is recommended.)
10. **Notification volume vs. trust.** Booking reminders plus session events could reach 4–6 notifications per booking. Without user-level preferences (there is none in the schema), the feed risks becoming noise. A `notification_preferences` model is a prerequisite before Phase 3/4, not an afterthought.
11. **Dead states invite dead notifications.** `booking.upcoming/in_progress/disputed/resolved`, `kundli.in_progress/customer_confirmed/disputed`, `astrology.payment_failed` cannot produce events until a writer exists. Implement the state transition first, then the notification.
12. **Production verification is zero for every event.** Migration 084 is validated against a disposable PostgreSQL clone and awaits manual execution; no producer has ever run in production. Nothing in this audit should be described as production-verified.

---

## Audit conclusion

The notification *transport* is complete and well hardened: one writer, one table, required idempotency keys, recipient-scoped RLS, Realtime, bilingual client rendering and a real-PostgreSQL test harness. The notification *coverage* is not: **15 of roughly 72 implementable business events produce a notification**, concentrated almost entirely in the happy path of a paid booking plus kundli status changes.

The highest-value gaps, in order: payment/refund failure messages, pandit application and payout outcomes, booking completion, time-based reminders, and live-session events. Six declared client notification types are already wired for events that no producer emits, which makes the cheapest first step a matter of connecting existing producers to the existing UI rather than building new UI.

Before adding a single new type, Phase 0 (client map + graceful fallback) must ship, because an unknown type currently crashes the notification list.

