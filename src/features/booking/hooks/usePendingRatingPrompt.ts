// src/features/booking/hooks/usePendingRatingPrompt.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, AppStateStatus } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "../../../infrastructure/supabase/client.ts";

export interface PendingRatingBooking {
  id: string;
  bookingNumber: string;
  pujaName: string;
  panditName: string;
  panditAvatarUrl: string | null;
  completedAt: string;
}

export interface RatingPromptDismissalRecord {
  dismissCount: number;
  lastDismissedAt: number; // Unix timestamp in ms
  submitted?: boolean;
}

export type CustomerRatingPromptState = Record<string, RatingPromptDismissalRecord>;

export const SNOOZE_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_DISMISSALS_BEFORE_PERMANENT_SUPPRESSION = 2;
export const ELIGIBILITY_WINDOW_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const BOOKINGS_PAGE_SIZE = 50;
export const MAX_PAGES_TO_SCAN = 10; // Safety cap: scans up to 500 completed bookings within 14 days

/**
 * Storage key scoped per authenticated customer to prevent cross-account leakage.
 */
export const getRatingPromptStorageKey = (userId: string): string => {
  return `@kashiveda_rating_prompt_v1_${userId}`;
};

export interface UsePendingRatingPromptResult {
  pendingBooking: PendingRatingBooking | null;
  loading: boolean;
  error: string | null;
  dismissPrompt: () => Promise<void>;
  markReviewed: (bookingId: string) => Promise<void>;
  refresh: () => Promise<void>;
}

export const usePendingRatingPrompt = (): UsePendingRatingPromptResult => {
  const [pendingBooking, setPendingBooking] = useState<PendingRatingBooking | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  const isMountedRef = useRef<boolean>(true);
  const inFlightRef = useRef<Promise<void> | null>(null);

  const evaluatePendingPrompt = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      // 1. Resolve authenticated user
      const { data: authData } = await supabase.auth.getUser();
      const user = authData?.user;
      if (!user) {
        if (isMountedRef.current) {
          setCurrentUserId(null);
          setPendingBooking(null);
        }
        return;
      }

      if (isMountedRef.current) {
        setCurrentUserId(user.id);
      }

      // 2. Read customer-scoped local prompt dismissal/submission state
      const storageKey = getRatingPromptStorageKey(user.id);
      let localState: CustomerRatingPromptState = {};
      try {
        const raw = await AsyncStorage.getItem(storageKey);
        if (raw) {
          localState = JSON.parse(raw);
        }
      } catch {
        localState = {};
      }

      // 3. Query customer reviews directly from authoritative reviews table
      // To ensure no reviewed booking is ever prompted, even if embedding is omitted
      const { data: userReviews } = await supabase
        .from("reviews")
        .select("booking_id")
        .eq("customer_id", user.id);

      const reviewedBookingIdSet = new Set<string>();
      if (Array.isArray(userReviews)) {
        for (const rev of userReviews) {
          if (rev?.booking_id) {
            reviewedBookingIdSet.add(rev.booking_id);
          }
        }
      }

      const now = Date.now();
      // Authoritative 14-day eligibility cutoff
      const fourteenDaysAgoIso = new Date(now - ELIGIBILITY_WINDOW_MS).toISOString();

      let eligibleCandidate: any = null;
      let offset = 0;

      // 4. Page through completed bookings within the 14-day window until an eligible unreviewed booking is found
      for (let page = 0; page < MAX_PAGES_TO_SCAN; page++) {
        const { data: bookingsData, error: bookingsErr } = await supabase
          .from("bookings")
          .select(`
            id,
            booking_number,
            completed_at,
            status,
            puja_service:puja_services(id, name),
            pandit:pandit_profiles(
              id,
              profiles:user_id(display_name, avatar_url)
            ),
            reviews(id)
          `)
          .eq("customer_id", user.id)
          .eq("status", "completed")
          .not("completed_at", "is", null)
          .gte("completed_at", fourteenDaysAgoIso)
          .order("completed_at", { ascending: false })
          .range(offset, offset + BOOKINGS_PAGE_SIZE - 1);

        if (bookingsErr) {
          throw new Error(bookingsErr.message || "Failed to query completed bookings.");
        }

        const rows = (bookingsData as any[]) || [];
        if (rows.length === 0) {
          // No more bookings in the 14-day window
          break;
        }

        for (const row of rows) {
          const bId = row.id;
          if (!bId || row.status !== "completed" || !row.completed_at) continue;

          // Verify completed_at timestamp is within the 14-day window (guards against potential clock skew)
          const completedTime = new Date(row.completed_at).getTime();
          if (isNaN(completedTime) || now - completedTime > ELIGIBILITY_WINDOW_MS) {
            continue;
          }

          // Check if database contains a review for this booking
          if (reviewedBookingIdSet.has(bId)) {
            continue;
          }
          if (Array.isArray(row.reviews) && row.reviews.length > 0) {
            continue;
          }
          if (row.reviews && !Array.isArray(row.reviews) && (row.reviews as any).id) {
            continue;
          }

          // Check local storage record
          const record = localState[bId];
          if (record) {
            if (record.submitted) {
              continue; // Already reviewed according to local state
            }
            if (record.dismissCount >= MAX_DISMISSALS_BEFORE_PERMANENT_SUPPRESSION) {
              continue; // Permanently suppressed for this booking
            }
            if (record.lastDismissedAt && now - record.lastDismissedAt < SNOOZE_DURATION_MS) {
              continue; // Snoozed (under 24h cooldown)
            }
          }

          // Found the newest eligible unreviewed booking
          eligibleCandidate = row;
          break;
        }

        if (eligibleCandidate) {
          break;
        }

        // If the page returned fewer rows than requested, there are no more rows
        if (rows.length < BOOKINGS_PAGE_SIZE) {
          break;
        }

        offset += BOOKINGS_PAGE_SIZE;
      }

      if (!eligibleCandidate) {
        if (isMountedRef.current) {
          setPendingBooking(null);
        }
        return;
      }

      // 5. Resolve Pandit Name & Avatar safely
      let panditName = eligibleCandidate.pandit?.profiles?.display_name || "";
      const panditAvatarUrl = eligibleCandidate.pandit?.profiles?.avatar_url || null;

      if (!panditName) {
        try {
          const { data: identData } = await supabase.rpc("get_customer_booking_pandit_identities", {
            p_booking_ids: [eligibleCandidate.id],
          });
          if (Array.isArray(identData) && identData[0]?.display_name) {
            panditName = identData[0].display_name.trim();
          }
        } catch {
          // Fallback
        }
      }

      if (!panditName) {
        panditName = "Pandit Ji";
      }

      const pujaName = eligibleCandidate.puja_service?.name || "Vedic Ritual";

      if (isMountedRef.current) {
        setPendingBooking({
          id: eligibleCandidate.id,
          bookingNumber: eligibleCandidate.booking_number || "",
          pujaName,
          panditName,
          panditAvatarUrl,
          completedAt: eligibleCandidate.completed_at,
        });
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        setError(err?.message || "Failed to evaluate pending rating prompt.");
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const runRequest = useCallback(() => {
    if (inFlightRef.current) {
      return inFlightRef.current;
    }
    const promise = evaluatePendingPrompt().finally(() => {
      inFlightRef.current = null;
    });
    inFlightRef.current = promise;
    return promise;
  }, [evaluatePendingPrompt]);

  // Screen Focus Effect: Re-evaluate whenever HomeScreen gains focus
  useFocusEffect(
    useCallback(() => {
      runRequest();
    }, [runRequest])
  );

  // AppState listener: Recheck when app returns to foreground
  useEffect(() => {
    isMountedRef.current = true;

    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      if (nextAppState === "active") {
        runRequest();
      }
    };

    const subscription = AppState.addEventListener("change", handleAppStateChange);
    return () => {
      isMountedRef.current = false;
      subscription.remove();
    };
  }, [runRequest]);

  // Dismiss action: increments dismissal count and sets 24h snooze
  const dismissPrompt = useCallback(async () => {
    if (!pendingBooking || !currentUserId) {
      setPendingBooking(null);
      return;
    }

    const bookingId = pendingBooking.id;
    const storageKey = getRatingPromptStorageKey(currentUserId);

    try {
      const raw = await AsyncStorage.getItem(storageKey);
      const state: CustomerRatingPromptState = raw ? JSON.parse(raw) : {};
      const existing = state[bookingId] || { dismissCount: 0, lastDismissedAt: 0 };

      state[bookingId] = {
        ...existing,
        dismissCount: existing.dismissCount + 1,
        lastDismissedAt: Date.now(),
      };

      await AsyncStorage.setItem(storageKey, JSON.stringify(state));
    } catch (err) {
      console.warn("[usePendingRatingPrompt] Failed to persist prompt dismissal:", err);
    } finally {
      setPendingBooking(null);
    }
  }, [pendingBooking, currentUserId]);

  // Mark reviewed action: records submitted state and removes prompt
  const markReviewed = useCallback(async (bookingId: string) => {
    if (!bookingId) return;

    const userId = currentUserId || (await supabase.auth.getUser()).data.user?.id;
    if (userId) {
      const storageKey = getRatingPromptStorageKey(userId);
      try {
        const raw = await AsyncStorage.getItem(storageKey);
        const state: CustomerRatingPromptState = raw ? JSON.parse(raw) : {};
        state[bookingId] = {
          dismissCount: state[bookingId]?.dismissCount || 0,
          lastDismissedAt: state[bookingId]?.lastDismissedAt || 0,
          submitted: true,
        };
        await AsyncStorage.setItem(storageKey, JSON.stringify(state));
      } catch (err) {
        console.warn("[usePendingRatingPrompt] Failed to record reviewed state:", err);
      }
    }

    setPendingBooking(null);
  }, [currentUserId]);

  return {
    pendingBooking,
    loading,
    error,
    dismissPrompt,
    markReviewed,
    refresh: runRequest,
  };
};
