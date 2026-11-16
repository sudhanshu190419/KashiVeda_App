// src/features/pandit/hooks/usePanditBookingDetail.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, AppStateStatus } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { panditService } from "../services/panditService.ts";
import { LiveSessionCredentials, PanditBookingItem } from "../types/pandit.types.ts";

type LoadDetailOptions = {
  // Set after a successful mutation (ritual completion / cancellation). A fetch that was
  // already running may have started before the mutation committed, so its payload can be
  // stale; the request is then queued as a guaranteed follow-up instead of being coalesced.
  ensureFresh?: boolean;
};

export const usePanditBookingDetail = (bookingId: string) => {
  const [booking, setBooking] = useState<PanditBookingItem | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [completing, setCompleting] = useState<boolean>(false);
  const [completeError, setCompleteError] = useState<string | null>(null);

  const [liveTokenData, setLiveTokenData] = useState<LiveSessionCredentials | null>(null);
  const [loadingToken, setLoadingToken] = useState<boolean>(false);
  const [tokenError, setTokenError] = useState<string | null>(null);

  // True once a booking has been successfully fetched, so focus re-entry refreshes in the
  // background instead of replacing the visible detail with a full-screen loader.
  const hasLoadedRef = useRef<boolean>(false);
  // Only the newest request may write state, so a late response can never overwrite newer data
  // or reintroduce an error that a newer success already cleared.
  const requestSeqRef = useRef<number>(0);
  // True only while this screen holds navigation focus; app resume must not fetch otherwise.
  const isFocusedRef = useRef<boolean>(false);
  const appStateRef = useRef<AppStateStatus | string>(AppState.currentState || "active");

  // Single-flight coordination: at most one detail fetch is ever in progress. Triggers that
  // arrive while it runs are coalesced into that fetch, except mutation-driven refreshes, which
  // queue exactly one follow-up that starts once the running fetch settles.
  const inFlightRef = useRef<Promise<void> | null>(null);
  const followUpRef = useRef<{ waiters: Array<() => void> } | null>(null);

  const runRequest = useCallback(
    async (isRefresh: boolean) => {
      if (!bookingId) {
        setLoading(false);
        return;
      }

      const requestId = ++requestSeqRef.current;
      const isLatestRequest = () => requestId === requestSeqRef.current;

      if (isRefresh || hasLoadedRef.current) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const data = await panditService.fetchPanditBookingDetail(bookingId);
        if (!isLatestRequest()) return;
        setBooking(data);
        hasLoadedRef.current = true;
      } catch (err: any) {
        if (!isLatestRequest()) return;
        setError(err?.message || "Failed to load booking details.");
      }
    },
    [bookingId]
  );

  const loadDetail = useCallback(
    (isRefresh: boolean = false, options: LoadDetailOptions = {}) => {
      if (!bookingId) {
        setLoading(false);
        return Promise.resolve();
      }

      const inFlight = inFlightRef.current;
      if (inFlight) {
        if (!options.ensureFresh) {
          // Already reading the latest server state — no second simultaneous request needed.
          return inFlight;
        }
        // Guarantee one follow-up after the current request settles. Multiple callers share it.
        if (!followUpRef.current) {
          followUpRef.current = { waiters: [] };
        }
        return new Promise<void>((resolve) => {
          followUpRef.current!.waiters.push(resolve);
        });
      }

      const drain = (async () => {
        let refresh = isRefresh;
        const waiters: Array<() => void> = [];

        try {
          for (;;) {
            await runRequest(refresh);
            const queued = followUpRef.current;
            if (!queued) return;
            followUpRef.current = null;
            waiters.push(...queued.waiters);
            refresh = true;
          }
        } finally {
          // Cleared once the whole chain is done, never between chained fetches.
          setLoading(false);
          setRefreshing(false);
          waiters.forEach((resolve) => resolve());
        }
      })();

      const tracked = drain.finally(() => {
        inFlightRef.current = null;
      });
      inFlightRef.current = tracked;
      return tracked;
    },
    [bookingId, runRequest]
  );

  // Reload whenever the screen regains focus: returning from a live session must show the
  // devotee's current payment/settlement state without a manual tap.
  useFocusEffect(
    useCallback(() => {
      isFocusedRef.current = true;
      loadDetail();

      return () => {
        isFocusedRef.current = false;
      };
    }, [loadDetail])
  );

  // Navigation focus does not fire when the app is resumed while this screen stays on top, so
  // refresh on a real background/inactive → active transition too. Never fetches while blurred.
  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      const prevAppState = appStateRef.current;
      const isTransitionToActive =
        (prevAppState === "inactive" || prevAppState === "background") &&
        nextAppState === "active";
      appStateRef.current = nextAppState;

      if (isTransitionToActive && isFocusedRef.current) {
        loadDetail();
      }
    };

    const appStateSub = AppState.addEventListener("change", handleAppStateChange);
    return () => {
      appStateSub.remove();
    };
  }, [loadDetail]);

  const refresh = useCallback(() => {
    return loadDetail(true);
  }, [loadDetail]);

  // Use after a successful mutation: guarantees the reload observes the committed change even
  // if another detail fetch was already in flight when the mutation landed.
  const refreshAfterMutation = useCallback(() => {
    return loadDetail(true, { ensureFresh: true });
  }, [loadDetail]);

  const completeRitual = useCallback(async () => {
    if (!bookingId) return;
    setCompleting(true);
    setCompleteError(null);

    try {
      await panditService.markBookingCompleted(bookingId);
      // Reload updated status
      await loadDetail(true, { ensureFresh: true });
    } catch (err: any) {
      const msg = err?.message || "Failed to mark ritual as completed.";
      setCompleteError(msg);
      throw new Error(msg);
    } finally {
      setCompleting(false);
    }
  }, [bookingId, loadDetail]);

  const fetchLiveRoomToken = useCallback(async () => {
    if (!bookingId) return;
    setLoadingToken(true);
    setTokenError(null);

    try {
      const credentials = await panditService.requestLiveSessionToken(bookingId);
      setLiveTokenData(credentials);
      return credentials;
    } catch (err: any) {
      const msg = err?.message || "Could not connect to live room. Please ensure session window is open.";
      setTokenError(msg);
      throw new Error(msg);
    } finally {
      setLoadingToken(false);
    }
  }, [bookingId]);

  return {
    booking,
    loading,
    refreshing,
    error,
    completing,
    completeError,
    liveTokenData,
    loadingToken,
    tokenError,
    refresh,
    refreshAfterMutation,
    completeRitual,
    fetchLiveRoomToken,
  };
};
