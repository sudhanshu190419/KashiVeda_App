# KashiVeda — Daily Insights: Read-Only Investigation Report

**Scope:** Every surface in the KashiVeda customer app that presents "today's" spiritual/Vedic information (panchang, tithi/nakshatra/yoga/karana, sunrise/sunset, Rahu Kaal, muhurat, festivals, daily horoscope, auspicious timings), plus its data sources, DB objects, RPCs, caching, date/timezone behaviour, tests and performance profile.

**Mode:** READ-ONLY. No source, test, migration, config or UI file was modified to produce this report. Nothing was committed.

**Status legend used throughout**

| Tag | Meaning |
|---|---|
| ✅ Confirmed | Verified directly in code/DB definition, behaviour is as described |
| 🟡 Partial | Exists and works, but with a real gap or inconsistency |
| 🔴 Hardcoded / mock | Value is a literal in source, not derived from data or computation |
| ⛔ Missing | No implementation exists anywhere in this repository |
| ⚠️ Needs validation | Cannot be settled from source alone (needs DB rows, device, or astrological sign-off) |

---

## 1. Executive Summary

The app does **not** have a single "Daily Insights" module. It has **four unrelated surfaces** that all claim to show "today's" spiritual information, and only **one** of them is backed by real, dated data:

| # | Surface | Where | Backed by | Verdict |
|---|---|---|---|---|
| A | **Panchang screen** ("Today's Panchang" — 14-day strip, Tithi/Nakshatra/Yoga/Karana/Rahu Kaal/Abhijit) | `src/features/discovery/screens/PanchangScreen.tsx` | Nothing. 14 hardcoded rows rendered against device-local dates | 🔴 Hardcoded |
| B | **Daily Vedic Horoscope** (12-rashi insight, premium) | `src/features/astrology/screens/AstrologyScreen.tsx` → `useDailyRashiInsight` → `dailyRashiService` → `get_daily_rashi_insight` RPC | `public.daily_rashi_insights` (admin-authored, date+rashi+language), entitlement-gated, IST-correct, cached | ✅ Confirmed (real data) |
| C | **Home "Today's Muhurat"** card | `src/features/discovery/screens/HomeScreen.tsx:359-760` | A hardcoded `Partial<PanchangData>` literal | 🔴 Hardcoded |
| D | **Home "Mesh (Aries) Insight"** card | `src/features/discovery/screens/HomeScreen.tsx:806-872` | Hardcoded paragraph, colour, lucky number, "Surya Hora" | 🔴 Hardcoded |

Supporting observations that drive every recommendation later:

1. **No astronomical computation is used anywhere in the daily surfaces.** The only real ephemeris in the repo is the `calculate-free-kundli` Edge Function (Rust/xalen WASM, `panchangJson(jd, 0)`), which is used only for **birth-moment** kundli, never for daily panchang. There is no panchang/festival/sunrise table, RPC, Edge Function or cron job anywhere in `supabase/` (grep for `panchang|festival|sunrise` over `supabase/` returns zero schema matches; only the free-kundli function contains them).
2. **Dates are wrong on two of the three "today" surfaces.** `PanchangScreen` builds its 14-day strip from device-local `new Date()` but serialises with `toISOString()` (UTC), and it defaults the selection to **index 3**, so opening the screen from Home shows a date **three days in the future** labelled "Today's Panchang".
3. **Location is decorative.** No daily surface reads customer coordinates. "Varanasi"/"वाराणसी" appears as a hardcoded `locationBadge` in `AstrologyScreen.tsx:99,115,137` and `PanchangScreen.tsx:356`; sunrise/sunset are fixed literals `06:12 AM` / `05:48 PM` (`PanchangScreen.tsx:307`, `PanchangCard.tsx:459,473`).
4. **Only the horoscope is genuinely date-aware.** `get_daily_rashi_insight` is IST-anchored (`Asia/Kolkata`), refuses future dates, and the client caches per `user × date × rashi × language` with `is_unverified` offline fallbacks and midnight-IST rollover. This is the one piece worth keeping.
5. **Content supply is external and manual.** Daily insights exist only if an admin publishes them from a **separate repository** (`kashi-veda-admin`, referenced as a sibling path by `__tests__/daily_astrology_date_navigation.test.ts`). There is no generator, no auto-fill, no cron. If nobody authors today's 12 rashis, every entitled user sees "No Insight for <Rashi> Today".
6. **Hindi users get English astrology copy.** `useDailyRashiInsight.ts:131` hardcodes `const requestLanguage = "en"`. Only one ternary in `DailyRashiInsightCard.tsx:199` is bilingual.

**Bottom line for the redesign:** the panchang layer has no data foundation at all — it must be built, not restyled. The horoscope layer has a solid, secure, well-tested data spine with a thin UI on top; it can be redesigned freely. Between them sits a hole: nothing computes or stores daily panchang for KashiVeda's canonical location, and nothing joins panchang to festivals, muhurats or the horoscope card.

---

## 2. Existing Daily Insights Features

### 2.1 Panchang screen — Tithi / Nakshatra / Yoga / Karana / Rahu Kaal / Abhijit

- **Files:** `src/features/discovery/screens/PanchangScreen.tsx` (screen), `src/shared/components/spiritual/PanchangCard.tsx` (presentational card), `src/shared/types/domain.ts` (`PanchangData`).
- **Route:** `Panchang` in `src/shared/types/navigation.ts`; registered in `src/navigation/CustomerNavigator.tsx:114`. Entry points: Home "Today's Muhurat" card (`HomeScreen.tsx:714`) and nothing else.
- **What it shows:** an AppBar titled "Panchang"/"पंचांग" with back button, a location badge, a horizontal **14-pill date strip** ("14-Day Lunar Calendar"), and one large card with eight shastric metrics: Tithi, Nakshatra, Yoga, Karana, Paksha, sunrise/sunset, Rahu Kaal window and Abhijit muhurat, plus a festival line and a good/bad ("auspicious") badge.
- **How it is obtained:** 🔴 **A literal array.** `ephemerisTable` at `PanchangScreen.tsx:65-294` hardcodes 14 consecutive lunar days (Purnima, Pratipada, …, a festival on each). Dates are attached at render time from the device clock (`PanchangScreen.tsx:296-309`).
- **Dynamic / static:** static except the printed date strings.
- **Date dependence:** cosmetic only — the same tithi/festival/muhurat is shown on every calendar day, forever.
- **Location dependence:** none. Badge is the literal `"Varanasi"` / `"वाराणसी"` (`:356`).
- **Missing data behaviour:** the table is a const, so "missing" cannot occur. `PanchangCard` has fallbacks (`"06:12 AM"`, `"05:48 PM"`, `"Shukla Paksha • Kashi"`) that silently fill gaps with Varanasi-flavoured values.
- **API failure behaviour:** no API is called, so no failure path exists; the refresh control is a 400 ms `setTimeout` (`:342`) that changes nothing.

### 2.2 Daily Vedic Horoscope (12 rashis, premium)

- **Files:** `src/features/astrology/screens/AstrologyScreen.tsx` (host), `src/features/astrology/components/DailyRashiInsightCard.tsx`, `RashiSelector.tsx`, `hooks/useDailyRashiInsight.ts`, `services/dailyRashiService.ts`, `services/astrologyService.ts`, `types/rashi.types.ts`.
- **Route:** `Astrology` (`CustomerNavigator.tsx:130`). Entry points: Home cards at `HomeScreen.tsx:793,816,1119`, `FreeKundliResultScreen.tsx:115`, `AstrologySubscriptionScreen.tsx:92`.
- **What it shows:** section header "Daily Vedic Horoscope" (`AstrologyScreen.tsx:275`) with a formatted IST date (`:278`), a 12-chip rashi selector (`:283`), and a card with: general outlook, career/business, finance/wealth, love/relationships, health/wellbeing, auspicious colour, auspicious number, and element.
- **Where the content comes from:** `public.daily_rashi_insights`, curated by an admin per `(insight_date, rashi_id, language)`. It is **not** computed from planetary positions — it is editorial text. ✅ Confirmed by schema and by `admin_save_daily_rashi_insight` validation rules (`045:283`, hardened in `047:18`, `049:181`, `050:32`).
- **Access model:** premium. `get_daily_rashi_insight` (`045:109`, rewritten in `055`) is `SECURITY DEFINER`, returns `{ is_entitled: false }` for guests/unsubscribed and refuses future dates. Guests never receive content.
- **Date dependence:** strongly date-dependent, IST-anchored. ✅
- **Location dependence:** none (correctly — rashi insight is not location-specific), but the *screen* claims Varanasi.
- **Missing data behaviour:** 🟡 explicit and decent — entitled user with no published row sees `EmptyState` "No Insight for <VedicName> Today … prepared by Vedic scholars in Varanasi" (`DailyRashiInsightCard.tsx:192-203`).
- **Offline / API failure:** 🟡 returns last cached copy flagged `is_unverified: true` and renders an offline notice; errors render a retry card. ✅ Confirmed in `dailyRashiService.ts` (cache keys `:14`, RPC `:203`, cache writes `:252,494`, invalidation `:276,345,437`).

### 2.3 Home "Today's Muhurat"

- **File:** `src/features/discovery/screens/HomeScreen.tsx`.
- **What it shows:** Tithi + month, Abhijit window, Nakshatra + Rahu Kaal, a "TODAY'S PANCHANG" eyebrow, and a "view full panchang" affordance that navigates to the Panchang screen.
- **Data:** 🔴 `todayPanchang: Partial<PanchangData>` memo at `:359`, literal Shukla Dashami / Anuradha / Brahma / Gara / 06:12 / 05:48 / Rahu 04:30-06:00 / Abhijit 11:45-12:35 / Vijaya Dashami. Fallbacks repeat the same literals at `:729,742-743,755`.
- **Failure/empty behaviour:** none needed — constants. The card can never be "stale", "unavailable" or "not available in your location", and never disagrees with PanchangScreen only because both are frozen.

### 2.4 Home "Mesh (Aries) Insight" / Cosmic footer card

- **File:** `HomeScreen.tsx:806-872`.
- **What it shows:** an Aries-flavoured daily prediction paragraph, "COLOR: SAFFRON • LUCKY: 9", "Surya Hora", a "Recite Aditya Hridaya Stotram facing East during sunrise" line, and a CTA into `Astrology`.
- **Data:** 🔴 entirely literal (`:830,850,856,859`). It is not tied to the signed-in user's rashi (`profiles.preferred_rashi_id` is never read here) and not tied to `daily_rashi_insights`.

### 2.5 Cosmic Insights feed (free editorial, adjacent)

- **File:** `src/features/astrology/screens/AstrologyContentScreen.tsx` + `AstrologyContentDetailScreen.tsx`, service `astrologyService.getPublishedContent` (`:365-397`).
- **Table:** `public.astrology_content` (`009_astrology.sql:66`) with `channel` (`in_app` / `whatsapp`), `publish_at`, `expires_at`.
- 🟡 Real data, but **not a daily insight**: it is a paginated article feed ordered by `publish_at` with no "today" semantics, no expiry filtering in the client query, and it silently shares the "Astrology" screen with the premium horoscope.

### 2.6 Feature matrix by requested capability

| Capability | Status | Where |
|---|---|---|
| Tithi | 🔴 Hardcoded (Panchang screen, Home) | `PanchangScreen.tsx:65`, `HomeScreen.tsx:362` |
| Nakshatra | 🔴 Hardcoded | same |
| Yoga | 🔴 Hardcoded | same |
| Karana | 🔴 Hardcoded | same |
| Paksha | 🔴 Hardcoded string "Shukla Paksha • Kashi" | `PanchangCard.tsx:258` |
| Sunrise / sunset | 🔴 Fixed literals 06:12 / 05:48 | `PanchangScreen.tsx:307`, `PanchangCard.tsx:459,473` |
| Rahu Kaal | 🔴 Fixed window, no weekday rule | `PanchangScreen.tsx:65`, `HomeScreen.tsx:359` |
| Abhijit muhurat | 🔴 Fixed window | same |
| Choghadiya / Gulika / Yamaganda | ⛔ Missing | grep: zero hits in `src/` and `supabase/` |
| Other auspicious timings (godhuli, brahma muhurat, hora) | ⛔ Missing (only the decorative "Surya Hora" label) | `HomeScreen.tsx:859` |
| Festival calendar | 🔴 14 literals only, not date-bound | `PanchangScreen.tsx:65` |
| Daily horoscope (rashi) | ✅ Real, dated, gated | `daily_rashi_insights` + RPC |
| Zodiac-derived lucky colour/number | 🟡 Admin-authored, not computed | `daily_rashi_insights.auspicious_*` |
| Location-aware panchang | ⛔ Missing | no coordinate read in any daily surface |
| Past/future date browsing (customer) | ⛔ Missing | RPC blocks future; no date picker in UI |

---

## 3. Screen and Component Architecture

```
CustomerTabs
├── Home (discovery/HomeScreen.tsx, 2001 lines)
│   ├── "Today's Muhurat" card        → local literal  → navigate("Panchang")
│   ├── "Mesh (Aries) Insight" card   → local literal  → navigate("Astrology")
│   └── Cosmic Insights entry ×3      → navigate("Astrology")
├── Explore (Pujas & Pandits)         — no panchang surface
├── Kundli                             — no daily-panchang surface (Free Kundli uses its own WASM result screen)
├── Temples                            — none
└── Profile                            — none

RootStack extras
├── Panchang (Astrology-free, discovery feature)
│   └── AppBar + 14-pill date strip + PanchangCard
│       └── PanchangCard (presentational, theme-driven)
│           └── exported again as DailyPanchangWidget  (PanchangCard.tsx:500) — no consumer
└── Astrology
    ├── Daily Vedic Horoscope section
    │   ├── date label (formatIndianDisplayDate)
    │   ├── RashiSelector (12 chips, testIDs `rashi-chip-<id>`)
    │   └── DailyRashiInsightCard  (locked | offline | error | loading | empty | content)
    ├── Cosmic Insights feed → AstrologyContentScreen → AstrologyContentDetail
    ├── Plans → AstrologyPlanDetail → AstrologyPayment
    └── Subscription management → AstrologySubscription
```

Notes for the redesign:

- **`PanchangCard` is used in exactly one place** (`PanchangScreen.tsx:447`). The alias `DailyPanchangWidget` (`PanchangCard.tsx:500`) has **no consumer** — a ready-made slot for a Home widget that was never wired.
- The **Home panchang card is a bespoke block**, not `PanchangCard`, so today's Home and Panchang screens are two independent renderings of the same (fake) data. Any redesign must collapse them onto one source or the divergence will return.
- `PanchangScreen` is the only screen in the app that owns its own AppBar (`AppBar` import at the top of the file) rather than using `ScreenWrapper`; `AstrologyScreen` uses `ScreenWrapper` with `locationBadge`. Two different chrome conventions for two adjacent "daily" screens.
- No shared "daily insight" type or feature module exists. `src/features/discovery/types/*` and `src/features/astrology/types/rashi.types.ts` do not reference each other.

---

## 4. Complete Data Flow

### 4.1 Horoscope (the only real flow)

```
AstrologyScreen mount
  ├─ useFocusEffect  → revalidate subscription + insight on every focus
  ├─ astrologyService.getPlans()
  ├─ astrologyService.getMySubscription()
  ├─ astrologyService.getPublishedContent(1, 3)
  └─ useDailyRashiInsight()
        ├─ read AsyncStorage rashi preference  → else profiles.preferred_rashi_id → else Mesha (1)
        ├─ date = getIndianCalendarDate()                    (Asia/Kolkata, YYYY-MM-DD)
        ├─ cache key = @kashiveda_daily_insight_v2:<user>:<date>:<rashi>:<lang>
        ├─ cache hit  → render immediately (sanitised payload)
        ├─ cache miss → supabase.rpc("get_daily_rashi_insight", { …, p_insight_date: date, p_language: "en" })
        │                ├─ not authenticated / not entitled → { is_entitled: false }
        │                └─ entitled → published row for (IST date, rashi, en)  or  null
        ├─ null        → EmptyState "No Insight for <Rashi> Today"
        ├─ RPC error   → if RPC missing (PGRST202) → direct table read w/ subscription check
        │                 else if network   → sanitised cache + is_unverified = true
        │                 else              → error card + Retry
        └─ timers: setTimeout(getMsUntilNextIndianMidnight()) re-fetches new IST day;
                   AppState "active" revalidates; 2 s dedup window; request-id guards.
```

Journey trace requested in the brief:

| Step | What actually happens |
|---|---|
| Open module (Home → Today's Muhurat) | Instant. No network. Shows the literal panchang with **today + 3 days' date** and today's pill highlighted at index 3. |
| Open module (Home → Astrology) | Screen-level skeleton until `plansLoading && subLoading && contentLoading && insightLoading` are *all* true (`AstrologyScreen.tsx:85`) — in practice only briefly; then the horoscope card runs its own loading state. |
| See today's info | Horoscope: IST today, correct, cached. Panchang: fabricated. |
| Change date | **Impossible in the horoscope** (no date control; RPC rejects future dates anyway). Possible in Panchang via the 14-pill strip, but the pills only swap between 14 pre-written lunar days against shifted dates. |
| Change saved location | **No effect anywhere.** No daily surface reads coordinates; badges are literals. |
| Open detail | Horoscope has no detail screen — the card *is* the detail. Cosmic Insights has a detail screen (`AstrologyContentDetail`) with real content by id. |
| Back / return | Horoscope: cached render, then focus revalidation. Panchang: full remount, identical literals, selection resets to index 3. |
| Pull to refresh (Astrology) | `ScreenWrapper.refreshing` is bound to `contentRefreshing` only, so refreshing the horoscope shows **no spinner** even though it awaits all four loads. Panchang's refresh is a 400 ms placebo. |
| Error | Horoscope: retry card / offline banner. Panchang: cannot error. |

### 4.2 Panchang flow

```
PanchangScreen mount
  └─ const today = new Date()                        (DEVICE timezone)
     ephemerisTable.map((item, idx) => {
         d = new Date(today); d.setDate(today.getDate() + idx)
         dateString: d.toISOString().split("T")[0]    (UTC date!)
         dayNumber: d.getDate(), dayName: d.getDay()  (local!)
         sunrise: "06:12 AM", sunset: "05:48 PM"      (literal)
})
  └─ selectedIndex = 3  → card renders row #4 with the tag "TODAY'S PANCHANG"
```

No fetch. No cache. No subscription. No location. No error state.

---

## 5. Database and API Dependencies

### 5.1 Tables (all in `supabase/migrations`)

| Object | Definition | Used by daily surfaces |
|---|---|---|
| `public.daily_rashi_insights` | `045_daily_vedic_astrology_insights.sql:25` — `insight_date date`, `rashi_id smallint 1-12`, `rashi_name`, `language varchar`, `general_outlook`, `career_business`, `finance_wealth`, `love_relationships`, `health_wellbeing`, `auspicious_color`, `auspicious_number`, `status astrology_content_status`, `published_at`, `created_by`, `version integer` (`049:20`); unique `(insight_date, rashi_id, language)` | ✅ Horoscope |
| `public.profiles.preferred_rashi_id` | `045` | ✅ Horoscope default rashi |
| `public.astrology_subscription_plans` / `astrology_subscriptions` | `009_astrology.sql`, entitlement rules amended by `055` | ✅ Horoscope gating |
| `public.astrology_content` | `009_astrology.sql:66` | 🟡 Cosmic Insights feed only |
| `public.astrology_deliveries` | `009_astrology.sql` | ⛔ not used by app |
| Panchang / tithi / festival / sunrise / muhurat tables | — | ⛔ **do not exist** |

### 5.2 RPCs

| RPC | Definition | Grants | Notes |
|---|---|---|---|
| `get_daily_rashi_insight` | `045:109`, rewritten by `055` | `EXECUTE` to `authenticated, anon` | `SECURITY DEFINER`; blocks future dates; returns `is_entitled:false` JSON for guests; entitlement predicate intentionally **no longer** checks `plan.is_active` |
| `set_customer_preferred_rashi` | `045:244` | `authenticated` (`045:512`) | rashi preference sync |
| `admin_save_daily_rashi_insight` | `045:283`, hardened `047:18`, concurrency `049:181`, CSV guard `050:32` | `authenticated` (`047:257`) with `is_admin()` guard | admin-only authoring; **lives in this repo, called from the separate admin app** |
| `admin_list_daily_rashi_insights` | `047:177` | `authenticated` (`047:261`) | admin matrix |

### 5.3 RLS

- `daily_rashi_insights_select_customer` (`045:75`): customer may `SELECT` a published row **only if** they hold an active subscription (`p.is_active = true`).
- `daily_rashi_insights_all_admin` (`045:98`): admins bypass.
- ⚠️ **Predicate drift:** `055` deliberately removed `is_active` from the RPC's entitlement check ("deactivating a plan must not deactivate existing subscribers") but the RLS policy still requires `is_active = true`. Consequence: a subscriber on a deactivated plan is entitled through the RPC but **not** through direct table reads — which matters because `dailyRashiService` has a direct-table fallback path when the RPC is missing (`PGRST202`). That fallback would report "no content" rather than "not entitled" for exactly that cohort. Worth confirming against real subscription rows.

### 5.4 Edge Functions

- `calculate-free-kundli` — the **only** astronomical engine in the project: Rust/WASM `xalen`, `panchangJson(jd, 0)` around `index.ts:534-595`, computing tithi/nakshatra/vara for a **birth** instant.
- No `daily-panchang`, `festival-calendar`, `muhurat` or `generate-daily-insight` function exists.
- Cron: only refunds / reconciliation / LiveKit cleanup. ⛔ No scheduling for daily content generation or publishing.

### 5.5 External APIs

- None for daily insights. 🌐 The admin app is a **separate repository** (`C:\Projects\kashi-veda-admin`, per `__tests__/daily_astrology_date_navigation.test.ts:29`); publishing depends on a human there.

---

## 6. Calculation Methods and Data Accuracy

| Displayed value | Claimed meaning | Actual origin | Verdict |
|---|---|---|---|
| Tithi / Nakshatra / Yoga / Karana (Panchang screen) | Vedic panchang for the selected day | 14 literal rows in source | 🔴 Not calculated. **No astronomical validity.** |
| Sunrise 06:12 / Sunset 05:48 | Varanasi sunrise/sunset | literal in two files | 🔴 Wrong on most days of the year (Varanasi ranges ≈ 05:00–06:45 / 17:05–19:00). ⚠️ Exact drift needs a reference ephemeris. |
| Rahu Kaal 04:30–06:00 | Inauspicious window | literal | 🔴 Real Rahu Kaal is 1/8 of daylight, indexed by weekday, and shifts daily. The displayed window also starts before sunrise-as-displayed (06:12) — internally inconsistent. |
| Abhijit 11:45–12:35 | Auspicious midday muhurat | literal | 🔴 Real Abhijit is the 8th of 15 muhurats of daylight, i.e. ~11:45–12:30 *only* when sunrise/sunset match the assumption. |
| Paksha "Shukla" | Waxing fortnight | literal | 🔴 Wrong for ~half of every lunar month. |
| Festival names (14) | Festival on that date | literal | 🔴 Displayed on rotating dates. Cannot be correct except by accident. |
| "Auspicious day" badge | Shastric judgement | `isAuspicious: true` constant (`PanchangScreen.tsx:335`) | 🔴 Always auspicious; the "inauspicious" branch in `PanchangCard.tsx:174-190` is dead code. |
| Daily horoscope text | Today's rashi prediction | Admin-authored row, selected by IST date + rashi | ✅ Correctly *dated and addressed*; 🟡 the text itself is editorial, not transit-derived — no ephemeris is consulted when authoring. |
| Auspicious colour / number | Today's lucky colour/number | `daily_rashi_insights.auspicious_color`, `auspicious_number` (nullable, admin-typed) | 🟡 Real data, no computation, may be null → card omits the row. |
| "Mesh (Aries)" home insight, colour, number, hora | Personal daily guidance | literal | 🔴 Not personalised, not dated. |
| Cosmic Insights article | Curated guidance | `astrology_content` by `publish_at` | ✅ Real, but not "daily". |

**Explicit non-claims:** nothing in this report asserts any displayed astrological value is accurate. The only values with a defensible provenance are the horoscope rows (human-curated and correctly indexed by date/rashi) and the free-kundli birth panchang (real WASM ephemeris, out of scope here).

---

## 7. Location and Timezone Handling

### 7.1 Location

- ⛔ **No daily surface consumes location.** `grep` for coordinate/timezone reads across `src/features/astrology`, `PanchangScreen.tsx`, `PanchangCard.tsx` and the daily-insight hook returns **zero** matches. There is no location context provider in `src/`.
- Badges are literals: `AstrologyScreen.tsx:99,115,137` (`वाराणसी / Varanasi`), `PanchangScreen.tsx:356` (`isHi ? "वाराणसी" : "Varanasi"`).
- Consequence: no true local sunrise, no location-specific Rahu Kaal, no travel handling, no "Kashi vs your city" distinction. Any redesign that promises location-aware panchang needs a data source that does not exist yet.

### 7.2 Timezone

| Surface | Mechanism | Verdict |
|---|---|---|
| Horoscope date | `getIndianCalendarDate()` / `getMsUntilNextIndianMidnight()` / `formatIndianDisplayDate()` from `src/shared/utils/date.ts` — explicit `Asia/Kolkata` | ✅ Correct and deliberate; midnight rollover and AppState revalidation both use it |
| Horoscope server side | `get_daily_rashi_insight` compares against IST date and rejects future dates | ✅ |
| Panchang dates | device-local `new Date()` + `toISOString()` (UTC) | 🔴 **Two bugs:** (a) UTC vs local mismatch — for an IST user between 00:00 and 05:30, every pill's printed date is one day behind; for a US user it can be a day ahead/behind arbitrarily; (b) `dayNumber`/`dayName` use local getters on the same object whose `dateString` is UTC, so a pill can read "Sun 16" with the date of the 15th. |
| Panchang selection | `selectedIndex = 3` (`:313`) | 🔴 Defaults to **today + 3 days** while the card is labelled "TODAY'S PANCHANG". |
| Home cards | no date logic at all | 🔴 |

⚠️ Needs validation on a real device: the exact off-by-one window depends on the device timezone; the code path is unambiguous but the user-visible symptom should be confirmed once before redesign.

---

## 8. Existing UI/UX Assessment

### 8.1 Panchang screen

- **Layout:** AppBar → badge → horizontal 14-pill strip → single tall card. Clean vertical rhythm, but the strip is the only navigation and it is **unlabelled** ("14-Day Lunar Calendar" appears as a section title only in one language branch).
- **Hierarchy:** the card's title is the *date*, while the most important value (Tithi) sits in a 2×2 metric grid. A user cannot answer "is today good for X?" at a glance.
- **Density:** eight metrics in one card with no grouping between "lunar day" data (tithi/nakshatra/yoga/karana/paksha) and "time window" data (sunrise/sunset/Rahu/Abhijit) — the two read as one undifferentiated list.
- **Interactions:** pills are pressable with `accessibilityLabel="Select date …"` but no selected-state announcement; refresh is a placebo; no expand/collapse, no detail sheet, no share.
- **Typography/icons:** `MaterialCommunityIcons` per metric, consistent stroke; long festival names truncated to one line (`numberOfLines={1}`) with no ellipsis affordance.
- **Design-system issues:**
  - `borderRadius: radii.xs` at `PanchangCard.tsx:134` and `:345` — **`radii.xs` does not exist** in `src/shared/theme/radius.ts`, so the value is `undefined` and those corners render square while every sibling uses `radii.sm/md`. This is a live TypeScript error in the file.
  - Two chrome conventions (own `AppBar` here vs `ScreenWrapper` elsewhere).
- **Responsiveness:** pill strip min-width ~58 with `horizontal` scroll — fine. Card metric grid is a fixed 2-column flex; on narrow devices Hindi labels wrap; no `maxWidth` on wide/tablet layouts.
- **Functional vs placeholder:** UI is functional; **all content is placeholder**. There is no partially-real element on this screen.

### 8.2 Astrology / Daily Vedic Horoscope

- **Layout:** `ScreenWrapper` (pull-to-refresh, location badge) → Cosmic Insights block near top → daily horoscope card → plans. The premium daily card competes for attention with a free article feed placed above it.
- **Hierarchy:** good inside the card (outlook → four life areas → colour/number/element), but the **date label is small and secondary** while the section title is generic ("Daily Vedic Horoscope"), so "is this today's?" is answered only by a tertiary line.
- **Interactions:** rashi chips scroll horizontally; the whole card is read-only (no expand, no share, no "why this prediction", no reminder). The empty and locked states both offer one clear action — good.
- **Empty/locked/offline/error states:** the strongest part of the module. Locked → value bullets + "Unlock Daily Astrological Insights ✨"; empty → "No Insight for <Rashi> Today" + Check Again; offline → banner + cached content; error → retry.
- **Localisation:** 🔴 effectively English-only. `useDailyRashiInsight.ts:131` forces `"en"`; card copy is literal English except one ternary at `DailyRashiInsightCard.tsx:199`. Hindi users see Hindi chrome and English predictions — a visible mismatch with the rest of the app (which is fully bilingual).
- **Design-system consistency:** mostly `VCard`/`VText`/`VButton` with tokens — the best-behaved screen of the set. Emoji used as iconography in two button labels, inconsistent with the icon set elsewhere.
- **Emotional tone:** functional, not devotional. No iconography of Kashi, no saffron/parchment treatment, no "today in Kashi" framing that the brand claims.

### 8.3 Home cards

- **"Today's Muhurat":** reads well, small footprint, clear CTA. But it asserts three facts (tithi, nakshatra, Rahu window) that are false on nearly every day — the single highest-risk trust element in the app.
- **"Mesh (Aries) Insight":** visually the most "productised" daily card (serif heading, decorative frame, lucky colour/number chips) yet **not personalised** — a Kanya user is told Aries guidance — and it hardcodes `#897267`/`#b45309` outside the theme.
- ⚠️ `HomeScreen` contains accessibility labels seemingly authored for tests (`Explore Home Pujas`, `Browse All Pujas`), and a spectator of the redesign should confirm these are intended product labels rather than test scaffolding.
- No empty/loading/error treatment is possible on either card because neither has data.

### 8.4 Cross-cutting UI findings

- Two different "today" formats (`Shukla Dashami, Kartik` vs `Sunday, 16 November 2026`), two different date sources (device vs IST), two different chrome patterns.
- No visual language distinguishes **verified astronomical data** from **editorial guidance** — everything is presented with equal confidence. After the redesign this must be explicit, otherwise fabricated panchang is indistinguishable from curated horoscope.
- Bilingual coverage is inconsistent: Panchang screen ~complete, Home ~partial (`Shukla Dashami, Kartik` remains English in Hindi mode), Horoscope ~none.

---

## 9. Performance and Reliability Issues

**Performance**

1. `AstrologyScreen` fires **four** independent requests on mount (plans, subscription, content page, insight RPC) and again on every focus (`useFocusEffect`), with no coordination — the content feed refetches even when it is far below the fold.
2. The global skeleton condition `plansLoading && subLoading && contentLoading && insightLoading` (`:85`) is only true when *all four* are in flight simultaneously; any one resolving early removes the skeleton while others still load. 🟡 Fragile; it should be `||` or per-section skeletons.
3. Pull-to-refresh spinner is bound to `contentRefreshing` alone, so a user pulling to refresh the horoscope sees no feedback though all four loads run.
4. Panchang screen calls no network at all → fast, and meaningless.
5. Home screen is 2001 lines and re-renders the whole tree on any state change; the two "daily" cards are recomputed inline (cheap memos, but they participate in the re-render).

**Reliability**

1. 🔴 **Daily updates depend on a human in another repo.** No cron, no generator, no fallback template. A missed publishing day = empty card for all entitled users, with copy promising scholars are "preparing" it.
2. 🔴 **Panchang can never be right**, so "reliability" is not measurable — but user trust damage is unbounded (Rahu Kaal shown at 04:30 when sunrise is displayed as 06:12).
3. 🟡 Cache/invalidation is otherwise strong: user-scoped keys prevent cross-account leakage, premium fields are **stripped before** AsyncStorage writes, and caches are deleted on entitlement loss (`dailyRashiService.ts:276,345,437`).
4. 🟡 Language is pinned to `"en"`; if Hindi rows are ever published they will never be requested.
5. ⚠️ RLS/RPC entitlement predicate drift (`is_active`) described in §5.3 — affects only the RPC-missing fallback path.
6. 🟡 `daily_rashi_insights` has no `expires_at`; a published row for a date stays forever (harmless, but there is no withdrawal mechanism and no "stale content" signal beyond `is_unverified` on the client).

**Security / data access**

- ✅ RPC is `SECURITY DEFINER` with `SET search_path`, admin authoring guarded by `is_admin()`, audit-logged, and version-checked.
- ✅ Client never queries premium content without the RPC in the normal path; the direct-read fallback still respects RLS.
- 🟡 `EXECUTE` granted to `anon` on `get_daily_rashi_insight`: correct choice (returns `is_entitled:false`), but it is the only customer RPC reachable unauthenticated — worth a deliberate decision rather than an inherited grant.

---

## 10. Existing Test Coverage

**Suites that touch these surfaces**

| Suite | Covers | Gap |
|---|---|---|
| `__tests__/daily_vedic_astrology_insights.test.tsx` (66 assertions across 5 groups) | 12-rashi mapping, IST date resolution, RPC contract for entitled/unentitled/no-content, in-memory + AsyncStorage caching, preference persistence, `RashiSelector`, all `DailyRashiInsightCard` states, `AstrologyScreen` mount | no location, no offline, no timezone-change |
| `daily_astrology_cache_security.test.tsx`, `..._preference_isolation`, `..._entitlement_revalidation`, `..._stale_refresh_guard`, `..._state_refresh_lifecycle`, `..._error_classification`, `..._read_failure_and_subscription_counts` | cache scoping, cross-user isolation, midnight rollover, dedup, error classification, offline sanitisation | all client-side; nothing asserts the admin publish → customer read round trip |
| `daily_astrology_admin_rpc_hardening`, `..._optimistic_concurrency`, `..._partial_publishing`, `..._csv_*`, `..._date_navigation` | admin RPC guards, version conflicts, CSV import, IST date stepping | ⚠️ `daily_astrology_date_navigation.test.ts:29` resolves `../../kashi-veda-admin` (a **sibling repo outside this project**) and uses raw `fs` reads — it verifies the *admin* codebase, not this app |
| `__tests__/pujas_pandits_panchang_redesign.test.tsx:249-267` | Panchang screen renders header, ephemeris strip, 8 metric labels; `:271-285` Home → Panchang navigation | asserts only that labels exist ("Tithi"-or-"दशमी" substring); **no assertion about date correctness, selection index, sunrise plausibility, or that content is unchanging** |
| `composite_components.test.tsx:356+` | `PanchangCard` renders a supplied rich `PanchangData` | tests the presentational contract only, with ideal data |
| `cosmic_insights_visibility.test.tsx` | Cosmic Insights entry, feed, filters, gating policy | **2 of 15 fail in this environment** (see below) |

**Verified in this session:** `npx jest daily_vedic_astrology_insights pujas_pandits_panchang_redesign daily_astrology_date_navigation cosmic_insights_visibility` → **66 passed, 2 failed, 3 of 4 suites green.** The two failures are `cosmic_insights_visibility` #1&2 (HomeScreen mount exceeds the suite's 15 s timeout) and #14 (`expected navigate("PujaList",{serviceMode:"home"})`, while the redesigned Home now navigates into `CustomerTabs`). Both are **stale HomeScreen expectations unrelated to daily-insight data**; they should be repaired or retired before the redesign starts, or they will mask real regressions.

**Coverage risks the suite does not address (all ⛔):** panchang date correctness, panchang/location coupling, sunrise/sunset plausibility, festival-on-date correctness, Home card date correctness, Hindi-language insight retrieval, RPC↔RLS entitlement parity for deactivated plans, and any assertion that the same value appears on Home and the Panchang screen.

---

## 11. Missing Features and Limitations

1. ⛔ **Any real panchang engine for a given date and place.** No table, RPC, function or client calculation. This is the root cause of §2.1, §2.3 and half of §8.
2. ⛔ **Location-aware sunrise/sunset and Rahu Kaal** (and therefore no correct Abhijit, no daylight-derived windows).
3. ⛔ **Choghadiya, Gulika, Yamaganda, Brahma Muhurat, Godhuli, Hora** — the standard "auspicious/inauspicious timings" set a devotee expects next to panchang.
4. ⛔ **Festival calendar** bound to real dates (and to the lunar calendar, not Gregorian weekdays).
5. ⛔ **Customer date navigation** — you cannot look at yesterday, tomorrow, or a coming festival. (The admin app can step dates; customers cannot.)
6. ⛔ **Personalisation of anything except rashi insight.** Home guidance is hardcoded Aries regardless of `preferred_rashi_id`.
7. ⛔ **Hindi daily horoscope.** Language forced to `en`; publishing pipeline assumes one language.
8. ⛔ **Content generation / fallback** — no auto-fill, no template, no "yesterday's insight" grace behaviour, no cron.
9. ⛔ **Unified daily module.** Three duplicated surfaces, two date sources, two chrome patterns, zero shared code.
10. ⛔ **Notification/reminder of daily panchang** and no shareable daily card (a natural growth loop for this content).
11. 🟡 **Withdrawal of published content** (no `expires_at`, no unpublished-today handling beyond "no row").
12. 🟡 **Accessibility of the panchang strip** (no selected-state semantics, no date grouping).

---

## 12. Recommended UI/UX Improvements

*(Recommendations only — nothing in this section is implemented.)*

**A. One "Today in Kashi" module, three depths**

1. **Home card (depth 1):** a single saffron-accented card showing IST date, Tithi + Paksha, Nakshatra, one auspicious window and one inauspicious window, plus the festival name if today has one. Reuse `PanchangCard` (already exported as `DailyPanchangWidget`, currently unused) in a compact variant instead of the bespoke Home block.
2. **Panchang screen (depth 2):** date-centric header (`Sunday, 16 November 2026 · Kashi`) with yesterday/today/tomorrow stepping plus a "Festival calendar" entry; group metrics into **Lunar day** (tithi, paksha, nakshatra, yoga, karana) and **Sacred hours** (sunrise, sunset, Abhijit, Rahu Kaal, and later Choghadiya); one-line "what this means today" summary above the grid.
3. **Detail sheet (depth 3):** tap any metric for a plain-language explanation, its window, and the "avoid / prefer" advice. This is where the module earns premium value.

**B. Trust and provenance**

- Show a visible **data-provenance line**: "Calculated for Kashi (25.31°N, 83.01°E) · updated 05:12 IST" for panchang, and "Curated by KashiVeda scholars · <date>" for the horoscope. Never present editorial copy with the same confidence styling as computed astronomy.
- If data is unavailable, say so plainly ("Panchang for today is not available yet") rather than substituting Varanasi defaults. Remove every silent fallback (`06:12 AM`, `05:48 PM`, `Shukla Paksha • Kashi`).
- Never render an "auspicious day" badge from a constant — either compute it or drop it.

**C. Personalisation**

- Home daily guidance must follow `profiles.preferred_rashi_id` (with a one-tap "choose your rashi" prompt for users who have none) and must read the same `daily_rashi_insights` row as the Astrology card. The fake Aries card should be deleted, not restyled.
- When the user's rashi has no published insight, show the panchang-based card instead of an empty premium slot.

**D. Localisation**

- Ship Hindi for the horoscope before redesigning it; until then, do not present it to `hi` users as fully localised. Ensure date formats and month names come from one IST helper.

**E. Interaction polish**

- Real pull-to-refresh with a visible spinner bound to the actual request.
- Selected-state accessibility on the date strip, plus a "Today" reset affordance.
- Share/save a daily card image (high-value, low-effort growth loop).
- Remove emoji-as-icon from button labels; use the existing icon set.

**F. Cleanup before redesign**

- Fix `radii.xs` → `radii.sm` in `PanchangCard.tsx:134,345`.
- Unify chrome: `PanchangScreen` should adopt `ScreenWrapper` + `AppBar` conventions used by `AstrologyScreen`.
- Decide the fate of `DailyPanchangWidget` alias (wire it or delete it).
- Collapse Home's two daily cards into one module.

---

## 13. Recommended Technical Improvements

1. **Create the missing data foundation** (highest priority; blocks all panchang UI work):
   - A `daily_panchang` table keyed by `(panchang_date, location_key, timezone)` with `tithi`, `paksha`, `nakshatra`, `yoga`, `karana`, `sunrise`, `sunset`, `abhijit_start/end`, `rahu_start/end`, `is_auspicious`, `festival_name`, `festival_name_hi`, `source`, `computed_at`, `version`.
   - A `locations` row for Kashi as the canonical default (`Asia/Kolkata`), so the hardcoded badge becomes a real lookup.
   - A generation job that **reuses the existing `xalen` WASM** (already vendored in `supabase/functions/calculate-free-kundli`, `panchangJson(jd, 0)`) over a rolling window (e.g. today → +30 days for the festival view, plus backfill). A scheduled Edge Function/cron can precompute; the customer app should never compute ephemeris on-device.
   - RLS: public read for panchang (it is not premium). No entitlement gating — unlike the horoscope.
2. **One customer RPC:** `get_daily_panchang(p_date, p_location)` returning the row plus a `festivals` list; reject dates outside the computed window with a clear reason code instead of returning fabricated data.
3. **Unify the client:** a `useDailyPanchang` hook mirroring the good parts of `useDailyRashiInsight` (IST date, midnight rollover, AppState revalidation, 2 s dedup, request-id guard), with its own cache namespace (`@kashiveda_daily_panchang_v1:<date>:<location>`) and **no** user scoping (public data) — plus explicit `stale` metadata rather than silent fallbacks.
4. **Retire the literals:** delete `ephemerisTable`, `todayPanchang`, the Mesh/Aries card, the fixed sunrise/sunset defaults in `PanchangCard`, and the "Vijaya Dashami" strings. Each must be replaced by a real source or removed from the UI.
5. **Language as a parameter:** replace `const requestLanguage = "en"` with the app locale, extend `daily_rashi_insights` publishing to `hi`, and make the cache key include it (it already does).
6. **Fix the date bugs** even if the panchang rewrite is deferred: use `getIndianCalendarDate()` and explicit date arithmetic instead of `toISOString()`, and stop defaulting the selection to index 3.
7. **Resolve RLS/RPC entitlement drift:** make `daily_rashi_insights_select_customer` match the `055` predicate, or delete the direct-read fallback path in `dailyRashiService` and rely solely on the RPC.
8. **Fix the loading model:** per-section skeletons; `||` rather than `&&` for the global skeleton; bind pull-to-refresh spinner to the promise actually awaited.
9. **Repair the two failing HomeScreen tests** before touching the UI, so the redesign starts from a red-free baseline.
10. **Instrument the daily surfaces** (insight RPC latency, empty-insight rate by date, panchang staleness) — the empty-insight rate is the operational signal for whether the admin publishing process is keeping up.

---

## 14. Suggested Implementation Plan

**Phase 0 — Baseline hygiene (small, unblocks everything)**
1. Repair or retire the two failing `cosmic_insights_visibility` HomeScreen tests; confirm `daily_astrology_date_navigation` is intended to test a sibling repo and mark it accordingly.
2. Fix `radii.xs`, fix the Panchang date construction (`getIndianCalendarDate` + real day arithmetic), reset default selection to today, bind the refresh spinner to the real promise.
3. Add tests that pin down what is *wrong* today (e.g. "sunrise must not precede 05:00 IST", "selected pill must equal today"), which will fail until Phase 1 lands — or, better, write them as the acceptance criteria of Phase 1.

**Phase 1 — Panchang data foundation (largest, no UI change)**
4. Migration: `daily_panchang` + `locations` + RLS (public read) + indexes on `(panchang_date, location_key)`.
5. Backfill + scheduled generation using the existing `xalen` WASM path; generate rolling `[−7, +30]` days for Kashi, IST.
6. `get_daily_panchang` RPC + tests (date bounds, timezone, weekday→Rahu mapping, festival join).
7. Validate a sample of days against an independent ephemeris (⚠️ this is the sign-off gate — no UI ships before it passes).

**Phase 2 — Single source of truth in the client**
8. `useDailyPanchang` hook + service + cache, mirroring `useDailyRashiInsight`'s proven behaviours.
9. Replace the hardcoded literals: Home card, Panchang screen, `PanchangCard` fallbacks. Delete `ephemerisTable`, `todayPanchang`, the Aries/Mesh card.

**Phase 3 — Redesign (the part the brief defers until this report is reviewed)**
10. Design the three-depth module (§12A) against real data; build Home compact card → Panchang screen → detail sheet.
11. Localisation pass: Hindi panchang, Hindi horoscope (requires Phase 4 publishing work), one date formatter.
12. Provenance line, honest empty/stale states, selected-state accessibility, shareable daily card.

**Phase 4 — Content operations**
13. Language-parameterised daily insight publishing (`hi`), withdrawal/`expires_at` support, and a monitoring signal for "today's 12 rashis published?".
14. Personalise Home guidance to `preferred_rashi_id`.

**Guardrails for every phase:** no fabricated defaults, no silent fallbacks, no new panchang value without a test that pins its date and location, and no premium gating on panchang.

---

### Appendix — Files read for this report

`src/features/discovery/screens/PanchangScreen.tsx`; `src/shared/components/spiritual/PanchangCard.tsx`; `src/features/discovery/screens/HomeScreen.tsx`; `src/features/astrology/screens/AstrologyScreen.tsx`; `src/features/astrology/hooks/useDailyRashiInsight.ts`; `src/features/astrology/services/dailyRashiService.ts`; `src/features/astrology/services/astrologyService.ts`; `src/features/astrology/components/DailyRashiInsightCard.tsx`; `src/features/astrology/components/RashiSelector.tsx`; `src/features/astrology/types/rashi.types.ts`; `src/shared/types/domain.ts`; `src/shared/types/navigation.ts`; `src/navigation/CustomerNavigator.tsx`; `src/shared/utils/date.ts`; `supabase/migrations/009_astrology.sql`, `045_daily_vedic_astrology_insights.sql`, `047_harden_daily_astrology_admin_rpcs.sql`, `049_daily_astrology_optimistic_concurrency.sql`, `050_daily_astrology_csv_import_overwrite_guard.sql`, `055_decouple_plan_deactivation_from_entitlements.sql`; `supabase/functions/calculate-free-kundli/index.ts`; test suites listed in §10.

**Nothing in this repository was changed to produce this report.**
