# KASHIVEDA — ONLINE PUJA UPCOMING SESSION CARD
## UI/UX AND TECHNICAL ANALYSIS REPORT (READ-ONLY)

**Document Reference:** `KASHIVEDA_ONLINE_PUJA_HOME_CARD_ANALYSIS.md`  
**Target Feature:** Dedicated Upcoming Online Puja Session Card on Customer Home Screen  
**Platform:** React Native (Customer Mobile App) & Supabase Backend / LiveKit Cloud  
**Audit & Analysis Mode:** STRICTLY READ-ONLY (No code or database modifications)  
**Analysis Date:** 2026-11-15T13:05:00+05:30  

---

## 1. Executive Summary & Objective

Currently, when a devotee books an **Online Puja** (service mode: `'remote'`), accessing the live video sanctum requires navigating into the "Bookings" tab, locating the specific booking in the list, opening the `BookingDetails` screen, and then locating the "Join Live Stream" button. If the customer is unfamiliar with the app structure or opens the app shortly before the ritual commences, this multi-step navigation introduces friction, confusion, and anxiety.

The objective is to introduce a **prominent, automatically displayed Online Puja Upcoming Session Card** near the top of the customer's Home screen (`HomeScreen.tsx`).

### Core Requirements
1. **Immediate Context:** Clearly identify the booked Online Puja, officiating Pandit Ji, scheduled date, and time.
2. **Dynamic Countdown:** Display an active, real-time countdown ("Starts in 12 minutes", "Starting Soon", "LIVE NOW").
3. **One-Tap Join CTA:** Provide a highly visible, 48dp action button that requests the live room token and launches the `CustomerLiveSession` screen directly from the Home screen without navigating through intermediate screens.
4. **Strict Service-Mode Discrimination:** Display the live joining mechanism **strictly for Online Pujas (`service_mode = 'remote'`)**. Home Pujas (`'home'`) and Temple Pujas (`'temple'`) must never display a video stream join button.
5. **Architectural Minimalism:** Reuse existing database schemas, RPCs, Edge Functions (`live-session-token`), and LiveKit infrastructure with zero schema alterations or breaking refactors.

---

## 2. Current Home Screen Architecture

### 2.1 File Location & Component Layout
- **File Path:** `src/features/discovery/screens/HomeScreen.tsx` (1,917 lines)
- **Top-Level Hierarchy:**
  ```
  ScreenWrapper
    └── ScrollView (with RefreshControl)
          ├── [Hero Banner Container] (Background Image)
          │     ├── Transparent AppBar (Location Badge & Brand Glyph)
          │     ├── Hero Body Content (Greeting: "नमस्ते, {displayName}", Headline, 3 Trust Badges)
          │     └── Hero Floating Card (Quick Action Pills: "Book a Pooja", "Consult a Pandit" + Search Bar)
          │
          └── [Main Body Content] (styles.mainContent)
                ├── [Section] Popular Poojas (Horizontal carousel of 4 cards)
                ├── [COMPONENT 1] Sacred Confirmed Puja Card (Current ad-hoc card — Lines 630–695)
                ├── [COMPONENT 2] Today's Muhurat Card (Panchang quick view)
                ├── [COMPONENT 4] Cosmic Insights Card (Zodiac daily guidance)
                ├── [COMPONENT 6] Our Trusted Pandits (Featured pandits carousel)
                ├── [COMPONENT 3] Choose Your Sacred Mode (Home, Online, Temple cards)
                └── [COMPONENT 7] Personalized Kundli Banner Card
  ```

### 2.2 Inspection of Existing "Sacred Confirmed Puja Card" (Lines 630–695)
The existing `HomeScreen.tsx` contains an ad-hoc implementation of an upcoming booking card. Inspection reveals several critical defects:

```tsx
// HomeScreen.tsx lines 300-309
const {
  bookings: upcomingBookings,
  refresh: refreshBookings,
} = useBookingHistory("upcoming", 1);

const confirmedBooking = useMemo(() => {
  if (!upcomingBookings || upcomingBookings.length === 0) return null;
  const b = upcomingBookings[0];
  return b.status === "confirmed" || b.status === "upcoming" ? b : null;
}, [upcomingBookings]);
```

#### Identified Architecture Defects in Current Implementation:
1. **No Service Mode Filtering:** `useBookingHistory("upcoming", 1)` fetches the first booking regardless of `service_mode`. If a customer books a Home Pooja, `confirmedBooking.service_mode === "home"`. The card renders header labels "पुष्टीकृत" and "Live Darshan" on a **Home Pooja**, and renders a button labeled "Join Live Stream"!
2. **Incorrect Navigation Parameters:** On line 670, when `service_mode === "remote"`, it executes:
   ```ts
   navigation.navigate("CustomerLiveSession" as any, {
     bookingId: confirmedBooking.id,
   });
   ```
   However, `CustomerLiveSessionScreen` requires `roomName`, `token`, `serverUrl`, `pujaName`, and `panditName`. Passing only `bookingId` causes `token` and `serverUrl` to default to `""`, failing connection immediately!
3. **Invalid Route Name Fallback:** On line 674, for non-remote bookings, it navigates to `"BookingDetails"` (with an `s`), whereas `CustomerStackParamList` and `CustomerNavigator.tsx` define the route as `"BookingDetail"` (singular).
4. **Wrong Sort Order (`created_at` vs. `scheduled_start_at`):** `bookingService.fetchCustomerBookings` orders by `created_at DESC` (order of purchase), not `scheduled_start_at ASC` (order of ritual schedule). If a user books Ritual A for tomorrow and then books Ritual B for next month, Ritual B is returned at index 0!
5. **No Live Countdown:** The card only displays static formatted time (e.g. "06:30 PM"). There is no real-time countdown or join-window gating.
6. **Sub-Optimal Placement:** The card is placed **below** the "Popular Poojas" horizontal scroll (lines 574–629), forcing customers to scroll down before seeing their upcoming ritual.

---

## 3. Existing Online Puja Booking & Joining Flow

### 3.1 End-to-End Flow Trace

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Devotee (App)
    participant Home as HomeScreen
    participant Details as BookingDetails
    participant Service as bookingService
    participant Edge as Edge Function (live-session-token)
    participant LK as LiveKit Cloud
    participant Room as CustomerLiveSession

    Note over Customer, Room: 1. Booking & Confirmation
    Customer->>Details: Completes Advance Payment
    Details-->>Customer: Booking Confirmed (service_mode = 'remote')

    Note over Customer, Room: 2. Scheduled Time Approaches
    Customer->>Home: Opens KashiVeda App
    Home->>Service: fetchNearestUpcomingOnlinePuja()
    Service-->>Home: Nearest remote booking (scheduled_start_at, pandit, puja)
    Home->>Home: Calculate Countdown & Join Window

    alt Window Not Open (now < scheduled_start_at - 15m)
        Home->>Home: Render "Upcoming" Card with Countdown (Join Button Disabled / "View Details")
    else Window Open (scheduled_start_at - 15m <= now <= scheduled_end_at + 30m)
        Home->>Home: Render "Starting Soon" / "LIVE NOW" Card + Active [ JOIN PUJA ] Button
        Customer->>Home: Taps [ JOIN PUJA ]
        Home->>Service: requestLiveSessionToken(booking.id)
        Service->>Edge: POST /live-session-token (Bearer JWT, booking_id)
        Edge->>Edge: Verify RLS + Balance Gate + Time Window
        Edge->>LK: Mint HS256 LiveKit Access Token
        Edge-->>Service: { token, server_url, room_name, participant_identity }
        Service-->>Home: LiveSessionCredentials
        Home->>Room: navigate("CustomerLiveSession", credentials)
        Room->>LK: connect(server_url, token)
        LK-->>Room: Connected! Stream Pandit Video
    end
```

### 3.2 Service Mode Distinction in the Database
- **Home Puja:** `service_mode = 'home'`. Performed at devotee's residence. Address stored in `booking_service_locations`.
- **Temple Puja:** `service_mode = 'temple'`. Performed at sanctum sanctorum. Temple reference in `booking_service_locations.temple_id`.
- **Online Puja:** `service_mode = 'remote'`. Performed via live video stream. Linked to `public.live_sessions` (room name: `room_${booking.id}`).

---

## 4. Joining Button Availability & Timing Rules

The timing rules and security gates are authoritatively enforced by the Supabase Edge Function `live-session-token` (`supabase/functions/live-session-token/index.ts`). The Home screen card must align with these rules:

| Lifecycle Phase | Time Relative to `scheduled_start_at` | Card Status Pill | Countdown Indicator | Join Button State & Action |
| :--- | :--- | :---: | :--- | :--- |
| **1. Far Advance** | $> 24 \text{ hours}$ before start | `Upcoming` (Teal/Neutral) | "Starts in X days" / "Tomorrow, 06:30 PM" | **Inactive / Secondary:** Label: `View Details`<br>Navigates to `BookingDetail`. |
| **2. Approaching** | $15\text{m} < \text{Time Remaining} \le 24\text{h}$ | `Upcoming` (Teal/Neutral) | "Starts in 2 hours 15 mins" (Hourly/Minute countdown) | **Inactive / Scheduled:** Label: `Opens 15m before start`<br>Subtext: "Room opens at HH:MM". Tapping navigates to `BookingDetail`. |
| **3. Starting Soon (Window Open)** | $0 \le \text{Time Remaining} \le 15\text{ mins}$ | `Starting Soon` (Amber/Pulsing) | "Starts in 8 mins 42 secs" (Real-time second countdown) | **ACTIVE & PROMINENT:** Label: `JOIN PUJA` (Brand Primary)<br>Calls `requestLiveSessionToken()`, connects directly to `CustomerLiveSession`. |
| **4. Live / In Progress** | $0 \le \text{Elapsed} \le \text{Duration} + 30\text{m}$ | `LIVE NOW` (Vermilion Red/Radar) | "Ritual in progress" / "Started 10 mins ago" | **ACTIVE & HIGHLY PROMINENT:** Label: `JOIN LIVE PUJA` (Pulsing Red)<br>Calls `requestLiveSessionToken()`, connects directly to live stream. |
| **5. Session Expired / Completed** | $> 30\text{ mins}$ after `scheduled_end_at` OR `status = 'completed'` | *Hidden* | *N/A* | **Card Automatically Disappears** from Home screen; accessible in Bookings history tab. |

### Balance Gate Enforcement (Financial Clearance)
As audited in `live-session-token/index.ts` (lines 406–471), if a customer has an unpaid balance on the booking (`outstanding_balance > 0`), the Edge Function returns **HTTP 403**:
`"Outstanding balance of ₹... must be settled before joining the Live Video Sanctum."`

**Card Handling:** If `balance_amount > 0` and is unpaid, the card button dynamically renders:  
`[ Pay Balance to Join · ₹{balance_amount} ]` $\longrightarrow$ Tapping navigates to `BookingPayment` to settle the obligation. Once confirmed, the button instantly unlocks to `[ JOIN PUJA ]`.

---

## 5. Recommended Card Placement on Home Screen

### Placement Recommendation
**Immediately below the Hero Floating Action & Search Card (`heroFloatingCard`) and immediately ABOVE the "Popular Poojas" Section (`popularPoojasSection`).**

```
┌─────────────────────────────────────────────────────────┐
│ AppBar (Location Badge: 📍 Rohini, Delhi | Brand Glyph) │
├─────────────────────────────────────────────────────────┤
│ Hero Banner: "Bring the Divine Grace of Kashi..."       │
│ Floating Card: [Book a Pooja] [Consult Pandit] [Search] │
├─────────────────────────────────────────────────────────┤
│ ★ PROPOSED ONLINE PUJA UPCOMING SESSION CARD ★          │
│ (Displayed prominently at the very top of Main Content) │
├─────────────────────────────────────────────────────────┤
│ Popular Poojas Section (Horizontal Carousel)            │
├─────────────────────────────────────────────────────────┤
│ Today's Muhurat Card (Panchang)                         │
├─────────────────────────────────────────────────────────┤
│ Cosmic Insights / Our Trusted Pandits / Sacred Modes    │
└─────────────────────────────────────────────────────────┘
```

### Why This is the Superior Position
1. **Immediate In-Viewport Visibility:** Devotees opening the app 5 or 10 minutes before their scheduled puja see their ritual immediately without scrolling past unrelated carousels.
2. **Zero Screen Clutter When Inactive:** When no active Online Puja is scheduled, the card renders `null` (collapses to height 0), leaving the standard Home screen layout untouched.
3. **Respects User Mental Model:** Time-sensitive, scheduled obligations take visual precedence over discovery and browsing carousels.

---

## 6. Proposed Card UI/UX Design Specification

```
┌──────────────────────────────────────────────────────────────────┐
│  📹 ONLINE PUJA • लाइव पूजा                 [ 🔴 LIVE NOW / SOON ]│
│                                                                  │
│  Maha Rudrabhishek Puja                                          │
│  महा रुद्राभिषेक पूजा                                            │
│                                                                  │
│  📅 Today, 06:30 PM • 45 Mins                                    │
│  🕉️ Officiating Priest: Pt. Ramesh Shastri                        │
│                                                                  │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  ⏳ Starts in: 08 mins 24 secs                             │  │
│  └────────────────────────────────────────────────────────────┘  │
│                                                                  │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │             [ 🔴 JOIN LIVE PUJA / पूजा में जुड़ें ]        │  │
│  └────────────────────────────────────────────────────────────┘  │
│   (Room opens 15m prior to start • Tap for sanctum details)      │
└──────────────────────────────────────────────────────────────────┘
```

### Visual Specifications
- **Container:** `VCard` elevation 2, subtle golden-amber border (`#F59E0B20` or `#D9770630`), soft sacred background (`#FFFDF9` in light mode).
- **Typography:**
  - Header Tag: `VText variant="labelSmall"` (`#B45309`, 600 weight).
  - Puja Title: `VText variant="titleLarge"` (`SERIF_FONT`, 700 weight, `#1F2937`).
  - Meta Row: `VText variant="bodySmall"` (`#4B5563`).
- **Countdown Banner:** Subtle parchment container (`#FEF3C7` / `#78350F`) with mono-spaced numeric display.
- **Join Button (`VButton` / `TouchableOpacity`):**
  - Height: 48dp (WCAG 2.1 AA touch target compliant).
  - Background: Brand Sacred Amber (`#D97706`) transitioning to Crimson (`#DC2626`) during `LIVE NOW`.
  - Icon: `Ionicons name="videocam"` or `"play-circle"`.
  - Label: "JOIN PUJA" / "पूजा में जुड़ें" (Devanagari bilingual support).
  - Loading State: Integrated `ActivityIndicator` when fetching credentials.

---

## 7. Multiple Upcoming Bookings Behaviour

A customer may have multiple bookings across different service modes. The system must handle all combinations deterministically:

| Customer Booking Scenario | Home Screen Presentation & Logic |
| :--- | :--- |
| **1. Exactly One Upcoming Online Puja** | Displays the prominent Online Puja Session Card with countdown and join CTA. |
| **2. Multiple Upcoming Online Pujas ($N \ge 2$)** | **Prioritize by `scheduled_start_at ASC`:**<br>1. The card displays the **nearest** eligible Online Puja.<br>2. A subtle footer pill indicates: `"+1 more online ritual scheduled • View All"`.<br>3. Tapping the footer navigates to `BookingsScreen` (Upcoming tab). |
| **3. Online Puja AND Home Puja** | The Online Puja is featured in the Online Puja card.<br>Home Puja bookings are managed in the Bookings tab and **never** show a video join button. |
| **4. Only Home/Temple Pujas (No Online Puja)** | The Online Puja card renders `null`. (Optionally, a standard compact booking reminder card with "View Details" can be shown). |
| **5. Rescheduled Online Puja** | When rescheduled via `request_booking_reschedule`, `scheduled_start_at` updates authoritatively in the database. The card automatically recalculates countdown and join window. |
| **6. Cancelled Online Puja** | `bookings.status = 'cancelled'`. Excluded from query; card disappears immediately. |
| **7. Completed Online Puja** | `bookings.status = 'completed'` or `actual_ended_at` passed. Card disappears immediately; available in Bookings history. |

---

## 8. Database & Backend Query Architecture

### 8.1 Dedicated Query Specification
To prevent the flaws of `useBookingHistory("upcoming", 1)`, the Home Screen should use a dedicated, lightweight query:

```sql
-- Authoritative Query for Nearest Eligible Upcoming Online Puja
SELECT 
    b.id,
    b.booking_number,
    b.customer_id,
    b.pandit_id,
    b.puja_service_id,
    b.service_mode,
    b.status,
    b.scheduled_start_at,
    b.scheduled_end_at,
    b.balance_amount,
    b.total_amount,
    ps.name AS puja_name,
    ps.description AS puja_description,
    prof.display_name AS pandit_name,
    prof.avatar_url AS pandit_avatar_url,
    ls.id AS live_session_id,
    ls.status AS live_session_status
FROM public.bookings b
JOIN public.puja_services ps ON ps.id = b.puja_service_id
LEFT JOIN public.pandit_profiles pp ON pp.id = b.pandit_id
LEFT JOIN public.profiles prof ON prof.id = pp.user_id
LEFT JOIN public.live_sessions ls ON ls.booking_id = b.id
WHERE b.customer_id = auth.uid()
  AND b.service_mode = 'remote'
  AND b.status IN ('confirmed', 'upcoming', 'in_progress')
  AND b.scheduled_end_at >= (now() - interval '30 minutes')
ORDER BY b.scheduled_start_at ASC
LIMIT 2;
```

### 8.2 Database Performance & Index Verification
- The query utilizes existing indexes verified in Migration 006 and 017:
  - `idx_bookings_customer_id` on `bookings(customer_id)`
  - `idx_bookings_scheduled_start` on `bookings(scheduled_start_at)`
  - `idx_bookings_status` on `bookings(status)`
- Query execution is sub-millisecond and protected by Supabase Row Level Security (RLS). Devotees can never query or join another devotee's booking.

---

## 9. Real-Time & Automatic Update Mechanism

### 9.1 Evaluation of State Management Options
- **TanStack Query / Redux:** Not present in `package.json`. Introducing them would violate the project's minimalism rule.
- **Supabase Realtime Postgres Changes:** Per Migration `015_realtime_setup.sql`, `public.bookings` and `public.live_sessions` are **intentionally excluded** from Postgres Changes to prevent excessive connection churn.
- **Recommended Native Architecture:**
  1. **Focus Revalidation (`useFocusEffect`):** Automatically refetches the nearest online booking whenever the customer returns to the Home screen (e.g. after booking, paying, or navigating).
  2. **Pull-to-Refresh:** Integrated into `HomeScreen`'s `RefreshControl` (`handleRefresh`).
  3. **Local Interval Countdown Hook (`useCountdown`):**
     - Runs a local `setInterval` ticking every 1,000ms.
     - Calculates `timeRemainingMs = startMs - Date.now()`.
     - Automatically transitions card state: `Upcoming` $\longrightarrow$ `Starting Soon` $\longrightarrow$ `LIVE NOW` without network calls.
  4. **Window-Boundary Auto-Sync:** When the timer hits $T-15\text{m}$ (join window open) or $T+0$ (start time), a background revalidation fetches updated session status from the backend.

---

## 10. Comprehensive Edge-Case Analysis

| Edge Case Scenario | Expected System Behaviour & Guard |
| :--- | :--- |
| **1. Customer books 5 minutes before scheduled start** | Booking confirmed. Card immediately renders in `Starting Soon` state. Because $now \ge startMs - 15m$, the `[ JOIN PUJA ]` button is **active immediately**. |
| **2. Customer opens app after scheduled start** | Card displays `LIVE NOW` with pulsing vermilion badge. The join button is active. Token generation succeeds because $now \le endMs + 30m$. Devotee enters the active ritual. |
| **3. Pandit has not joined yet** | Devotee enters the room. `CustomerLiveSessionScreen` detects no remote video and renders the spiritual waiting screen: *"Waiting for Pandit Ji to join... Pt. Ramesh Shastri will appear here as soon as they enter the Sanctum."* |
| **4. Pandit joins before customer** | Pandit's camera track is already publishing. When devotee taps `[ JOIN PUJA ]`, `LiveKitVideoView` immediately mounts and displays Pandit Ji's live stream. |
| **5. Devotee loses internet connectivity** | Countdown timer runs locally without network. If network fails during live stream, LiveKit client automatically triggers WebRTC reconnection. If disconnected, screen displays "Connection Interrupted" with a "Retry Connection" button. |
| **6. Session token expires** | Token TTL is minted as $\min(scheduled\_end\_at + 30m, now + 4h)$. If a user reconnects after brief interruption, `requestLiveSessionToken` mints a fresh token. If past the 30m post-session window, Edge Function returns HTTP 400. |
| **7. Booking rescheduled while Home screen is open** | Re-focusing or refreshing the Home screen updates `scheduled_start_at`. The countdown and join window automatically re-anchor to the new timestamp. |
| **8. Booking cancelled** | Booking status changes to `cancelled`. Query excludes cancelled bookings; card immediately collapses. |
| **9. Session ends earlier or later than scheduled** | - **Early Completion:** Pandit calls `mark_booking_completed()`. `booking.status` becomes `completed`. Card collapses on next focus/refresh.<br>- **Late Running:** Window explicitly allows joining up to **30 minutes after scheduled end**, ensuring ongoing rituals are not cut off. |
| **10. Devotee logs in on a second device** | Supabase auth resolves customer identity (`customer_${authUserId}`). Second device fetches the same booking and can join the live room seamlessly. |

---

## 11. Implementation Roadmap & Affected Files

When authorized to implement, the changes are minimal, isolated, and strictly follow existing project architecture:

### Files to Create / Modify

1. **`src/features/booking/hooks/useUpcomingOnlinePuja.ts` (NEW HOOK)**
   - Encapsulates fetching the nearest eligible `service_mode = 'remote'` booking.
   - Manages local 1-second interval countdown and lifecycle state (`upcoming`, `starting_soon`, `live`, `expired`).
   - Revalidates on focus (`useFocusEffect`).

2. **`src/shared/components/spiritual/OnlinePujaUpcomingCard.tsx` (NEW COMPONENT)**
   - Renders the visually prominent card with Vedic aesthetic, LiveStatusPill, countdown, Pandit details, and 48dp action button.
   - Reuses `VCard`, `VText`, `VButton`, and theme tokens.
   - Encapsulates `handleJoinLive()`: requests token via `bookingService.requestLiveSessionToken()`, handles balance gate, and navigates to `CustomerLiveSession`.

3. **`src/features/discovery/screens/HomeScreen.tsx` (MODIFICATION)**
   - Import `OnlinePujaUpcomingCard`.
   - Place card directly above `popularPoojasSection` (line 573).
   - Remove the old flawed ad-hoc card (lines 630–695).

---

## 12. Implementation Risks & Dependencies

| Risk Item | Impact | Mitigation Strategy |
| :--- | :---: | :--- |
| **LiveKit Secret Provisioning** | Medium | Verify that `LIVEKIT_SERVER_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` are configured in Supabase Edge Function secrets. |
| **Device Clock Skew** | Low | If a devotee's device clock is skewed by a few minutes, clamp countdown values (`Math.max(0, ...)`). The server remains authoritative for token minting. |
| **Battery / CPU Consumption** | Low | Ensure the 1-second countdown timer runs **only** when an online puja is within 24 hours and pauses when the Home screen is unfocused. |
| **Balance Obligation Confusion** | Low | If an outstanding balance exists, clearly label the button `Pay Balance to Join` rather than showing a generic disabled state. |

---

## 13. Conclusion & Recommendation

The proposed Online Puja Upcoming Session Card solves a genuine usability bottleneck for devotees attending online Vedic rituals. The existing backend infrastructure (Supabase Edge Function `live-session-token`, LiveKit WebRTC client, and database RPCs) already provides **100% of the required capabilities**.

By introducing a dedicated `OnlinePujaUpcomingCard` positioned immediately below the Home screen greeting and above the discovery carousels, devotees will experience a frictionless, one-tap entry into their sacred rituals.

**This analysis is complete. No code has been modified. Awaiting authorization to begin implementation.**

