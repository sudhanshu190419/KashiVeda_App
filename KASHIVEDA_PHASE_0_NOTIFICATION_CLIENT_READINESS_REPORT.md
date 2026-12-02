# KASHIVEDA — Phase 0: Notification Client Readiness Report

**Scope:** make the existing in-app notification centre safe against notification types it does not know, before any new business producer is written.

**Status:** complete. Client-only change. No migration, trigger, Edge Function, RLS policy or database row was created, modified or deleted.

---

## 1. Why this phase was required

`public.notifications.type` is free-form `TEXT` (migration 010 — no enum, no CHECK). The screen indexed two exhaustive `Record<NotificationType, …>` maps with no fallback:

```ts
const iconConfig = NOTIFICATION_TYPE_ICON[notification.type];   // undefined
const typeLabel  = isHi ? TYPE_LABEL[notification.type].hi : TYPE_LABEL[notification.type].en; // throws
```

A row whose type was not in the TypeScript union — which is exactly what happens the first time a producer ships ahead of an app release — produced `Cannot read property 'color' of undefined`, and the whole notification list failed to render. That made "add a producer" a client-crash risk rather than a server-only change.

## 2. Files modified

| File | Change |
| --- | --- |
| `src/features/notifications/types.ts` | Added `isKnownNotificationType()` runtime guard, `UNKNOWN_NOTIFICATION_LABEL`, `UNKNOWN_NOTIFICATION_ICON`, and documentation of the free-form type contract. `NotificationType` union left untouched (still the closed set of 13). |
| `src/features/notifications/screens/NotificationsScreen.tsx` | Added `getNotificationTypeIcon()` / `getNotificationTypeLabel()` unknown-safe lookups; item renderer uses them; `BOOKING_NOTIFICATION_TYPES` widened to `ReadonlySet<string>`; `getNavTarget()` now takes `string` and returns `null` for unknown types; documented the Kundli deep-link limitation. |
| `src/features/notifications/notificationCopy.ts` | Copy lookup now uses an **own-property** check instead of a truthiness check, so adversarial type strings (`constructor`, `toString`, `__proto__`, `hasOwnProperty`) fall back to stored text instead of resolving a prototype member and throwing. |
| `src/features/notifications/__tests__/notification_unknown_type.test.tsx` | **New file**, 11 tests covering the 9 required scenarios plus the prototype-key hardening and the runtime guard. |

No other file was touched. `src/features/notifications/` is untracked in this repository (pre-existing state), so `git status` shows the directory rather than individual file diffs.

## 3. Unknown-type fallback implementation

Three layers, all client-side:

1. **Runtime guard** — `isKnownNotificationType(type: string): type is NotificationType` uses `Object.prototype.hasOwnProperty` against `NOTIFICATION_NAV_MAP`, which contains every declared type (including known-but-non-navigable ones such as `admin.announcement`). Prototype keys are therefore never "known".
2. **Lookups with defaults** —
   ```ts
   getNotificationTypeIcon(type)  → known ? NOTIFICATION_TYPE_ICON[type] : { Ionicons "notifications", #B45309 }
   getNotificationTypeLabel(type, isHi) → known ? TYPE_LABEL[type][lang] : { hi: 'सूचना', en: 'Notification' }
   ```
   The generic icon is deliberately the same glyph `admin.announcement` already uses, so the visual language is unchanged.
3. **Copy resolution** — `localizeNotification()` returns the **stored** title/body whenever the type has no own entry in `NOTIFICATION_COPY`, or when the body variant is not matched. Nothing is ever blanked.

Known types are untouched: same icons, same labels, same colours, same Hindi copy, same routing.

## 4. Navigation behaviour

- Booking types keep their exact deep link: `BookingDetail` with `bookingId` when `related_booking_id` is present, otherwise the `Bookings` list.
- `kundli.order_status` keeps its existing target: `KundliDetail` with `orderId` only if an id were present, otherwise `KundliOrders`.
- **Unknown types are non-navigable.** `getNavTarget()` returns `null`, so a press still marks the row read but calls no route. No route was invented; no route name was added to the navigator.
- **Documented limitation (not fixed in Phase 0):** kundli notifications are written with `related_booking_id = NULL`, because that column references `bookings` and a kundli order is not a booking. `getNavTarget` therefore always lands on the `KundliOrders` list, never the specific order. Fixing this needs a schema-level order reference (or a param convention) and is explicitly out of scope for a client-readiness phase. The limitation is recorded in a code comment in `getNavTarget` and asserted by a test.

## 5. Localization behaviour

- English: stored `title`/`body` always render as written.
- Hindi: known types and known body variants render translated copy through `notificationCopy.ts`; anything unmatched falls back to stored English (mixed-language row rather than a blank or a crash).
- Unknown types: stored title/body render unchanged in both languages, paired with the localized fallback label (`सूचना` / `Notification`).
- No speculative translations were added for future event types — only the existing 084-produced vocabulary is mapped.

## 6. Tests

`src/features/notifications/__tests__/notification_unknown_type.test.tsx` — 11 tests:

| # | Requirement | Test |
| --- | --- | --- |
| 1 | Unknown type renders without crashing | `renders a list containing an unknown type without crashing` |
| 2 | Unknown type gets a generic icon | `gives an unknown type the generic notification icon` (asserts `icon-notifications` alongside the known `icon-checkmark-circle` / `icon-filename`) |
| 3 | Unknown type gets a localized fallback label | `gives an unknown type a localized fallback label` (en → "Notification", hi → "सूचना") |
| 4 | Stored title and body stay visible | `still shows the stored title and body for an unknown type` |
| 5 | Missing `notificationCopy` entry does not crash | `does not crash when notificationCopy has no entry for the type` |
| 6 | Unknown type does not break navigation | `does not navigate for an unknown type, but still marks it read` |
| 7 | Existing booking notifications still render | `preserves existing booking notification rendering and deep link` (asserts `BookingDetail` + `bookingId`) |
| 8 | Existing Kundli notifications still render | `preserves kundli rendering and opens the order list (documented limitation)` (asserts `KundliOrders`) |
| 9 | Hindi and English still correct | `keeps Hindi and English rendering correct for known types` |
| + | Prototype-key hardening | `does not resolve prototype members as copy for adversarial type strings` |
| + | Guard correctness | `isKnownNotificationType` — accepts all declared types including `admin.announcement`, rejects `booking.completed`, `''`, `toString` |

**Results**

```
PASS __tests__/notification_event_producers.test.ts
PASS src/features/notifications/__tests__/notifications.test.tsx
PASS src/features/notifications/__tests__/notification_localization.test.tsx
PASS src/features/notifications/__tests__/notification_unknown_type.test.tsx

Test Suites: 4 passed, 4 total
Tests:       62 passed, 62 total
```

`npx tsc --noEmit`: **84 errors — the same pre-existing project-wide baseline as before this change**, none in any notification file (filtering the output for `notifications/` returns zero matches). No suppression, `any`, `@ts-ignore` or `as unknown as` was introduced; the union was not widened, so client code still cannot *emit* an undeclared type.

## 7. Existing limitations (carried forward, by design)

1. **Kundli deep links stop at the order list** — no kundli/order reference column on `notifications`.
2. **Only 13 types are mapped.** Every future type still needs five coordinated additions before a producer may emit it: union member, icon, label, `notificationCopy` entry, nav target. Phase 0 makes the *unmapped* case survivable, not automatic.
3. **`admin.announcement` remains non-navigable** and has no producer or table.
4. **`related_booking_id` is the only linkage column** — astrology, payout and application notifications will all be non-navigable until a reference model exists.
5. **No push channel** — everything is `in_app`; the pgmq `push_notifications` queue still has no consumer.
6. **Admins cannot see the centre** — `AdminNoticeScreen` signs admins out of the mobile app.

## 8. Confirmation: no backend or database changes

- No file under `supabase/migrations/`, `supabase/functions/` or `supabase/tests/` was created, edited or deleted in this phase.
- No SQL was executed. No `db push`, no `migration repair`, no function, trigger, policy or grant was altered.
- No notification record was created, updated or deleted; no production data was read or written.
- No package was installed and no native/push dependency was added.
- The notification UI design (layout, spacing, colours, badge, mark-all-read, pagination) is unchanged; only the two lookups and the nav guard changed behaviour, and only for types the build does not know.

Phase 0 is a prerequisite for every producer phase in `KASHIVEDA_COMPLETE_NOTIFICATION_COVERAGE_AUDIT.md`. It is now satisfied for previously-unknown types; new types should still be added to the client maps *before* their producers are deployed.
