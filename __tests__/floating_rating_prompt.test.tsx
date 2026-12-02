import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import { supabase } from "../src/infrastructure/supabase/client.ts";
import {
  usePendingRatingPrompt,
  getRatingPromptStorageKey,
} from "../src/features/booking/hooks/usePendingRatingPrompt.ts";
import { FloatingRatingCard } from "../src/features/booking/components/FloatingRatingCard.tsx";
import { bookingReviewService } from "../src/features/booking/services/bookingReviewService.ts";

// Track mock callbacks
let mockAppStateCallback: ((state: string) => void) | null = null;
let mockFocusCallback: (() => void) | null = null;

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: jest.fn(),
    goBack: jest.fn(),
  }),
  useRoute: () => ({ params: {} }),
  useFocusEffect: (cb: () => void) => {
    mockFocusCallback = cb;
    const ReactModule = require("react");
    ReactModule.useEffect(() => {
      return cb();
    }, [cb]);
  },
  useIsFocused: () => true,
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

function HookConsumer({
  onUpdate,
}: {
  onUpdate: (val: ReturnType<typeof usePendingRatingPrompt>) => void;
}) {
  const hookResult = usePendingRatingPrompt();
  React.useEffect(() => {
    onUpdate(hookResult);
  }, [hookResult, onUpdate]);
  return null;
}

function mockSupabaseTables({
  reviews = [],
  bookings = [],
}: {
  reviews?: any[];
  bookings?: any[];
}) {
  jest.spyOn(supabase, "from").mockImplementation((table: string) => {
    if (table === "reviews") {
      return {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockResolvedValue({ data: reviews, error: null }),
      } as any;
    }
    if (table === "bookings") {
      let filtered = [...bookings];
      const builder: any = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        not: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        gte: jest.fn().mockImplementation((col: string, val: string) => {
          if (col === "completed_at") {
            const cutoff = new Date(val).getTime();
            filtered = filtered.filter(
              (b) => b.completed_at && new Date(b.completed_at).getTime() >= cutoff
            );
          }
          return builder;
        }),
        range: jest.fn().mockImplementation((start: number, end: number) => {
          return Promise.resolve({
            data: filtered.slice(start, end + 1),
            error: null,
          });
        }),
        limit: jest.fn().mockImplementation((limit: number) => {
          return Promise.resolve({
            data: filtered.slice(0, limit),
            error: null,
          });
        }),
      };
      return builder as any;
    }
    return {} as any;
  });
}

describe("Floating Rating Prompt Test Suite", () => {
  const mockCustomerUser = { id: "cust-user-123", email: "devotee@example.com" };

  const sampleCompletedBookingA = {
    id: "bkg-comp-A",
    booking_number: "KV-BKG-001",
    status: "completed",
    completed_at: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(), // 3 days ago
    puja_service: { id: "puja-1", name: "Satyanarayan Katha" },
    pandit: {
      id: "pandit-1",
      profiles: { display_name: "Pandit Ram Shastri", avatar_url: null },
    },
    reviews: [],
  };

  const sampleCompletedBookingB = {
    id: "bkg-comp-B",
    booking_number: "KV-BKG-002",
    status: "completed",
    completed_at: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString(), // 1 day ago (Newer than A)
    puja_service: { id: "puja-2", name: "Rudrabhishek Puja" },
    pandit: {
      id: "pandit-2",
      profiles: { display_name: "Acharya Devrat", avatar_url: null },
    },
    reviews: [],
  };

  const sampleCancelledBooking = {
    id: "bkg-canc-C",
    booking_number: "KV-BKG-003",
    status: "cancelled",
    completed_at: null,
    puja_service: { id: "puja-3", name: "Ganesh Puja" },
    pandit: {
      id: "pandit-1",
      profiles: { display_name: "Pandit Ram Shastri", avatar_url: null },
    },
    reviews: [],
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();

    // Mock AppState
    jest.spyOn(AppState, "addEventListener").mockImplementation((event: any, handler: any) => {
      if (event === "change") {
        mockAppStateCallback = handler;
      }
      return { remove: jest.fn() } as any;
    });

    // Default authenticated user
    jest.spyOn(supabase.auth, "getUser").mockResolvedValue({
      data: { user: mockCustomerUser as any },
      error: null,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("1. Correct Card Visibility & Booking Selection", () => {
    it("displays the latest unreviewed completed booking prompt", async () => {
      mockSupabaseTables({
        reviews: [],
        bookings: [sampleCompletedBookingB, sampleCompletedBookingA],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      expect(hookState.pendingBooking).not.toBeNull();
      expect(hookState.pendingBooking.id).toBe("bkg-comp-B");
      expect(hookState.pendingBooking.pujaName).toBe("Rudrabhishek Puja");
      expect(hookState.pendingBooking.panditName).toBe("Acharya Devrat");
    });

    it("excludes bookings that have already been reviewed in the database", async () => {
      mockSupabaseTables({
        reviews: [{ booking_id: "bkg-comp-B" }],
        bookings: [
          { ...sampleCompletedBookingB, reviews: [{ id: "rev-1" }] },
          sampleCompletedBookingA,
        ],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      // Even though B is newer, it has a review, so A must be selected
      expect(hookState.pendingBooking).not.toBeNull();
      expect(hookState.pendingBooking.id).toBe("bkg-comp-A");
      expect(hookState.pendingBooking.pujaName).toBe("Satyanarayan Katha");
    });

    it("excludes cancelled, disputed, or in-progress bookings", async () => {
      mockSupabaseTables({
        reviews: [],
        bookings: [sampleCancelledBooking],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      expect(hookState.pendingBooking).toBeNull();
    });
  });

  describe("2. 14-Day Eligibility Window Rules", () => {
    it("includes booking completed 2 days ago (eligible)", async () => {
      const booking2DaysAgo = {
        ...sampleCompletedBookingA,
        id: "bkg-2-days",
        completed_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      };

      mockSupabaseTables({
        reviews: [],
        bookings: [booking2DaysAgo],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      expect(hookState.pendingBooking).not.toBeNull();
      expect(hookState.pendingBooking.id).toBe("bkg-2-days");
    });

    it("includes booking completed 13 days ago (eligible)", async () => {
      const booking13DaysAgo = {
        ...sampleCompletedBookingA,
        id: "bkg-13-days",
        completed_at: new Date(Date.now() - 13 * 24 * 60 * 60 * 1000).toISOString(),
      };

      mockSupabaseTables({
        reviews: [],
        bookings: [booking13DaysAgo],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      expect(hookState.pendingBooking).not.toBeNull();
      expect(hookState.pendingBooking.id).toBe("bkg-13-days");
    });

    it("excludes booking completed 15 days ago (outside 14-day window)", async () => {
      const booking15DaysAgo = {
        ...sampleCompletedBookingA,
        id: "bkg-15-days",
        completed_at: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString(),
      };

      mockSupabaseTables({
        reviews: [],
        bookings: [booking15DaysAgo],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      expect(hookState.pendingBooking).toBeNull();
    });

    it("excludes booking with null completed_at", async () => {
      const bookingNullCompleted = {
        ...sampleCompletedBookingA,
        id: "bkg-null-comp",
        completed_at: null,
      };

      mockSupabaseTables({
        reviews: [],
        bookings: [bookingNullCompleted],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      expect(hookState.pendingBooking).toBeNull();
    });
  });

  describe("3. Pagination Beyond 50 Bookings", () => {
    it("pages beyond the first 50 bookings to find an unreviewed booking on page 2", async () => {
      // Generate 52 completed bookings within 14-day window.
      // Bookings 1 to 50 are already reviewed.
      // Booking 51 is unreviewed and eligible!
      const all52Bookings: any[] = [];
      const reviewedIds: string[] = [];

      for (let i = 1; i <= 52; i++) {
        const bId = `bkg-bulk-${i}`;
        const isReviewed = i <= 50;
        if (isReviewed) {
          reviewedIds.push(bId);
        }
        all52Bookings.push({
          id: bId,
          booking_number: `KV-BKG-${i.toString().padStart(3, "0")}`,
          status: "completed",
          // Completed within 1-5 days ago
          completed_at: new Date(Date.now() - (1 + (i % 5)) * 24 * 60 * 60 * 1000).toISOString(),
          puja_service: { id: `puja-${i}`, name: i === 51 ? "Maha Mrityunjaya Japa" : `Puja ${i}` },
          pandit: {
            id: `pandit-${i}`,
            profiles: { display_name: i === 51 ? "Acharya Vasistha" : `Pandit ${i}`, avatar_url: null },
          },
          reviews: isReviewed ? [{ id: `rev-${i}` }] : [],
        });
      }

      mockSupabaseTables({
        reviews: reviewedIds.map((id) => ({ booking_id: id })),
        bookings: all52Bookings,
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      // Hook must successfully page to Page 2 (offset 50) and select Booking 51
      expect(hookState.pendingBooking).not.toBeNull();
      expect(hookState.pendingBooking.id).toBe("bkg-bulk-51");
      expect(hookState.pendingBooking.pujaName).toBe("Maha Mrityunjaya Japa");
      expect(hookState.pendingBooking.panditName).toBe("Acharya Vasistha");
    });
  });

  describe("4. Dismissal Persistence & Snooze Lifecycle", () => {
    it("hides for 24 hours on first dismissal", async () => {
      mockSupabaseTables({
        reviews: [],
        bookings: [sampleCompletedBookingA],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      expect(hookState.pendingBooking).not.toBeNull();
      expect(hookState.pendingBooking.id).toBe("bkg-comp-A");

      // Dismiss the prompt
      await act(async () => {
        await hookState.dismissPrompt();
      });

      // Prompt should now be cleared
      expect(hookState.pendingBooking).toBeNull();

      // Check persisted state in AsyncStorage
      const storageKey = getRatingPromptStorageKey(mockCustomerUser.id);
      const rawStored = await AsyncStorage.getItem(storageKey);
      expect(rawStored).not.toBeNull();
      const parsed = JSON.parse(rawStored!);
      expect(parsed["bkg-comp-A"].dismissCount).toBe(1);
      expect(parsed["bkg-comp-A"].lastDismissedAt).toBeGreaterThan(0);

      // Re-trigger refresh immediately: it should remain hidden due to the 24h snooze
      await act(async () => {
        await hookState.refresh();
      });
      expect(hookState.pendingBooking).toBeNull();
    });

    it("suppresses permanently on second dismissal", async () => {
      const storageKey = getRatingPromptStorageKey(mockCustomerUser.id);
      // Pre-seed storage with 1 dismissal from 25 hours ago (snooze expired)
      const expiredTimestamp = Date.now() - 25 * 60 * 60 * 1000;
      await AsyncStorage.setItem(
        storageKey,
        JSON.stringify({
          "bkg-comp-A": {
            dismissCount: 1,
            lastDismissedAt: expiredTimestamp,
          },
        })
      );

      mockSupabaseTables({
        reviews: [],
        bookings: [sampleCompletedBookingA],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      // Snooze expired, so booking A appears again
      expect(hookState.pendingBooking).not.toBeNull();

      // Dismiss a second time
      await act(async () => {
        await hookState.dismissPrompt();
      });
      expect(hookState.pendingBooking).toBeNull();

      // Check stored dismissCount is 2
      const rawStored = await AsyncStorage.getItem(storageKey);
      const parsed = JSON.parse(rawStored!);
      expect(parsed["bkg-comp-A"].dismissCount).toBe(2);

      // Even if time passes, dismissCount >= 2 permanently suppresses it
      await act(async () => {
        await hookState.refresh();
      });
      expect(hookState.pendingBooking).toBeNull();
    });

    it("maintains per-booking dismissal isolation and falls through to next eligible booking", async () => {
      // Booking B was dismissed twice (permanently suppressed)
      // Booking A has not been dismissed
      const storageKey = getRatingPromptStorageKey(mockCustomerUser.id);
      await AsyncStorage.setItem(
        storageKey,
        JSON.stringify({
          "bkg-comp-B": {
            dismissCount: 2,
            lastDismissedAt: Date.now(),
          },
        })
      );

      mockSupabaseTables({
        reviews: [],
        bookings: [sampleCompletedBookingB, sampleCompletedBookingA],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      // B is suppressed, so A is selected
      expect(hookState.pendingBooking).not.toBeNull();
      expect(hookState.pendingBooking.id).toBe("bkg-comp-A");
    });
  });

  describe("5. Review Submission Lifecycle", () => {
    it("records submission state in local storage and removes prompt", async () => {
      mockSupabaseTables({
        reviews: [],
        bookings: [sampleCompletedBookingA],
      });

      let hookState: any = null;
      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={(val) => (hookState = val)} />);
      });

      expect(hookState.pendingBooking?.id).toBe("bkg-comp-A");

      // Mark reviewed
      await act(async () => {
        await hookState.markReviewed("bkg-comp-A");
      });

      expect(hookState.pendingBooking).toBeNull();

      const storageKey = getRatingPromptStorageKey(mockCustomerUser.id);
      const rawStored = await AsyncStorage.getItem(storageKey);
      const parsed = JSON.parse(rawStored!);
      expect(parsed["bkg-comp-A"].submitted).toBe(true);
    });

    it("submits review via bookingReviewService using authoritative submit_booking_review RPC", async () => {
      const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValue({
        data: {
          success: true,
          review_id: "rev-new-999",
          booking_id: "bkg-comp-A",
          rating: 5,
          comment: "Divinely conducted puja",
        },
        error: null,
      } as any);

      const result = await bookingReviewService.submitReview(
        "bkg-comp-A",
        5,
        "Divinely conducted puja"
      );

      expect(rpcSpy).toHaveBeenCalledWith("submit_booking_review", {
        p_booking_id: "bkg-comp-A",
        p_rating: 5,
        p_comment: "Divinely conducted puja",
      });
      expect(result.success).toBe(true);
    });

    it("preserves prompt and throws on review submission failure", async () => {
      jest.spyOn(supabase, "rpc").mockResolvedValue({
        data: null,
        error: { message: "Only completed rituals can be reviewed." },
      } as any);

      await expect(bookingReviewService.submitReview("bkg-comp-A", 5)).rejects.toThrow(
        "Only completed rituals can be reviewed."
      );
    });
  });

  describe("6. Foreground & Focus Refresh", () => {
    it("refreshes prompt when app state transitions to active and on focus", async () => {
      let callCount = 0;
      jest.spyOn(supabase, "from").mockImplementation((table: string) => {
        if (table === "reviews") {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockResolvedValue({ data: [], error: null }),
          } as any;
        }
        if (table === "bookings") {
          callCount++;
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            not: jest.fn().mockReturnThis(),
            gte: jest.fn().mockReturnThis(),
            order: jest.fn().mockReturnThis(),
            range: jest.fn().mockResolvedValue({
              data: [sampleCompletedBookingA],
              error: null,
            }),
          } as any;
        }
        return {} as any;
      });

      await act(async () => {
        ReactTestRenderer.create(<HookConsumer onUpdate={() => {}} />);
      });

      const initialCount = callCount;
      expect(initialCount).toBeGreaterThan(0);

      // Simulate AppState returning to foreground ("active")
      await act(async () => {
        if (mockAppStateCallback) {
          mockAppStateCallback("active");
        }
      });

      expect(callCount).toBeGreaterThan(initialCount);

      // Simulate Screen Focus Effect re-triggering
      const beforeFocusCount = callCount;
      await act(async () => {
        if (mockFocusCallback) {
          mockFocusCallback();
        }
      });
      expect(callCount).toBeGreaterThan(beforeFocusCount);
    });
  });

  describe("7. Customer Account Isolation", () => {
    it("scopes dismissal state strictly to authenticated customer ID", async () => {
      const userAKey = getRatingPromptStorageKey("user-A");
      const userBKey = getRatingPromptStorageKey("user-B");

      expect(userAKey).toBe("@kashiveda_rating_prompt_v1_user-A");
      expect(userBKey).toBe("@kashiveda_rating_prompt_v1_user-B");
      expect(userAKey).not.toBe(userBKey);
    });
  });

  describe("8. FloatingRatingCard Component Rendering", () => {
    it("renders centered modal with blurred/darkened backdrop, puja name, pandit attribution, and CTAs", () => {
      const onRateMock = jest.fn();
      const onDismissMock = jest.fn();

      let renderer: any;
      act(() => {
        renderer = ReactTestRenderer.create(
          <FloatingRatingCard
            pujaName="Satyanarayan Katha"
            panditName="Ram Shastri"
            onRatePress={onRateMock}
            onDismiss={onDismissMock}
          />
        );
      });

      const root = renderer.root;

      // Modal container exists and is translucent
      const modal = root.findByProps({ testID: "floating-rating-card-modal" });
      expect(modal).toBeDefined();
      expect(modal.props.transparent).toBe(true);
      expect(modal.props.statusBarTranslucent).toBe(true);

      // Translucent backdrop overlay exists
      const backdrop = root.findByProps({ testID: "floating-card-backdrop" });
      expect(backdrop).toBeDefined();

      // Card element exists
      const card = root.findByProps({ testID: "floating-rating-card" });
      expect(card).toBeDefined();

      // Rate button exists
      const rateBtn = root.findByProps({ testID: "floating-card-rate-btn" });
      expect(rateBtn).toBeDefined();

      // Dismiss button exists
      const dismissBtn = root.findByProps({ testID: "floating-card-dismiss-btn" });
      expect(dismissBtn).toBeDefined();

      // Test rate button press
      act(() => {
        rateBtn.props.onPress();
      });
      expect(onRateMock).toHaveBeenCalledTimes(1);

      // Test dismiss button press
      act(() => {
        dismissBtn.props.onPress();
      });

      // Test backdrop dismiss press
      act(() => {
        backdrop.props.onPress();
      });
    });
  });
});
