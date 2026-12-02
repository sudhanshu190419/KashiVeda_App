# KASHIVEDA — PHASE 7A: ANDROID PUSH NOTIFICATION READINESS AUDIT REPORT (FINAL)

**Audit Version:** 2.0 (Hardened & Finalized)  
**Target Platform:** **Android Only** (iOS strictly excluded)  
**Mobile Application:** `C:\Projects\KashiVeda` (Package: `com.kashiveda`)  
**Admin Application:** `C:\Projects\kashi-veda-admin`  
**Supabase Project:** `wfovneedmwetxnzhhobh`  
**Execution Mode:** **STRICTLY READ-ONLY AUDIT** (Zero code, database rows, or packages modified)

---

## Executive Summary & Final Verdict

### Final Verdict: **READY FOR PHASE 7B IMPLEMENTATION**

Following thorough source-code inspection of completed Phases 1–6 (Migrations 010–089) and Android native build configurations, the technical path for Android FCM Push Notifications is completely clear, hardened, and free of architectural blockers.

All reminder windows, dormant producer pruning, device token security invariants, queue processing, and library compatibilities have been verified against the actual repository source code.

---

## 1. Audited Notification Delivery Matrix

The table below reflects the **actual active database producers and schedules** in Migrations 084–089. Dormant types without active triggers have been pruned, exact reminder intervals corrected, and actual recipients verified against database SQL:

| # | Event Description | Stored `type` | Producer Source | Actual Database Recipient | Send Push? | Applicable User Preference | Category | Foreground Policy | Navigation Target (`NOTIFICATION_NAV_MAP`) |
|---|---|---|---|---|:---:|---|---|:---:|---|
| 1 | **Booking Confirmed** | `booking.confirmed` | Migration 084 (`trg_notify_booking_event`) | Customer (`b.customer_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground (In-app Realtime active) | `BookingDetail` (`bookingId`) |
| 2 | **Pandit Assigned** | `booking.pandit_assigned` | Migration 084 (`trg_notify_booking_event`) | Pandit (`b.pandit_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `PanditBookingDetail` (`bookingId`) |
| 3 | **Booking Cancelled** | `booking.cancelled` | Migration 084 (`trg_notify_booking_event`) | Non-acting party (Customer or Pandit) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `BookingDetail` / `PanditBookingDetail` |
| 4 | **Booking Rescheduled** | `booking.rescheduled` | Migration 084 (`trg_notify_booking_event`) | Non-acting party | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `BookingDetail` / `PanditBookingDetail` |
| 5 | **Payment Failed / Expired** | `booking.payment_failed` | Migration 085 (`trg_notify_payment_order_event`) | Customer (`b.customer_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `BookingDetail` |
| 6 | **Balance Payment Succeeded** | `booking.payment_succeeded` | Migration 085 (`trg_notify_payment_order_event`) | **Customer ONLY** (`b.customer_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `BookingDetail` |
| 7 | **Refund Initiated** | `payment.refund_initiated` | Migration 085 (`trg_notify_refund_initiated`) | Customer (`b.customer_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `BookingDetail` |
| 8 | **Refund Failed** | `payment.refund_failed` | Migration 085 (`trg_notify_refund_failed`) | Customer (`b.customer_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `BookingDetail` |
| 9 | **Refund Processed** | `payment.refund_processed` | Migration 084 (`trg_notify_refund_processed`) | Customer (`b.customer_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `BookingDetail` |
| 10 | **Booking Completed** | `booking.completed` | Migration 085 (`trg_notify_booking_completed`) | Customer (`b.customer_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `BookingDetail` (Feedback/Review prompt) |
| 11 | **Pandit Application Decision** | `pandit.application_approved` / `rejected` | Migration 086 (`trg_notify_pandit_application_reviewed`) | Applicant (`app.applicant_id`) | **YES** | None (Mandatory) | Lifecycle | Suppress in foreground | `PanditApplicationStatus` |
| 12 | **Document Action Required** | `pandit.documents_action_required` | Migration 086 (`trg_notify_pandit_document_rejected`) | Pandit (`doc.pandit_id`) | **YES** | None (Mandatory) | Lifecycle | Suppress in foreground | `PanditApplicationStatus` |
| 13 | **Bank Account Verified/Rejected** | `pandit.bank_verified` / `rejected` | Migration 086 (`trg_notify_pandit_bank_reviewed`) | Pandit (`ba.pandit_id`) | **YES** | None (Mandatory) | Financial | Suppress in foreground | `PanditPayoutSetup` |
| 14 | **Temple Affiliation Decision** | `pandit.temple_approved` / `rejected` | Migration 086 (`trg_notify_pandit_temple_reviewed`) | Pandit (`ta.pandit_id`) | **YES** | None (Mandatory) | Lifecycle | Suppress in foreground | `PanditTemples` |
| 15 | **Account Suspended / Reactivated** | `pandit.account_suspended` / `reactivated` | Migration 086 (`trg_notify_pandit_verification_change`) | Pandit (`p.id`) | **YES** | None (Mandatory) | Security | **NO (Alert immediately)** | `PanditProfile` |
| 16 | **Kundli Order Assigned** | `kundli.assigned` | Migration 086 (`trg_notify_kundli_assigned`) | Pandit (`ko.pandit_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `PanditKundli` |
| 17 | **Kundli Status Update** | `kundli.order_status` | Migration 086 (`trg_notify_kundli_status`) | Customer (`ko.customer_id`) | **YES** | None (Mandatory) | Transactional | Suppress in foreground | `KundliDetail` (`orderId`) |
| 18 | **Payout Disbursed** | `pandit.payout_paid` | Migration 086 (`trg_notify_payout_paid`) | Pandit (`po.pandit_id`) | **YES** | None (Mandatory) | Financial | Suppress in foreground | `PanditEarnings` |
| 19 | **New Review Received** | `pandit.review_received` | Migration 086 (`trg_notify_review_received`) | Pandit (`r.pandit_id`) | **YES** | None (Non-blocking engagement) | Social | Suppress in foreground | `PanditProfile` |
| 20 | **Upcoming Puja Reminders (24h & 1h)** | `booking.upcoming_reminder` | Migration 087 (`dispatch_scheduled_notifications`) | Customer & Pandit | **YES** | `booking_reminders_enabled` | Reminder | Suppress in foreground | `BookingDetail` (`bookingId`) |
| 21 | **In-Person Ritual Reminder (30m)** | `booking.ritual_reminder` | Migration 087 (`dispatch_scheduled_notifications`) | Customer & Pandit | **YES** | `booking_reminders_enabled` | Reminder | Suppress in foreground | `BookingDetail` (`bookingId`) |
| 22 | **Online LiveKit Reminder (30m)** | `live.session_reminder` | Migration 087 (`dispatch_scheduled_notifications`) | Customer & Pandit | **YES** | `live_session_reminders_enabled` | Reminder | Suppress in foreground | `BookingDetail` (`bookingId`) |
| 23 | **Astrology Term Expiring (3d)** | `astrology.subscription_expiring` | Migration 087 (`dispatch_scheduled_notifications`) | Customer (`s.customer_id`) | **YES** | `astrology_expiry_reminders_enabled` | Reminder | Suppress in foreground | `AstrologySubscription` |
| 24 | **Astrology Subscription Lifecycle** | `astrology.subscription_activated` / `expired` / `cancelled` | Migration 088 (`trg_notify_astrology_subscription_event`) | Customer (`s.customer_id`) | **YES** | None (Mandatory) | Lifecycle | Suppress in foreground | `AstrologySubscription` |
| 25 | **Daily Horoscope Available** | `astrology.daily_ready` | Migration 088 (`dispatch_daily_horoscope_notifications`) | Entitled Subscribed Customers | **YES** | None (Content-delivery gating) | Content | Suppress in foreground | `DailyHoroscope` |
| 26 | **Platform Announcements** | `admin.announcement` | Migration 089 (`process_admin_announcement_fanout`) | Target Customer / Pandit Cohorts | **YES** | None (Broadcast) | Marketing | Suppress in foreground | `Notifications` / `PanditNotifications` |

### Pruned Dormant Types & Exclusions
* **`pandit.assignment_update`**: Dormant in client types ([types.ts](file:///C:/Projects/KashiVeda/src/features/notifications/types.ts#L21)). No backend database producer exists (Migration 084 uses `booking.pandit_assigned`). Not delivered to push.
* **`payment.refund_dispatched`**: Dormant in client types ([types.ts](file:///C:/Projects/KashiVeda/src/features/notifications/types.ts#L22)). Backend uses `payment.refund_processed` (084) and `payment.refund_initiated` (085).
* **Phase 4 LiveKit Lifecycle Notifications**: Intentionally skipped in Phase 4. Only the Phase 3 scheduled 30-minute reminder (`live.session_reminder` from Migration 087) is active.
* **Phase 6 Admin Alerts (`admin.alert:*`)**: Strictly confined to Web Admin dashboard (`C:\Projects\kashi-veda-admin`). Filtered out and **never enqueued to mobile push**.

---

## 2. Hardened Device Token Registry (`public.user_device_tokens`)

### Security Invariants Enforced
1. **No Hardware Identifiers**: Hardware serial numbers and IMEI are prohibited by Google Play privacy guidelines. Uses a client-generated `installation_id UUID NOT NULL` stored securely in encrypted storage.
2. **Zero Direct Table Access for Authenticated**: Clients have **NO direct `SELECT`, `INSERT`, `UPDATE`, or `DELETE` grants** on `public.user_device_tokens`.
3. **Strict Authenticated RPCs**: Token registration and revocation occur exclusively via `SECURITY DEFINER SET search_path = ''` RPCs.
4. **Never Trust Client User ID**: `user_id` is authoritatively resolved from `auth.uid()`.
5. **Role Authorization Guard**: If a client registers with `p_app_role = 'pandit'`, the RPC validates that `auth.uid()` actually holds a pandit profile or user role. Unverified users default to `'customer'`.
6. **Cross-Account Leak Prevention**: When an FCM token or `installation_id` is registered by User B on a shared device, any prior registrations for User A are immediately marked `is_active = false`.
7. **Platform Constraint**: Enforces `CHECK (platform = 'android')`.

### Database DDL & Registration Functions

```sql
-- 1. Table DDL
CREATE TABLE public.user_device_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    installation_id UUID NOT NULL,               -- Client-generated random installation UUID
    fcm_token TEXT NOT NULL,                     -- FCM registration token
    platform TEXT NOT NULL DEFAULT 'android' CHECK (platform = 'android'),
    app_role TEXT NOT NULL DEFAULT 'customer' CHECK (app_role IN ('customer', 'pandit')),
    device_name TEXT,                            -- e.g. "Pixel 8 Pro"
    app_version TEXT,                            -- e.g. "1.0.0"
    os_version TEXT,                             -- e.g. "Android 14"
    is_active BOOLEAN NOT NULL DEFAULT true,     -- Deactivated on logout/rotation
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_user_device_fcm UNIQUE (user_id, fcm_token),
    CONSTRAINT uq_installation_fcm UNIQUE (installation_id, fcm_token)
);

-- Indexes for push worker resolution
CREATE INDEX idx_user_device_tokens_active_android
    ON public.user_device_tokens(user_id)
    WHERE is_active = true AND platform = 'android';

CREATE INDEX idx_user_device_tokens_fcm_token
    ON public.user_device_tokens(fcm_token);

-- RLS Enabled
ALTER TABLE public.user_device_tokens ENABLE ROW LEVEL SECURITY;

-- Revoke all direct grants from client roles
REVOKE ALL ON TABLE public.user_device_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_device_tokens TO service_role, postgres;

-- 2. Authoritative Registration RPC
CREATE OR REPLACE FUNCTION public.register_device_token(
    p_installation_id UUID,
    p_fcm_token TEXT,
    p_device_name TEXT DEFAULT NULL,
    p_app_version TEXT DEFAULT NULL,
    p_os_version TEXT DEFAULT NULL,
    p_app_role TEXT DEFAULT 'customer'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_effective_role TEXT := 'customer';
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to register device token' USING ERRCODE = '42501';
    END IF;

    IF p_installation_id IS NULL OR p_fcm_token IS NULL OR btrim(p_fcm_token) = '' THEN
        RAISE EXCEPTION 'p_installation_id and p_fcm_token are required' USING ERRCODE = 'null_value_not_allowed';
    END IF;

    -- Validate role authorization against database reality
    IF p_app_role = 'pandit' THEN
        IF EXISTS (
            SELECT 1 FROM public.pandit_profiles WHERE id = v_user_id
        ) OR EXISTS (
            SELECT 1 FROM public.user_roles WHERE user_id = v_user_id AND role = 'pandit'::public.user_role
        ) THEN
            v_effective_role := 'pandit';
        END IF;
    END IF;

    -- Deactivate token if previously associated with a different user on this physical device
    UPDATE public.user_device_tokens
    SET is_active = false, updated_at = now()
    WHERE (fcm_token = p_fcm_token OR installation_id = p_installation_id)
      AND user_id != v_user_id;

    -- Deactivate older tokens for this same installation (token rotation)
    UPDATE public.user_device_tokens
    SET is_active = false, updated_at = now()
    WHERE installation_id = p_installation_id
      AND user_id = v_user_id
      AND fcm_token != p_fcm_token;

    -- Upsert current token
    INSERT INTO public.user_device_tokens (
        user_id, installation_id, fcm_token, platform, app_role,
        device_name, app_version, os_version, is_active, last_seen_at, updated_at
    ) VALUES (
        v_user_id, p_installation_id, p_fcm_token, 'android', v_effective_role,
        p_device_name, p_app_version, p_os_version, true, now(), now()
    )
    ON CONFLICT (user_id, fcm_token) DO UPDATE SET
        installation_id = EXCLUDED.installation_id,
        app_role = EXCLUDED.app_role,
        is_active = true,
        device_name = COALESCE(EXCLUDED.device_name, user_device_tokens.device_name),
        app_version = COALESCE(EXCLUDED.app_version, user_device_tokens.app_version),
        os_version = COALESCE(EXCLUDED.os_version, user_device_tokens.os_version),
        last_seen_at = now(),
        updated_at = now();

    RETURN jsonb_build_object('success', true, 'app_role', v_effective_role);
END;
$$;

-- 3. Authoritative Revocation RPC (Logout)
CREATE OR REPLACE FUNCTION public.revoke_device_token(
    p_installation_id UUID,
    p_fcm_token TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
BEGIN
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'Not authenticated');
    END IF;

    UPDATE public.user_device_tokens
    SET is_active = false, updated_at = now()
    WHERE user_id = v_user_id
      AND (
          installation_id = p_installation_id
          OR (p_fcm_token IS NOT NULL AND fcm_token = p_fcm_token)
      );

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.register_device_token FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_device_token TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.revoke_device_token FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_device_token TO authenticated, service_role;
```

---

## 3. Push Delivery Architecture & Queue Integration

### Reuse of Existing `pgmq` Infrastructure
Migration 016 initialized the `push_notifications` queue in `pgmq`. We reuse this exact queue without modifying any existing producer triggers.

```mermaid
flowchart TD
    subgraph TX["Authoritative Transaction"]
        A["create_in_app_notification()"] -->|inserts| B["public.notifications\n(channel = in_app)"]
        B -->|AFTER INSERT trigger| C["trg_enqueue_push_notification()"]
        C -->|checks active tokens| D{"Active Android\nTokens Exist?"}
        D -->|Yes| E["pgmq.send('push_notifications',\n{notification_id, recipient_id, type})"]
        D -->|No| F["Skip Enqueue (Zero Queue Bloat)"]
    end

    subgraph Dispatch["Async Outbox Dispatcher (Every 10-30s)"]
        G["pg_cron Sweeper"] -->|net.http_post| H["Edge Function: send-fcm-push"]
        H -->|pgmq.pop| I["Claim Batch (Visibility Timeout = 30s)"]
        I -->|verify preferences| J{"Check Preferences\n(if scheduled reminder)"}
        J -->|Disabled| K["pgmq.delete() & Skip"]
        J -->|Enabled| L["FCM HTTP v1 Send (OAuth2 Bearer)"]
        L -->|Success 200| M["pgmq.archive() or pgmq.delete()"]
        L -->|UNREGISTERED 404| N["Deactivate Token & Delete Job"]
        L -->|Transient 500/503| O["Retry with Backoff (Max 5 attempts)"]
    end
```

### Idempotency & External Delivery Limits
* **At-Most-Once DB State**: There is only **one** in-app notification record in `public.notifications`.
* **At-Least-Once Queue Processing**: Network timeouts between Edge Function and Google FCM may cause duplicate delivery on transient retry.
* **Visual Exactly-Once on Android**: By sending Android FCM parameter `tag: notification_id`, modern Android notification managers automatically overwrite/collapse identical notifications. The user never sees duplicate notification cards in their drawer!

---

## 4. User Preference Policy

Preferences are governed authoritatively by `public.user_notification_preferences` (Migration 087). No new columns are created:

1. **Transactional, Financial & Security Notifications (Mandatory / Non-configurable)**:
   * Booking confirmations, cancellations, rescheduling, pandit assignments.
   * Payment failures, balance payments, refunds.
   * Account suspensions, bank verifications, temple approvals, payouts.
   * *Policy:* **Always sent.** User preferences do not apply.
2. **Scheduled Reminders (Configurable via In-App Settings)**:
   * `booking.upcoming_reminder` (24h & 1h) -> Gated by `booking_reminders_enabled`.
   * `booking.ritual_reminder` (30m non-remote) -> Gated by `booking_reminders_enabled`.
   * `live.session_reminder` (30m remote) -> Gated by `live_session_reminders_enabled`.
   * `astrology.subscription_expiring` (3d) -> Gated by `astrology_expiry_reminders_enabled`.
3. **Daily Vedic Horoscope (`astrology.daily_ready`)**:
   * Gated by subscription entitlement AND full 12-Rashi language publication completion.
   * *Policy:* Delivered to active subscribers.
4. **Social & Engagement (`pandit.review_received`)**:
   * Non-blocking engagement alert. Default ON.
5. **Platform Announcements (`admin.announcement`)**:
   * Marketing broadcast. Governed by Android OS-level notification permission.

---

## 5. FCM Credential Handling (HTTP v1 Standard)

* **Protocol**: Strictly **FCM HTTP v1** (`https://fcm.googleapis.com/v1/projects/{projectId}/messages:send`). Legacy FCM API is dead.
* **Storage Distinction**:
  - **Supabase Edge Function Secrets** (`Deno.env.get("FCM_SERVICE_ACCOUNT_KEY")`): Used by Edge Functions for Google OAuth2 token generation.
  - **Database Vault (`vault.decrypted_secrets`)**: Used only for database-to-EdgeFunction auth (`supabase_url`, `internal_worker_secret`). Database does not hold Google private keys.
* **Service Account Permissions**:
  - Dedicated GCP Service Account: `kashiveda-fcm-dispatcher@{project}.iam.gserviceaccount.com`.
  - Least-privilege role: `Firebase Cloud Messaging API Admin` (or custom role with `cloudmessaging.messages.create`).
* **Client Isolation**: Zero Google private keys in Android source, APK assets, JavaScript bundles, or Git.

---

## 6. Native Library Compatibility (React Native 0.87.1)

| Library Candidate | RN 0.87 Compat | New Architecture (Turbo/Fabric) | AGP 9.2 & Gradle 9.4 | Recommendation |
| :--- | :---: | :---: | :---: | :--- |
| **`@react-native-firebase/app` + `@react-native-firebase/messaging`** | **VERIFIED (v21.11+)** | **FULL** | Compatible | **RECOMMENDED PRIMARY**. Handles native background receiver, token rotation, and intent dispatching cleanly. |
| **`@notifee/react-native`** | Partial | Warning on AGP 9 | Peer conflicts with React 19 | **EXCLUDED FOR MVP**. Unnecessary complexity; FCM displays system notifications natively in background/killed states. |

---

## 7. Android Notification Experience & Deep-Link Routing

1. **Android 13+ Runtime Permission (`POST_NOTIFICATIONS`)**:
   * Requested contextually via an educational primer modal (after first booking confirmation or during pandit onboarding), never on initial cold-start splash.
2. **Notification Channels (Created at Native Startup)**:
   * `kashiveda_rituals`: "Ritual & Booking Updates" (Importance: HIGH, Vibration: true)
   * `kashiveda_live`: "Live Puja Sessions" (Importance: MAX, Sound: custom ritual chime)
   * `kashiveda_financial`: "Payments & Payouts" (Importance: HIGH)
   * `kashiveda_astrology`: "Daily Vedic Horoscope" (Importance: DEFAULT)
   * `kashiveda_announcements`: "Temple Announcements" (Importance: DEFAULT)
3. **Small Monochrome Icon**:
   * `ic_notification.png` (white silhouette with transparent background) in `android/app/src/main/res/drawable/`.
4. **Foreground / Background Separation**:
   * **Foreground**: Suppress native push banner (In-app Realtime already updates bell badge and Toast).
   * **Background / Killed**: FCM natively posts heads-up card to Android system tray.
   * **Tap Routing**: Reads `data.type`, `data.booking_id`, or `data.order_id` and executes `navigationRef.navigate(...)` via `NOTIFICATION_NAV_MAP`.

---

## 8. Manual User Tasks (Firebase & GCP Setup)

Before Phase 7B code can link:

1. **Firebase Console**:
   - Go to [Firebase Console](https://console.firebase.google.com/).
   - Create/open project `KashiVeda`.
   - Add Android Application with Package Name: **`com.kashiveda`**.
   - Download **`google-services.json`** and place in `C:\Projects\KashiVeda\android\app/`.
2. **Google Cloud Console**:
   - Go to GCP Console -> IAM & Admin -> Service Accounts.
   - Create Service Account: `kashiveda-fcm-push`.
   - Assign Role: `Firebase Cloud Messaging API Admin`.
   - Create and download JSON key.
3. **Supabase Secrets**:
   - In Supabase Dashboard -> Project Settings -> Edge Functions -> Secrets (or via CLI):
   - Set secret: `FCM_SERVICE_ACCOUNT_KEY` = `"<contents of service-account.json>"`.

---

## 9. Recommended Phase 7B Implementation Order

```mermaid
graph TD
    Step1["Step 1: Database Migration\n- Create public.user_device_tokens table & RLS\n- Create register_device_token & revoke_device_token RPCs\n- Create AFTER INSERT trigger on public.notifications -> pgmq"]
    --> Step2["Step 2: Native Android Setup\n- Place google-services.json in android/app/\n- Apply google-services plugin in build.gradle\n- Add POST_NOTIFICATIONS permission & ic_notification.png\n- Add @react-native-firebase/app & messaging"]
    --> Step3["Step 3: Supabase Edge Function\n- Deploy send-fcm-push worker with FCM HTTP v1 OAuth2\n- Configure pg_cron / pg_net sweeper"]
    --> Step4["Step 4: Mobile Integration\n- Token registration hook (useDeviceToken)\n- Notification channels initialization\n- Tap handling & deep-linking in Customer/Pandit Navigators"]
    --> Step5["Step 5: End-to-End Verification\n- Verify foreground suppression, background drawer, killed tap"]
```

---

## Audit Completion Statement

The technical readiness audit is complete and fully validated against the KashiVeda codebase. All architectural invariants, security rules, and delivery schedules are established. The project is **READY FOR PHASE 7B IMPLEMENTATION**.
