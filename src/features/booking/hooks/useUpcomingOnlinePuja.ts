// src/features/booking/hooks/useUpcomingOnlinePuja.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, AppStateStatus } from "react-native";
import { bookingService } from "../services/bookingService.ts";
import { BookingDetail } from "../types/booking.types.ts";

export type OnlinePujaLifecycleState =
  | "upcoming"
  | "starting_soon"
  | "live"
  | "expired"
  | "none";

export interface UseUpcomingOnlinePujaResult {
  booking: BookingDetail | null;
  additionalCount: number;
  lifecycleState: OnlinePujaLifecycleState;
  timeRemainingMs: number;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  now: number;
  refresh: () => Promise<void>;
}

export function useUpcomingOnlinePuja(): UseUpcomingOnlinePujaResult {
  const [booking, setBooking] = useState<BookingDetail | null>(null);
  const [additionalCount, setAdditionalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());

  const previousStateRef = useRef<OnlinePujaLifecycleState>("none");
  const isMountedRef = useRef<boolean>(true);

  const loadBooking = useCallback(async (isRefresh: boolean = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const result = await bookingService.fetchNearestUpcomingOnlinePuja();
      if (!isMountedRef.current) return;
      setBooking(result.booking);
      setAdditionalCount(result.additionalCount);
    } catch (err: any) {
      if (!isMountedRef.current) return;
      setError(err?.message || "Failed to load upcoming online puja.");
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    await loadBooking(true);
  }, [loadBooking]);

  // Initial load on mount
  useEffect(() => {
    isMountedRef.current = true;
    loadBooking(false);

    return () => {
      isMountedRef.current = false;
    };
  }, [loadBooking]);

  // AppState listener: revalidate when returning from background
  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      if (nextAppState === "active") {
        setNow(Date.now());
        loadBooking(true);
      }
    };

    const subscription = AppState.addEventListener("change", handleAppStateChange);
    return () => {
      subscription.remove();
    };
  }, [loadBooking]);

  // Lightweight 1-second interval timer for countdown and state transitions
  useEffect(() => {
    if (!booking) return;

    const intervalId = setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => {
      clearInterval(intervalId);
    };
  }, [booking]);

  // Evaluate lifecycle state from timestamps and live session status
  let lifecycleState: OnlinePujaLifecycleState = "none";
  let timeRemainingMs = 0;

  if (booking) {
    const startMs = new Date(booking.scheduled_start_at).getTime();
    const parsedEndMs = new Date(booking.scheduled_end_at).getTime();
    const durationMinutes = booking.puja_service?.default_duration_minutes || 45;
    const endMs = !isNaN(parsedEndMs) ? parsedEndMs : startMs + durationMinutes * 60 * 1000;

    const windowStartMs = startMs - 15 * 60 * 1000; // Customer join window opens 15m before start
    const windowEndMs = endMs + 30 * 60 * 1000;     // Permitted access up to 30m after scheduled end

    timeRemainingMs = Math.max(0, startMs - now);

    if (now > windowEndMs || booking.status === "completed" || booking.status === "cancelled") {
      lifecycleState = "expired";
    } else if (booking.live_session?.status === "live" || (now >= startMs && now <= windowEndMs)) {
      lifecycleState = "live";
    } else if (now >= windowStartMs && now < startMs) {
      lifecycleState = "starting_soon";
    } else {
      lifecycleState = "upcoming";
    }
  }

  // Trigger silent refresh on state boundary crossings
  useEffect(() => {
    if (
      previousStateRef.current !== "none" &&
      previousStateRef.current !== lifecycleState &&
      lifecycleState !== "none"
    ) {
      // Crossed a boundary (e.g. upcoming -> starting_soon, or starting_soon -> live, or live -> expired)
      loadBooking(true);
    }
    previousStateRef.current = lifecycleState;
  }, [lifecycleState, loadBooking]);

  return {
    booking,
    additionalCount,
    lifecycleState,
    timeRemainingMs,
    loading,
    refreshing,
    error,
    now,
    refresh,
  };
}

