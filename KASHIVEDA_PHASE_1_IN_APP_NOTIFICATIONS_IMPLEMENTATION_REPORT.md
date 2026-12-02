# Kashi Veda — Phase 1 In-App Notification Centre

**Implementation report**
**Scope:** In-app notification centre only. No native push.

---

## 1. Summary

Phase 1 delivers an in-app notification centre backed by the **existing** `public.notifications`
table. Customers see their notifications in a dedicated screen, can mark individual items as read
or mark everything as read, receive new notifications live through Supabase Realtime, and are
routed to the correct destination (booking detail, bookings list, kundli order, or nothing) when a
notification is tapped. The Home screen bell shows an unread indicator driven by the real unread
count.

**Native push was NOT implemented.** No Firebase, no FCM, no APNs, no Notifee, no
`@react-native-firebase/*`, no native push token registration, and no `expo-notifications`.
The feature is deliberately in-app/foreground only.

---

## 2. Files created

| Path | Purpose |
| --- | --- |
| `src/features/notifications/types.ts` | `Notification`, `NotificationListItem`, `NotificationsPage`, `NotificationType`, `NotificationChannel`, `NotificationStatus`, `NOTIFICATION_NAV_MAP` |
| `src/features/notifications/services/notificationsService.ts` | Supabase data access: `fetchPage`, `fetchUnreadCount`, `markAsRead`, `markManyAsRead` |
| `src/features/notifications/services/index.ts` | Barrel |
| `src/features/notifications/hooks/useNotifications.ts` | State + paging + refresh + mark-as-read + Realtime subscription lifecycle |
| `src/features/notifications/hooks/index.ts` | Barrel |
| `src/features/notifications/screens/NotificationsScreen.tsx` | The notification centre screen (header, list, empty/loading/error states, mark-all, load-more) |
| `src/features/notifications/screens/index.ts` | Barrel |
| `src/features/notifications/index.ts` | Feature barrel |
| `src/features/notifications/__tests__/notifications.test.tsx` | 12-scenario unit suite |

## 3. Files modified

| Path | Change |
| --- | --- |
| `src/shared/types/navigation.ts` | Added `Notifications: undefined` to `CustomerStackParamList` |
| `src/navigation/CustomerNavigator.tsx` | Registered `<Stack.Screen name="Notifications" … />` |
| `src/features/auth/index.ts` | Re-exports `NotificationsScreen` so the navigator keeps a single import source |
| `src/features/discovery/screens/HomeScreen.tsx` | Bell navigates to `Notifications`; unread dot renders only when `unreadCount > 0` |
| `src/shared/i18n/strings.ts` | Added the `notifications.*` copy keys (hi/en) |

---

## 4. Database objects reused (no new schema)

**No migration was written.** The feature reuses what already existed:

- **Table** — `public.notifications`, created in `supabase/migrations/010_engagement.sql`, with
  existing indexes including `idx_notifications_recipient_id`, `idx_notifications_created_at`,
  and the partial unread index `idx_notifications_recipient_unread (recipient_id, created_at)
  WHERE read_at IS NULL`.
- **Row Level Security** — enabled in `012_rls_and_permissions.sql`; policies already in place:
  - `notifications_select_recipient` — `SELECT USING (recipient_id = auth.uid())`
  - `notifications_update_recipient` — `UPDATE USING/WITH CHECK (recipient_id = auth.uid())`
  - `notifications_select_admin` — `SELECT USING (public.is_admin())`
- **Realtime** — `015_realtime_setup.sql` already adds `public.notifications` to the
  `supabase_realtime` publication, with Postgres Changes respecting the RLS policies above.

### RLS verification

- No new policies were added and existing ones were not relaxed.
- Reads are scoped by `recipient_id = auth.uid()` at the database; the client additionally pins
  `recipient_id` in every query and in the Realtime subscription filter.
- Writes (mark-as-read) are scoped to `id` **and** `recipient_id`, so a user cannot mutate another
  recipient's row even by guessing an id.
- The account-switching test asserts that a second user's render never contains the first user's
  notification copy.

---

## 5. Realtime implementation

- Channel name is per-recipient: `notifications:${recipientId}`, preventing cross-account reuse.
- Listens to `postgres_changes` `INSERT` on `public.notifications` with a
  `recipient_id=eq.<id>,channel=eq.in_app` filter.
- Every incoming row is validated field-by-field (`parseRealtimeNotification`) before being merged;
  malformed payloads are dropped rather than rendered.
- Incoming rows are de-duplicated against the current list by id; read/unread is derived from
  `read_at`, and the unread counter is adjusted accordingly.
- The subscription is torn down on unmount and re-created when the recipient changes.
- The channel is unsubscribed exactly once on unmount (asserted by test).

---

## 6. Navigation implementation

Tapping a notification marks it read, then routes via a local `getNavTarget(type, relatedBookingId)`:

| Notification type | With `related_booking_id` | Without |
| --- | --- | --- |
| `booking.*`, `pandit.assignment_update`, `payment.refund_*` | `BookingDetail { bookingId }` | `Bookings` |
| `kundli.order_status` | `KundliDetail { orderId }` | `KundliOrders` |
| `admin.announcement` | no navigation (read only) | no navigation |

---

## 7. Test results

Command:

```
npm test -- --testPathPattern="notifications.test"
```

Result:

```
Tests:       12 passed, 12 total
```

Coverage of the 12 scenarios: list rendering (title/body/date), empty state, loading state, error
state with working retry, unread vs read presentation, mark-as-read on tap, unread badge count,
Realtime insertion, Realtime cleanup on unmount, per-type navigation, account-switching isolation,
and mark-all-as-read.

Related suites re-run for regressions (Home screen consumes the same hook):

```
npm test -- --testPathPattern="(notifications|home_and_pandit_polish|ayodhya_home_puja_discovery_fix)"
→ Test Suites: 3 passed, 3 total
→ Tests:       39 passed, 39 total
```

Typecheck:

```
npx tsc --noEmit --project tsconfig.json   # filtered to notifications + HomeScreen
→ no errors
```

### Fixes made during testing

- `useNotifications` now collapses concurrent unread-count refreshes onto the in-flight request,
  and the Realtime subscription effect no longer issues a redundant unread-count query (the focus
  refresh already owns it). This removes a duplicate network call on every mount.
- Each Realtime subscription now uses a unique channel topic
  (`notifications:<recipientId>:<n>`). Supabase keys channels by topic and returns the existing
  channel for a topic, and `RealtimeChannel.on()` throws once that channel is joined. Because the
  Home bell and the Notifications screen subscribe for the same user, the shared topic crashed the
  second subscriber inside its mount effect.
- Test expectations were aligned with the real service signatures (`markAsRead(id, recipientId)`)
  and with actual semantics (only unread ids are included in mark-all).

---

## 8. Limitations

- **In-app only.** Notifications are visible while the app is open/foregrounded. There is no
  background delivery, notification tray entry, sound, or lock-screen presence.
- Delivery of new items depends on the Realtime socket being connected; after a reconnect a
  manual refresh (pull/tap) is the recovery path.
- Paging is offset-based (`range`), which can shift under heavy concurrent inserts.
- No unread-count aggregation endpoint; the count comes from a `head` count query.
- Deep links from outside the app are out of scope.

## 9. Explicit confirmation

Native push was **not** implemented. No Firebase/FCM/APNs/Notifee/Expo notifications, no push
tokens, no `google-services.json`/`GoogleService-Info.plist`, and no native module changes were
introduced by this work. The only realtime transport used is Supabase Realtime over the existing
`public.notifications` table.
