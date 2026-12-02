# KashiVeda Notification System — Readiness Audit

**Project:** `C:\Projects\KashiVeda`  
**Audit type:** Read-only implementation readiness assessment  
**Audit classifications used:** Already implemented · Partially implemented · Not implemented · Unable to verify  

This document is strictly an investigation and architecture-readiness report. It does **not** implement, deploy, configure, migrate, or modify anything.

---

## 1. Existing implementation findings (exact file paths)

### 1.1 Supabase schema — notifications table already exists

**Already implemented**

- `supabase/migrations/010_engagement.sql` defines the notifications table and core enums:
  - `public.notification_channel` enum: `in_app`, `push`, `whatsapp`, `email`
  - `public.notification_status` enum: `queued`, `sent`, `failed`, `read`
  - Table `public.notifications` with fields:
    - `id UUID PK`
    - `recipient_id UUID NOT NULL REFERENCES public.profiles(id)`
    - `channel public.notification_channel NOT NULL DEFAULT 'push'`
    - `type TEXT NOT NULL`
    - `title TEXT`
    - `body TEXT NOT NULL`
    - `related_booking_id UUID REFERENCES public.bookings(id) ON DELETE SET NULL`
    - `status public.notification_status NOT NULL DEFAULT 'queued'`
    - `provider_message_id TEXT`
    - `sent_at TIMESTAMPTZ`
    - `read_at TIMESTAMPTZ`
    - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - Indexes:
    - `idx_notifications_recipient_id(recipient_id)`
    - `idx_notifications_status(status)`
    - `idx_notifications_channel(channel)`
    - `idx_notifications_created_at(created_at)`
    - `idx_notifications_related_booking_id(related_booking_id)` where not null
    - `idx_notifications_recipient_unread(recipient_id, created_at)` where `read_at IS NULL`

So the **persistent in-app notification history model is already present in the database**.

### 1.2 Supabase RLS for notifications is already implemented

**Already implemented**

- `supabase/migrations/012_rls_and_permissions.sql`:
  - `notifications` table has RLS enabled.
  - Policy `notifications_select_recipient`: `SELECT` allowed when `recipient_id = auth.uid()`.
  - Policy `notifications_update_recipient`: `UPDATE` allowed when `recipient_id = auth.uid()` and `WITH CHECK (recipient_id = auth.uid())`.
  - Policy `notifications_select_admin`: `SELECT` allowed when `public.is_admin()`.
- Privilege hardening in the same migration:
  - `GRANT SELECT ON TABLE public.notifications TO authenticated;`
  - `GRANT UPDATE (read_at) ON TABLE public.notifications TO authenticated;`
  - Execution and table access for others revoked from `PUBLIC, anon, authenticated`.

**Implication:** The database is already set up so that an authenticated mobile user can **only** read and update their own notifications, and only the `read_at` column. A notification record cannot be read by another user through the authenticated API. This is exactly the security posture needed for a notification centre.

### 1.3 Realtime publication for notifications already exists

**Already implemented**

- `supabase/migrations/015_realtime_setup.sql`:
  - Adds `public.notifications` to the `supabase_realtime` publication.
  - Commentary explicitly says:
    - Use selective Postgres Changes for durable notification badge updates.
    - `notifications_select_recipient` ensures `recipient_id = auth.uid()`.
    - No authenticated user or client can receive notification records belonging to another user.

**Implication:** Supabase Realtime is already wired for notifications in schema. How much of this is live in the actual remote project is not verifiable from local files alone — see Section 6.

### 1.4 Notification dispatch queues already exist in schema

**Partially implemented**

- `supabase/migrations/016_cron_and_queues.sql`:
  - References an asynchronous retryable processing queue model for “WhatsApp, Push notifications, …”
  - Creates a `pgmq` queue named `push_notifications` if it does not exist.
  - This is **infrastructure/schema only** — queue definition, not an active push dispatch system.

So the **queue primitive exists**, but there is no implemented consumer or push dispatcher in the audited local files.

### 1.5 Supabase Edge Functions — no notification push dispatcher found

**Not implemented**

- `supabase/functions/` contains many existing Edge Functions:
  - `create-razorpay-order`, `verify-payment-order`, `reconcile-payment-orders`, `razorpay-webhook`, `process-webhook-events`, `calculate-free-kundli`, `close-expired-live-sessions`, `live-session-token`, `execute-razorpay-refund`, `finalize-pandit-video`, plus `_shared`.
- None of these are named or obviously implemented as a notification dispatcher.
- The existing functions are focused on payments, live sessions, kundli calculation, and video finalization.

**Implication:** A secure server-side push dispatch Edge Function does **not** exist yet. Any FCM/APNs sending would need a new Edge Function or equivalent server-side job.

### 1.6 React Native and Firebase setup

**Unable to verify from local files — likely Not implemented**

- `package.json` **does not list** any of:
  - `@react-native-firebase/app`
  - `@react-native-firebase/messaging`
  - `notifee`
  - `react-native-push-notification` or similar
- `%TEMP%/test.bundle` contains a minified React Native bundle that references a `PushNotificationManager` shim with `n.default('ios' !== u.default.OS ? null : s.default)` and local/scheduled notification methods. However, this is a bundled artifact and not a readable source file. It is **not sufficient** to conclude that push notifications are implemented in the app source.
- `.env` was inaccessible during the audit (blocked by the environment).
- No Firebase config module, no `@react-native-firebase` initialization file, and no Notifee init call were found in the readable source tree.

**Implication:** From readable source, there is **no confirmed Firebase + FCM + native notification library integration**. This is the largest gap for native push.

### 1.7 Android platform configuration

**Not implemented for notifications**

- `android/app/src/main/AndroidManifest.xml`:
  - Permissions present: `INTERNET`, `CAMERA`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `BLUETOOTH_CONNECT`, `BLUETOOTH` (≤30), `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`.
  - **No notification-related permissions** are present, e.g.:
    - `POST_NOTIFICATIONS` (Android 13+)
    - `SCHEDULE_EXACT_ALARM` / `USE_EXACT_ALARM` (if reminders need exact alarms)
  - **No FCM-related entries** such as a `google-services.json`-driven gms dependency or Firebase manoeuvre are detectable from the readable config.
  - Deep link intent filter exists for scheme `kashiveda`, which is useful for notification tap navigation later, but there is no notification-specific intent handling visible.
- `android/app/build.gradle` and `android/build.gradle`:
  - Standard React Native 0.87.1 Android setup.
  - New architecture enabled (`newArchEnabled = true`).
  - No custom notification-related native module or Firebase plugin is detectable from these Gradle files.
- `google-services.json`:
  - **File not found in the local project tree.**
  - Presence or absence on the real device/build environment is **unable to verify** from local files. If this project uses Firebase, `google-services.json` would normally be under `android/app/`.

**Implication:** From the audited files, there is **no evidence that Android notification channels, POST_NOTIFICATIONS permission, or Firebase/Cloud Messaging integration are implemented**. This is an Android-first gap.

### 1.8 Existing app UI — notification surface

**Partially implemented — UI shell exists, backend-connected notification centre does not**

- **Home screen bell icon — UI only:**
  - `src/features/discovery/screens/HomeScreen.tsx`:
    - Notification bell button in the hero header:
      - `<Ionicons name="notifications-outline" ... />`
      - Red badge dot `notificationBadgeDot`
      - On press: `Alert.alert(isHi ? "सूचनाएं" : "Notifications", isHi ? "कोई नई सूचना नहीं है।" : "No new notifications at this time.")`
    - This is a **placeholder interaction**, not a real notification centre.
- **Bilingual notification strings already exist:**
  - `src/shared/constants/vedic.ts`:
    - `noNotifications: { en: 'No new notifications', hi: 'कोई नई सूचना नहीं' }`
  - `src/shared/components/feedback/ToastNotification.tsx`:
    - Accessibility labels referencing “notification”, but this is a toast UI component, not an inbox.
  - `src/shared/components/foundations/VBadge.tsx`:
    - Accessibility label pattern: `${formattedCount} notifications`
- **No notification list/screen found in the app source:**
  - No notification centre screen, no notification list component, no notification detail screen, no unread-badge hook, and no notification-related navigation route were found in readable source.

**Implication:** The app already has the UX vocabulary for notifications (bell icon, badge dot, bilingual strings), but there is **no functional notification centre, no unread counter wiring, and no notification history screen**.

### 1.9 Authentication context and user identification

**Already implemented**

- `src/infrastructure/supabase/client.ts` creates the Supabase client:
  - `createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storage: secureAuthStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false } })`
- Auth context exists:
  - `src/features/auth/AuthContext.tsx`
- Existing user identity model already supports:
  - `profiles.id` as the primary identity
  - Roles in `user_roles`
  - `auth.uid()` used pervasively in RLS

**Implication:** The app already has the identity plumbing needed to associate notifications with recipients via `recipient_id = profiles.id = auth.uid()`.

---

## 2. Existing dependencies and versions

From `package.json` (read directly):

- `react-native`: `0.87.1`
- `react`: `19.2.3`
- `@supabase/supabase-js`: `^2.117.2`
- `@react-navigation/native`: `^7.5.0`
- `@react-navigation/native-stack`: `^7.20.0`
- `@react-navigation/bottom-tabs`: `^7.20.0`
- `react-native-svg`: `^15.16.1`
- `react-native-reanimated`: `^4.7.1`
- `react-native-gesture-handler`: `^3.4.0`
- `react-native-safe-area-context`: `^5.5.2`
- `react-native-screens`: `^4.28.0`
- `react-native-vector-icons`: `^10.3.0`
- `react-native-video`: `^7.0.0-beta.12`
- `react-native-linear-gradient`: `^2.8.3`
- `react-native-encrypted-storage`: `^4.0.3`
- `@react-native-community/geolocation`: `^3.4.0`
- `react-native-rn-...` ecosystem via autolinking
- `typescript`: `^6.0.3`

**Notification-specific mobile libraries:**

- **None found** in `package.json` for:
  - Firebase (`@react-native-firebase/*`)
  - Notifee
  - Native push notification libraries

**Dev tooling:**

- `@react-native/metro-config`: `0.87.1`
- `@react-native/babel-preset`: `0.87.1`
- `@react-native/typescript-config`: `0.87.1`

---

## 3. Existing Firebase and Supabase capabilities

### 3.1 Supabase

**Already implemented**

- Supabase is the primary backend.
- Supabase Auth is in use.
- Supabase Realtime is configured in `config.toml` and wired for notifications in migration `015`.
- Supabase Edge Functions runtime is enabled.
- Supabase local config (`supabase/config.toml`) is present and uses:
  - `project_id = "KashiVeda"`
  - DB major version `17`
  - Edge runtime Deno 2
  - Existing JWT verification config on many functions

### 3.2 Firebase

**Not implemented / Unable to verify**

- No Firebase npm packages found in `package.json`.
- No `google-services.json` found in the local tree.
- No Firebase initialization code found in readable source.
- The bundled artifact mentions a `PushNotificationManager`, but that is not enough to conclude a complete Firebase setup.

If Firebase is in use, it is either:
- configured outside the audited local tree, or
- intended but not implemented, or
- only partially present in build artifacts.

Based on readable source alone, **Firebase Cloud Messaging is not implemented**.

---

## 4. Missing components

### 4.1 For in-app notification centre

**Missing**

- Notification centre screen
- Notification list component
- Unread count state/hook
- Notification read/write interactions (mark as read, clear)
- Badge synchronization between backend and UI
- Real-time subscription wiring in the app for new notifications
- Notification tap deep-linking behavior to bookings/pandit/profile/notification detail

### 4.2 For native push notifications

**Missing**

- Firebase/Cloud Messaging mobile SDK integration
- Android notification permission (`POST_NOTIFICATIONS`)
- Android notification channels
- Device token capture and storage
- Token association with the authenticated user
- Token lifecycle handling (login, logout, multi-account, multi-device)
- Push payload handling in foreground/background/killed states
- Notification tap handling and navigation
- Server-side push dispatcher
- iOS push setup (APNs, capabilities, entitlements, provider configuration)

### 4.3 For scheduling/reminders

**Missing**

- Puja reminder scheduling logic
- Local scheduled notifications or server-triggered reminder delivery
- Timezone/DST-safe reminder timing
- Reminder cancellation on booking changes/cancellation

### 4.4 For multi-channel dispatch

**Missing**

- The schema supports `in_app`, `push`, `whatsapp`, `email`, but only the table and queue primitive exist.
- No dispatcher or channel-specific provider implementation is evident.

---

## 5. Security and RLS considerations

### 5.1 Already good

**Already implemented and strong**

- Notifications table is RLS-enabled.
- Recipients can only select/update their own rows.
- Only `read_at` is grantable to authenticated clients.
- Admins can select all.
- Realtime publication is restricted by the same RLS posture in the migration text.
- `recipient_id` references `public.profiles(id)`, aligning notifications with Supabase auth identities.

### 5.2 Required security design for push

**Missing — must be designed**

- Device tokens must be stored in a way that cannot be misused to send pushes to the wrong user.
- Token registry must be bound to `auth.uid()` or `profiles.id`.
- Token write/delete operations should be authenticated and user-scoped.
- Server-side push dispatch must use service role or equivalent trusted path, not client credentials.
- Push payloads must not leak internal IDs or business data beyond what is safe for the notification panel.
- Queue/Edge Function retries must be idempotent using `notification.id` or `provider_message_id`.
- Sensitive events should use notification **metadata and deep links**, not full business details in the payload.

### 5.3 Recommended security posture

**Design only**

- Store tokens in a dedicated device/token table owned by the user.
- Allow users to list/delete their own tokens.
- Never expose one user’s tokens to another user.
- Use service role only inside Edge Functions for dispatch.
- Keep the notification centre read path identical to the existing `notifications_select_recipient` policy.
- Keep `read_at` update restricted to the recipient.

---

## 6. React Native version compatibility findings

### 6.1 App core

- React Native `0.87.1` with React `19.2.3`
- New architecture enabled
- Android:
  - `compileSdkVersion = 37`
  - `targetSdkVersion = 36`
  - `minSdkVersion = 24`
  - `buildToolsVersion = 37.0.0`
  - NDK `27.1.12297006`
  - Kotlin `2.2.0`

### 6.2 Compatibility considerations for notification libraries

**Assessment only — no install performed**

- A modern React Native 0.87.1 app with new architecture will need notification libraries that are compatible with:
  - RN 0.87.x
  - React 19
  - New architecture (TurboModules/codegen where applicable)
- Because no notification library is currently installed, any choice would need a compatibility check against this exact stack before adoption.
- Android `targetSdkVersion = 36` is high enough that **runtime notification permission** behavior on Android 13+ is relevant; `POST_NOTIFICATIONS` would be required for posting to the notification panel from the app.
- iOS notification behavior and APNs setup depend on the iOS side, which is not fully audited here.

---

## 7. Recommended database design

The existing notifications table is already suitable as the system of record for durable notifications. The main additions are device/token management and possibly a lighter “notification preference” or “dispatch status” concept.

### 7.1 Recommended additions

**Design only**

1. **Device/push-token registry**
   - Purpose: map FCM/APNs tokens to authenticated users.
   - Suggested columns:
     - `id UUID PK`
     - `user_id UUID NOT NULL REFERENCES public.profiles(id)`
     - `platform TEXT NOT NULL` — e.g. `android`, `ios`
     - `push_provider TEXT NOT NULL` — e.g. `fcm`
     - `token TEXT NOT NULL`
     - `topics TEXT[]` or similar, if topic-based dispatch is used
     - `is_active BOOLEAN NOT NULL DEFAULT true`
     - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
     - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - RLS:
     - Users can insert/update/delete their own tokens.
     - Users can select their own tokens.
     - Admin/service role can manage as needed.

2. **Notification preferences (optional)**
   - Purpose: per-user opt-outs or channel preferences.
   - Suggested columns:
     - `user_id UUID PK REFERENCES public.profiles(id)`
     - Channel flags, e.g. `push_enabled`, `in_app_enabled`, `whatsapp_enabled`, `email_enabled`
     - Maybe per-event-type overrides later.

3. **Keep notifications table as is, with possible enhancements**
   - Existing fields already cover:
     - recipient, channel, type, title, body, related booking, status, provider_message_id, sent_at, read_at
   - Possible enhancements later:
     - Deep link target type/id
     - Action buttons metadata
     - Local-scheduled vs server-triggered flag
     - TTL/reminders linkage

### 7.2 Recommended notification types for KashiVeda

**Design only — scope assessment**

- `booking.confirmed`
- `booking.payment_succeeded`
- `booking.payment_failed`
- `booking.rescheduled`
- `booking.cancelled`
- `booking.pandit_assigned`
- `booking.upcoming_reminder`
- `booking.ritual_reminder`
- `pandit.assignment_update`
- `payment.refund_dispatched` / `payment.refund_processed`
- `kundli.order_status`
- `admin.announcement`
-`astrology.subscription.reminder` or boundary events if needed

Each event should define:
- recipient source (`customer_id` or `pandit_id` or both)
- channel preference
- title/body template
- deep link target
- whether it is instantaneous or scheduled

---

## 8. Recommended notification delivery architecture

### 8.1 Overall model

**Recommended design**

1. **System of record:**
   - `public.notifications` is the durable log and UI source of truth.
   - In-app notification centre reads from this table via the existing RLS-safe authenticated client.

2. **In-app delivery path:**
   - App fetches notifications for `auth.uid()`.
   - App subscribes via Supabase Realtime for new notifications for that recipient.
   - App maintains unread count locally and syncs read state by updating `read_at`.

3. **Push delivery path:**
   - Client captures device push token.
   - Client registers token against its user in a token table.
   - Server-side dispatcher:
     - creates the notification row,
     - enqueues a push dispatch job,
     - sends via FCM/APNs,
    - records `provider_message_id`, `sent_at`, and `status`.
   - Retries are handled via the existing queue primitive or a dedicated dispatcher loop.

4. **Channel routing:**
   - Use `notifications.channel` to represent intended channel.
   - A dispatcher can choose to fan out one business event into multiple channels if needed.

5. **Deep linking:**
   - Notification tap navigates through React Navigation to the relevant screen, e.g.:
     - Booking detail
     - Pandit booking details
     - Kundli order
     - Notification centre
     - Admin announcement target

### 8.2 Where Notifee/Firebase fits

**Assessment only**

- If native push is desired:
  - FCM is the natural Android push transport.
  - APNs is the natural iOS push transport.
  - A notification library may help with:
    - foreground display,
    - channel creation,
    - notification tap handling,
    - scheduling local reminders if needed.
- The recommendation is **not** to assume Notifee or Firebase must be used everywhere. Use them where native behavior requires it, and keep the Supabase table as the durable notification model.

---

## 9. Android-first implementation sequence

Because push and in-app notifications are easiest to validate first on Android, a sensible sequence is:

### 9.1 Phase 1 — In-app notification centre (backend-optional initially)

1. Add notification centre screen and list UI.
2. Wire `notifications` table reads for `auth.uid()` using existing Supabase client.
3. Add unread count and mark-as-read using the existing `read_at` grant.
4. Add notification centre to navigation.
5. Optionally wire Realtime for live inbound notifications.

This phase can proceed **without** native push.

### 9.2 Phase 2 — Android push foundation

1. Add Firebase project integration or equivalent push provider.
2. Add `google-services.json` to the Android app (if FCM is chosen).
3. Add Android notification permission(s) to `AndroidManifest.xml`.
4. Create Android notification channels.
5. Add device token capture and storage.
6. Add token registration flow tied to login state.
7. Add server-side push dispatcher Edge Function.
8. Wire notification tap deep links.

### 9.3 Phase 3 — Event-driven notifications

1. Identify notification-triggering business events.
2. Implement server-side creation of notification records.
3. Connect push dispatch for push-channel events.
4. Add reminder scheduling where required.

---

## 10. Future iOS implementation requirements

### 10.1 What iOS would need

**Not implemented and not fully auditable from local Android-oriented config**

- APNs configuration
- Push capability/entitlements in the iOS project
- Notification center/badging behavior
- Foreground presentation policy
- Notification categories/actions if desired
- Token registration and same server-side dispatcher reuse
- Time zone and background delivery considerations

### 10.2 Recommendation

- Design the backend and token model to be platform-neutral from the start.
- Keep Android and iOS token rows in the same token registry, distinguished by platform.
- Share the same notificationcentre UI and deep-link model across platforms.

---

## 11. Risks and testing requirements

### 11.1 Risks

**Implementation-agnostic risks**

- Push delivery is unreliable by nature; notification centre must be the durable fallback.
- Token rotation, app reinstall, and multi-device scenarios can cause stale or duplicated tokens.
- Multi-account login on one device can cause token/user mismatch if token lifecycle is not managed.
- Fire-and-forget push without durable logging leads to undebuggable delivery issues.
- Notification spam can erode trust; rate-limiting and event scoping matter.
- Android 13+ permission prompts can be denied; the app must degrade gracefully.
- Scheduled reminders require careful timezone/DST handling.
- Deep links must handle logged-out and invalid-state taps safely.

### 11.2 Testing requirements

**What should be tested before launch**

- In-app notification list shows only the current user’s notifications.
- Unread badge reflects actual unread count.
- Mark-as-read updates `read_at` and clears badge correctly.
- Realtime updates arrive for the correct recipient.
- Token registration binds only to the current user.
- Logout clears or unbinds tokens appropriately.
- Switching accounts does not deliver notifications to the wrong user.
- Multiple devices receive appropriate notifications without cross-contamination.
- Push taps navigate to the correct screen, including when the app is cold-started.
- Notification permissions denied is handled gracefully.
- Failed dispatches are retried and eventually marked `failed` if undeliverable.
- Business events produce correct notification types and deep links.
- Reminders fire at the intended local time and cancel correctly when bookings change.

---

## Summary classification

| Area | Status |
|---|---|
| Supabase notifications table | Already implemented |
| Notifications RLS (recipient-scoped) | Already implemented |
| Notifications realtime publication | Already implemented (schema-side) |
| Notification queue primitive (`push_notifications`) | Partially implemented (queue exists, no dispatcher) |
| Supabase Edge Functions for push dispatch | Not implemented |
| Firebase / FCM SDK in app | Not implemented / Unable to verify |
| `google-services.json` in project | Not found locally / Unable to verify |
| Android notification permission + channels | Not implemented |
| Native push token capture/storage | Not implemented |
| In-app notification centre UI/screen | Not implemented (bell icon placeholder only) |
| Unread badge wiring | Not implemented |
| Notification navigation/deep links | Not implemented |
| iOS push (APNs, entitlements, foreground policy) | Not implemented / Unable to verify |
| Scheduled reminders | Not implemented |

**Bottom line:** The database side of notifications is largely ready. The mobile push side, the notification centre UI, and the server-side push dispatcher are the main missing pieces.
