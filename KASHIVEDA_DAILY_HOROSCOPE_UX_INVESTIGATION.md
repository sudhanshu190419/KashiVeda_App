# KashiVeda Daily Vedic Horoscope: Architectural & UX Investigation Report

**Document ID:** `KASHIVEDA_DAILY_HOROSCOPE_UX_INVESTIGATION.md`  
**Date:** 2026-11-16  
**Status:** Completed (Strict Read-Only Audit)  
**Scope:** Customer App Navigation, Subscription Entitlement, Rashi Personalisation, Edge Cases, Localisation & Performance  

---

## 1. Executive Summary

This investigation evaluates the current architecture of the **Daily Vedic Horoscope** feature within the KashiVeda customer application and defines the transition path to a focused, dedicated **Daily Horoscope Screen**.

### Current State
When a customer taps **"Read Today's Insight"** on the Home screen's Daily Horoscope card, they are currently navigated to `AstrologyScreen.tsx` (the `Astrology` route). This screen functions as a combined mega-hub that aggregates four disparate features into a single vertical scroll:
1. **Cosmic Planetary Wisdom Promotional Banner** (with quick action buttons to archives and delivery history)
2. **Cosmic Insights Article Feed** (a list of editorial articles with a "View All" link)
3. **Daily Vedic Horoscope** (the 12-Rashi selector strip and the daily prediction card)
4. **Subscription Management & Catalog** (the user's active membership status followed by the full catalog of subscription plan cards)

### Problem Definition
For a devotee whose immediate intent is to read their personal horoscope for the day, arriving at this congested screen creates cognitive overload:
- The daily horoscope is buried halfway down the viewport, below editorial articles and marketing banners.
- Competing CTAs (Browse Insights, View All, Subscribe, Plan Details) distract from daily guidance.
- Subscribed devotees must scroll past non-essential sections every single day to view the guidance they have already paid for.
- Unsubscribed devotees see multiple competing paywalls and plan cards on the same screen.

### Proposed Solution
Decouple the **Daily Vedic Horoscope** from the general **Astrology Hub** by introducing a dedicated screen (`DailyHoroscopeScreen.tsx`, route `DailyHoroscope`):
- Direct 1:1 navigation from the Home screen's **"Read Today's Insight"** CTA to the dedicated screen.
- Immediate focus on the devotee's selected Rashi, today's date, and the 5 sectional predictions.
- Seamless subscription upgrade and automatic entitlement revalidation upon return from checkout.
- Preservation of all existing database RPCs, security definers, caching layers, and event bus mechanisms with zero breaking changes.

---

## 2. Existing Screen and Navigation Architecture

### 2.1 Route Registration (`src/navigation/CustomerNavigator.tsx`)
The customer navigation stack currently defines the following astrology-related routes:

```typescript
// Registered in CustomerNavigator.tsx (lines 130–136)
<Stack.Screen name="Astrology" component={AstrologyScreen} />
<Stack.Screen name="AstrologyPlanDetail" component={AstrologyPlanDetailScreen} />
<Stack.Screen name="AstrologyPayment" component={AstrologyPaymentScreen} />
<Stack.Screen name="AstrologySubscription" component={AstrologySubscriptionScreen} />
<Stack.Screen name="AstrologyContent" component={AstrologyContentScreen} />
<Stack.Screen name="AstrologyContentDetail" component={AstrologyContentDetailScreen} />
<Stack.Screen name="AstrologyDeliveries" component={AstrologyDeliveriesScreen} />
```

### 2.2 Navigation Parameter Specifications (`src/shared/types/navigation.ts`)
```typescript
// Lines 76–90 of CustomerStackParamList
Astrology: undefined;
AstrologyPlanDetail: { planId: string };
AstrologyPayment: {
  subscriptionId: string;
  paymentOrderId: string;
  planId: string;
  planName: string;
  amount: number;
  currency: string;
  durationDays: number;
};
AstrologySubscription: undefined;
AstrologyContent: undefined;
AstrologyContentDetail: { contentId: string };
AstrologyDeliveries: undefined;
```

### 2.3 Current Entry Points to Astrology
1. **Home Screen Daily Horoscope Card (`DailyHoroscopeHomeCard.tsx`)**:
   - Both tapping the card body and tapping the **"Read Today's Insight"** CTA invoke:
     ```typescript
     navigation.navigate("Astrology" as any);
     ```
2. **Free Kundli Result Screen (`FreeKundliResultScreen.tsx`)**:
   - Offers a CTA to read the daily horoscope for the calculated Janma Rashi (Moon sign).
3. **Customer Tabs**:
   - No bottom tab currently points to Astrology (the tabs are Home, Pujas, Kundli, Temples, Account).

---

## 3. Complete Subscribed Customer Journey

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Subscribed Customer
    participant Home as HomeScreen
    participant DHCard as DailyHoroscopeHomeCard
    participant DHS as DailyHoroscopeScreen (Dedicated)
    participant Hook as useDailyRashiInsight
    participant Cache as dailyRashiService (L1/L2)
    participant DB as Supabase PostgreSQL RPC (get_daily_rashi_insight)

    Customer->>Home: Opens KashiVeda App
    Home->>DHCard: Mounts card
    DHCard->>Hook: Queries daily insight preview
    Hook->>Cache: Check memory/AsyncStorage
    alt Cache Hit
        Cache-->>DHCard: Return preview
    else Cache Miss
        Hook->>DB: get_daily_rashi_insight(p_insight_date, p_rashi_id, p_language)
        DB-->>Hook: { success: true, is_entitled: true, content: {...} }
        Hook-->>DHCard: Return general_outlook preview
    end

    Customer->>DHCard: Taps "Read Today's Insight" CTA
    DHCard->>DHS: navigation.navigate("DailyHoroscope")
    DHS->>Hook: useDailyRashiInsight()
    Note over DHS,Hook: Customer's preferred Rashi (e.g. Vrishabha #2) is active
    Hook->>Cache: Read cached insight
    Cache-->>DHS: Full 5 sections + Auspicious attributes
    DHS-->>Customer: Renders dedicated view: General, Career, Wealth, Love, Health, Lucky Color/No.

    opt Exploring Other Rashis
        Customer->>DHS: Taps Mithuna (#3) in RashiSelector
        DHS->>Hook: selectRashi(3)
        Hook->>Cache: Check cache for Rashi 3
        Hook->>DB: Fetch if miss (is_entitled is true for ALL 12 Rashis!)
        Hook->>Cache: Save Rashi 3 as preferred in AsyncStorage & profile
        DHS-->>Customer: Displays Rashi 3 full daily forecast
    end
```

### Detailed Subscribed Step-by-Step Flow
1. **Entry**: Customer taps **"Read Today's Insight"** on the Home screen.
2. **Dedicated Mount**: The app transitions directly into `DailyHoroscopeScreen`.
3. **Rashi Identity**: The screen loads the devotee's saved preferred Rashi (`profiles.preferred_rashi_id` or scoped storage).
4. **Authoritative Entitlement**: The server-side RPC `get_daily_rashi_insight` checks:
   - `s.customer_id = auth.uid()`
   - `s.status = 'active'`
   - `s.starts_at <= now()` AND `s.ends_at > now()`
   - `p.daily_in_app_enabled = true`
5. **Full Content Rendering**: Because `is_entitled: true`, all 5 guidance categories render:
   - 🌟 General Cosmic Outlook
   - 💼 Career & Profession
   - 💰 Wealth & Finance
   - ❤️ Love & Relationships
   - 🌿 Health & Vitality
   - Auspicious strip: Color, Lucky Number, Element & Ruler Lord.
6. **Multi-Rashi Exploration**: Under KashiVeda business rules, **active subscriptions unlock ALL 12 Rashis**. A devotee can switch between Rashis without hitting paywalls.

---

## 4. Complete Unsubscribed Customer Journey

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Unsubscribed Customer
    participant DHCard as DailyHoroscopeHomeCard
    participant DHS as DailyHoroscopeScreen (Dedicated)
    participant Hook as useDailyRashiInsight
    participant DB as Supabase PostgreSQL RPC (get_daily_rashi_insight)
    participant Plan as AstrologyPlanDetailScreen
    participant Pay as AstrologyPaymentScreen
    participant RZP as Razorpay Gateway
    participant Bus as astrologyEventBus

    Customer->>DHCard: Taps "Read Today's Insight" CTA
    DHCard->>DHS: navigation.navigate("DailyHoroscope")
    DHS->>Hook: useDailyRashiInsight()
    Hook->>DB: get_daily_rashi_insight(p_insight_date, p_rashi_id)
    DB-->>Hook: { success: false, is_entitled: false, error: "An active Vedic Astrology..." }
    DHS-->>Customer: Displays Paywall Preview (🔒 Paid Vedic Guidance + Unlock CTA)

    Customer->>DHS: Taps "Unlock Daily Astrological Insights ✨"
    DHS->>Plan: navigation.navigate("AstrologyPlanDetail", { planId })
    Plan-->>Customer: Shows Plan Benefits, Pricing & Rashi confirmation
    Customer->>Plan: Taps "Subscribe Now"
    Plan->>Pay: Creates pending order & navigates to AstrologyPayment
    Customer->>Pay: Taps "Pay via UPI / Card"
    Pay->>RZP: Opens Razorpay Native Checkout
    Customer->>RZP: Completes payment
    RZP-->>Pay: Payment success callback
    Pay->>DB: Polls authoritative confirmation (status: active)
    DB-->>Pay: Confirmed active
    Pay->>Bus: emit("SUBSCRIPTION_PURCHASED", { subscriptionId, isActive: true })

    Pay->>DHS: navigation.replace("DailyHoroscope")
    Note over Hook,Bus: Hook receives event, clears cache, re-fetches
    Hook->>DB: get_daily_rashi_insight(...)
    DB-->>Hook: { success: true, is_entitled: true, content: {...} }
    DHS-->>Customer: Automatically reveals today's full horoscope!
```

---

## 5. Purchase and Entitlement Lifecycle

### 5.1 Authoritative PostgreSQL RPC (`get_daily_rashi_insight`)
Defined in migration `055_decouple_plan_deactivation_from_entitlements.sql`:
- **Identity Isolation**: Caller is derived strictly via `auth.uid()`.
- **Admin Bypass**: If `public.is_admin(v_caller_id)`, entitlement is granted unconditionally.
- **Entitlement Logic**:
  ```sql
  SELECT s.id, s.starts_at, s.ends_at, p.name AS plan_name, p.daily_in_app_enabled
  INTO v_active_sub
  FROM public.astrology_subscriptions s
  JOIN public.astrology_subscription_plans p ON p.id = s.plan_id
  WHERE s.customer_id = v_caller_id
    AND s.status = 'active'::public.astrology_subscription_status
    AND s.starts_at <= now()
    AND s.ends_at > now()
    AND p.daily_in_app_enabled = true
  ORDER BY s.ends_at DESC
  LIMIT 1;
  ```
- **Plan Deactivation Decoupling**: If an admin sets `is_active = false` on a plan to stop new catalog sales, **existing subscribers retain reading access** until their paid `ends_at` timestamp.

### 5.2 Event Bus Synchronization (`astrologyEventBus.ts`)
The customer app uses an in-memory event bus (`astrologyEventBus`) to decouple checkout completion from screen revalidation:
- When payment confirms in `AstrologyPaymentScreen.tsx` (line 94):
  ```typescript
  astrologyEventBus.emit("SUBSCRIPTION_PURCHASED", {
    subscriptionId,
    isActive: true,
  });
  ```
- In `useDailyRashiInsight.ts` (lines 92–108), the hook subscribes to:
  - `SUBSCRIPTION_PURCHASED`
  - `SUBSCRIPTION_CANCELLED`
  - `SUBSCRIPTION_EXPIRED`
- Upon event receipt:
  1. The hook calls `dailyRashiService.clearSessionCache()`.
  2. The hook triggers `refreshDailyInsight({ force: true, revalidate: true })`.
  3. No app restart or manual pull-to-refresh is required; the UI automatically updates to the unlocked state.

---

## 6. Rashi Selection and Personalisation

### 6.1 Preferred Rashi Resolution Order
The customer's active Rashi is resolved hierarchically in `dailyRashiService.getPreferredRashi()`:

```mermaid
flowchart TD
    Start([Customer Launches Horoscope]) --> CheckAuth{Is User Authenticated?}
    CheckAuth -- Yes --> FetchProfile[Fetch profiles.preferred_rashi_id from Supabase]
    FetchProfile --> HasProfileRashi{Rashi ID found?}
    HasProfileRashi -- Yes --> WriteScoped[Cache to AsyncStorage @kashiveda_preferred_rashi_u_UID]
    WriteScoped --> ReturnRashi[Return Rashi ID]
    HasProfileRashi -- No --> CheckLocalAuth[Check AsyncStorage @kashiveda_preferred_rashi_u_UID]
    CheckLocalAuth --> HasLocalAuth{Local found?}
    HasLocalAuth -- Yes --> ReturnRashi
    HasLocalAuth -- No --> FallbackMesha[Fallback: ID 1 Mesha / Aries]

    CheckAuth -- No --> CheckGuest[Check AsyncStorage @kashiveda_preferred_rashi_guest]
    CheckGuest --> HasGuest{Guest found?}
    HasGuest -- Yes --> ReturnRashi
    HasGuest -- No --> FallbackMesha
```

### 6.2 Preference Persistence
When a customer selects a new Rashi in `RashiSelector`:
1. Optimistic client state update: `selectedRashiId` updates immediately.
2. AsyncStorage persistence: Saved instantly under user-scoped or guest storage key.
3. Database sync: If authenticated, calls PostgreSQL RPC `set_customer_preferred_rashi(p_rashi_id)`.
4. Failure resilience: Network or RPC errors during preference save are logged as non-fatal warnings; the customer's in-session selection remains functional.

---

## 7. Daily Horoscope Content Structure & Field Mapping

### 7.1 Database Schema (`public.daily_rashi_insights`) vs. Client Presentation

| Database Column | Data Type | Nullable | Source | Client Presentation Component |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `UUID` | No | PostgreSQL | Internal key |
| `insight_date` | `DATE` | No | PostgreSQL | Screen Header & Banner (`formatIndianDisplayDate`) |
| `rashi_id` | `SMALLINT` | No | PostgreSQL | `RashiSelector` active index (1–12) |
| `rashi_name` | `TEXT` | No | PostgreSQL | Card title & header (`rashi.vedicName`) |
| `language` | `VARCHAR(5)`| No | PostgreSQL | Content translation matching (`en` / `hi`) |
| `general_outlook` | `TEXT` | No | PostgreSQL | **General Cosmic Outlook Section** (Free/Preview & Paid) |
| `career_business` | `TEXT` | Yes | PostgreSQL | **Career & Profession Section** (Paid only) |
| `finance_wealth` | `TEXT` | Yes | PostgreSQL | **Wealth & Finance Section** (Paid only) |
| `love_relationships`| `TEXT` | Yes | PostgreSQL | **Love & Relationships Section** (Paid only) |
| `health_wellbeing` | `TEXT` | Yes | PostgreSQL | **Health & Vitality Section** (Paid only) |
| `auspicious_color` | `TEXT` | Yes | PostgreSQL | Auspicious Strip: `🎨 {insight.auspicious_color}` |
| `auspicious_number`| `INTEGER` | Yes | PostgreSQL | Auspicious Strip: `🔢 {insight.auspicious_number}` |
| *Derived (Client)* | `String` | No | `CANONICAL_RASHIS` | Auspicious Strip: `{elementIcon} {rashi.element}` |
| *Derived (Client)* | `String` | No | `CANONICAL_RASHIS` | Header Subtitle: `Lord: {rashi.ruler}` |
| *Derived (Client)* | `String` | No | `CANONICAL_RASHIS` | Sanskrit Badge: `॥ {rashi.sanskritName} ॥` |

> [!NOTE]
> `element` and `ruler` are **not** columns in `daily_rashi_insights`. They are statically derived from canonical Vedic astrology definitions in `src/features/astrology/types/rashi.types.ts`.

---

## 8. Missing Content, Offline and Error States

### 8.1 Scenario C: Content Not Yet Published for Today
- **Trigger**: Entitled subscriber queries today's date, but Varanasi scholars have not yet marked the daily record as `published`.
- **Authoritative RPC Response**:
  ```json
  {
    "success": true,
    "is_entitled": true,
    "content": null,
    "message": "No published daily insight found for the requested date and Rashi."
  }
  ```
- **UI Behavior**:
  - `DailyRashiInsightCard.tsx` renders an `EmptyState` component.
  - **Title**: *"No Insight for [Rashi Vedic Name] Today"*
  - **Description**: *"Today's astrological guidance for [Rashi Full Name] is currently being prepared by Vedic scholars in Varanasi. Please check back shortly."*
  - **Action**: "Check Again" button calling `refreshDailyInsight()`.
  - **Strict Policy**: **NO placeholder predictions or fake text are ever displayed.**

### 8.2 Scenario D: Offline or Network Failure
- **Two-Tier Cache Strategy**:
  1. `dailyRashiService.fetchDailyInsight` first checks `AsyncStorage` for cached content:
     `@kashiveda_daily_rashi_${userScope}_${date}_${rashiId}_${language}`
  2. If cached content exists from an earlier online session:
     - Returns cached content with `isUnverifiedOffline: true`.
     - Displays cached horoscope with an inline notice: *"Offline Mode — Subscription Unverified. Showing cached guidance."*
  3. If no cached content exists:
     - Throws network failure.
     - `DailyRashiInsightCard.tsx` renders `ErrorState`:
       - **Title**: *"Unable to Load Daily Guidance for [Rashi]"*
       - **Action**: "Retry Connection 🔄" button.

---

## 9. Proposed Dedicated Screen Architecture

```
src/features/astrology/screens/DailyHoroscopeScreen.tsx
├── ScreenWrapper (background colors, safe areas)
│   ├── AppBar
│   │   ├── Back Button (navigation.goBack)
│   │   ├── Title: "Daily Vedic Horoscope" (दैनिक राशिफल)
│   │   └── Location Badge: "वाराणसी / Varanasi"
│   └── ScrollView (pull-to-refresh enabled)
│       ├── Header Date & Muhurta Banner
│       │   ├── Today's Indian Calendar Date (e.g. "Monday, 16 November 2026")
│       │   └── Vedic Planetary Transit Subtitle
│       ├── Horizontal RashiSelector Strip (12 Canonical Rashis)
│       └── Content Area
│           ├── [Loading State]: Planetary Transit Loader
│           ├── [Entitled & Published]: Full 5-Section Horoscope
│           │   ├── Rashi Identity Header (Symbol, Sanskrit, Vedic, Western, Lord)
│           │   ├── Auspicious Attributes Strip (Color, Number, Element)
│           │   ├── 🌟 General Cosmic Outlook
│           │   ├── 💼 Career & Profession
│           │   ├── 💰 Wealth & Finance
│           │   ├── ❤️ Love & Relationships
│           │   └── 🌿 Health & Vitality
│           ├── [Unentitled State]: Dignified Paywall Preview
│           │   ├── Locked Overview Card
│           │   ├── Feature Highlights Checklist
│           │   └── "Unlock Daily Astrological Insights ✨" CTA
│           ├── [Unpublished State]: Scholars Preparation Empty State
│           └── [Offline / Error State]: Connection Retry Card
```

---

## 10. Components to Reuse, Move or Remove

### 10.1 Components to Reuse Directly
1. `useDailyRashiInsight.ts`: Complete business logic, request deduplication, IST midnight rollover, AppState foreground revalidation, and event bus subscription.
2. `RashiSelector.tsx`: Horizontal carousel rendering all 12 Rashis with Unicode symbols, Sanskrit badges, and accessibility labels.
3. `DailyRashiInsightCard.tsx`: Tested component that renders all 5 forecast categories, lucky attributes, paywall preview, and empty states.
4. `dailyRashiService.ts`: Authoritative RPC caller, caching layer, and profile preference synchronizer.
5. `CANONICAL_RASHIS` in `rashi.types.ts`: Master metadata for the 12 signs.

### 10.2 Elements to Exclude from Dedicated Daily Horoscope Screen
1. **Cosmic Planetary Wisdom Promotional Banner**: Clutters the top of the screen; not needed on a dedicated screen.
2. **Cosmic Insights Article Feed**: Articles belong in the editorial section (`AstrologyContentScreen`).
3. **Full Subscription Catalog (`AstrologyPlanCard` list)**: In-line catalog cards distract from the reading experience. Plan selection belongs in `AstrologyPlanDetailScreen` triggered via paywall CTA.
4. **Your Membership Card**: Account details belong in Profile or `AstrologySubscriptionScreen`.

---

## 11. Cosmic Insights Separation

To eliminate customer confusion between **Personal Daily Horoscopes** and **Spiritual Editorial Articles**:

| Aspect | Daily Vedic Horoscope (`DailyHoroscopeScreen`) | Cosmic Insights (`AstrologyContentScreen`) |
| :--- | :--- | :--- |
| **Primary Intent** | Daily personal guidance based on individual Janma Rashi | Educational & spiritual reading on planetary transits |
| **Cadence** | Refreshes daily at 00:00:00 IST | Published periodically by Vedic editorial team |
| **Personalisation**| Specific to one of 12 Rashis | General articles applicable to all devotees |
| **Monetisation** | Premium paid feature (unlocked by subscription) | Free & premium editorial articles |
| **Destination** | Home Card -> `DailyHoroscope` | Home / Astrology Hub -> `AstrologyContent` |

---

## 12. Hindi and English Localisation Audit

### 12.1 Critical Finding: Hardcoded Language in `useDailyRashiInsight.ts`
During code inspection of `src/features/astrology/hooks/useDailyRashiInsight.ts` (line 131), the following code was identified:

```typescript
// CURRENT DEFECT:
const requestLanguage = "en"; // Hardcoded to English!
```

**Impact**:
- Even when the user selects Hindi in the app (`useLanguage().language === "hi"`), the RPC `get_daily_rashi_insight` is always queried with `p_language = 'en'`.
- The database table `daily_rashi_insights` stores records with a composite key `(insight_date, rashi_id, language)`.
- If an admin publishes daily insights in Hindi (`language = 'hi'`), Hindi-speaking devotees **never see them** because the hook forces `'en'`.

### 12.2 Resolution Required (Future Implementation)
Update `useDailyRashiInsight.ts` to consume the active language:
```typescript
const { language } = useLanguage();
const requestLanguage = language === "hi" ? "hi" : "en";
```

### 12.3 String Catalog Alignment
In `src/shared/i18n/strings.ts`, add bilingual entries for:
- Screen title: `nav.dailyHoroscope`: `{ hi: "दैनिक राशिफल", en: "Daily Horoscope" }`
- Section titles in `DailyRashiInsightCard.tsx`:
  - General: `{ hi: "सामान्य ब्रह्मांडीय दृष्टिकोण", en: "General Cosmic Outlook" }`
  - Career: `{ hi: "व्यवसाय एवं आजीविका", en: "Career & Profession" }`
  - Wealth: `{ hi: "धन एवं समृद्धि", en: "Wealth & Finance" }`
  - Love: `{ hi: "प्रेम एवं संबंध", en: "Love & Relationships" }`
  - Health: `{ hi: "स्वास्थ्य एवं ऊर्जा", en: "Health & Vitality" }`

---

## 13. Performance and Caching

### 13.1 Cache Architecture
- **L1 In-Memory Cache**: `dailyRashiService.ts` maintains a JavaScript `Map<string, CacheEntry>` to provide sub-millisecond retrieval when swiping between already-viewed Rashis in the same session.
- **L2 Persistent Cache**: `AsyncStorage` stores insights under keys formatted as:
  `@kashiveda_daily_rashi_${userScope}_${date}_${rashiId}_${language}`
  TTL: 24 hours (with automatic eviction on date change).
- **Concurrency & Out-of-Order Protection**:
  `latestRequestIdRef` in `useDailyRashiInsight.ts` ensures that when a devotee rapidly swipes across multiple Rashis, older asynchronous network responses are discarded in favor of the latest requested Rashi.

### 13.2 IST Midnight Rollover Mechanism
- Implemented via `getMsUntilNextIndianMidnight()` in `src/shared/utils/date.ts`.
- Sets a precise timer that triggers at `00:00:05 IST`.
- When the timer fires:
  1. The session cache is invalidated.
  2. The hook triggers a fresh query for the new day's date.
  3. The devotee viewing the screen at midnight automatically transitions to the new day's forecast without needing to reload the screen.

### 13.3 App Foreground Revalidation
- `AppState.addEventListener("change", ...)` listens for app resume.
- If the app was in the background for > 15 minutes, or if the current IST calendar date changed while backgrounded, the screen silently revalidates in the background.

---

## 14. Testing Requirements

### 14.1 Existing Test Suite Status
All existing test suites pass cleanly:
- `__tests__/daily_vedic_astrology_insights.test.tsx`: **20/20 PASS**
- `__tests__/daily_horoscope_home_card.test.tsx`: **8/8 PASS**

### 14.2 Required Tests for the Dedicated Screen
When `DailyHoroscopeScreen.tsx` is implemented, the following test cases must be included in `__tests__/daily_horoscope_screen.test.tsx`:
1. **Screen Mounting**: Renders screen header, today's Indian formatted date, and all 12 Rashis in `RashiSelector`.
2. **Default Rashi Resolution**: Correctly selects the devotee's saved preferred Rashi on initial load.
3. **Subscribed Access**: Displays full 5-section content and auspicious attributes when `isEntitled = true`.
4. **Unsubscribed Paywall**: Displays locked preview card with feature checklist and subscription CTA when `isEntitled = false`.
5. **Subscription Navigation & Return**: Tapping "Unlock" opens plan detail and preserves return route to `DailyHoroscope`.
6. **Live Entitlement Refresh**: Firing `SUBSCRIPTION_PURCHASED` on `astrologyEventBus` immediately unlocks content without screen reload.
7. **Rashi Switching & Persistence**: Tapping another Rashi switches view immediately and triggers background preference sync.
8. **Missing Content Handling**: Displays Varanasi scholars empty state when content is unpublished for the date/rashi.
9. **Offline Mode**: Renders cached content with offline notice when network is unavailable.
10. **Language Switching**: Passes `"hi"` or `"en"` to `fetchDailyInsight` based on active locale.

---

## 15. Recommended Minimum Implementation Plan

To implement the dedicated Daily Horoscope screen with zero regression risk and minimal code changes, execute the following phased plan in a subsequent implementation turn:

### Phase 1: Navigation Types & Stack Setup
1. Add `DailyHoroscope: { initialRashiId?: number } | undefined;` to `CustomerStackParamList` in `src/shared/types/navigation.ts`.
2. Add `returnTo?: "DailyHoroscope" | "Astrology"` to `AstrologyPayment` route params.
3. Register `<Stack.Screen name="DailyHoroscope" component={DailyHoroscopeScreen} />` in `src/navigation/CustomerNavigator.tsx`.

### Phase 2: Dedicated Screen Implementation
1. Create `src/features/astrology/screens/DailyHoroscopeScreen.tsx`.
2. Compose existing tested components:
   - `AppBar` with Varanasi badge and back button.
   - Date & Muhurta header banner.
   - `RashiSelector` (wired to `selectRashi`).
   - `DailyRashiInsightCard` (wired to `insight`, `isEntitled`, `onSubscribePress`, `onRetry`).

### Phase 3: Home Card & Cross-Navigation Updates
1. In `src/features/astrology/components/DailyHoroscopeHomeCard.tsx`:
   Update line 46 navigation from `"Astrology"` to `"DailyHoroscope"`.
2. In `src/features/kundli/free/screens/FreeKundliResultScreen.tsx`:
   Update Janma Rashi horoscope CTA to navigate to `"DailyHoroscope"` passing `{ initialRashiId }`.
3. In `src/features/astrology/screens/AstrologyPaymentScreen.tsx`:
   Check `route.params.returnTo`: if `"DailyHoroscope"`, navigate back to `DailyHoroscope`.

### Phase 4: Localisation Defect Correction
1. In `src/features/astrology/hooks/useDailyRashiInsight.ts`:
   Replace hardcoded `const requestLanguage = "en";` with dynamic language from `useLanguage()`.

### Phase 5: Verification & Regression Testing
1. Execute unit and integration tests:
   ```bash
   npm test -- __tests__/daily_horoscope_screen.test.tsx
   npm test -- __tests__/daily_horoscope_home_card.test.tsx
   npm test -- __tests__/daily_vedic_astrology_insights.test.tsx
   ```
2. Verify zero regressions in existing booking, puja, pandit, and payment suites.

