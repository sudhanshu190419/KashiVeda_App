// src/features/discovery/hooks/usePanditDetail.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { discoveryService } from "../services/discoveryService.ts";
import { PanditPujaOffering, PanditSummary, Review } from "../types/discovery.ts";

export interface UsePanditDetailResult {
  pandit: PanditSummary | null;
  offerings: PanditPujaOffering[];
  reviews: Review[];
  /**
   * Profile videos, loaded independently from the profile itself. The basic
   * profile never waits for video listing or signed URL generation.
   */
  videos: any[];
  loading: boolean;
  videosLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

interface PanditDetailState {
  /** The pandit id this state belongs to. Used to detect a selection change. */
  panditId: string;
  pandit: PanditSummary | null;
  offerings: PanditPujaOffering[];
  reviews: Review[];
  videos: any[];
  loading: boolean;
  videosLoading: boolean;
  error: string | null;
}

const createInitialState = (panditId: string): PanditDetailState => ({
  panditId,
  pandit: null,
  offerings: [],
  reviews: [],
  videos: [],
  loading: Boolean(panditId),
  videosLoading: Boolean(panditId),
  error: null,
});

export const usePanditDetail = (panditId: string): UsePanditDetailResult => {
  const [state, setState] = useState<PanditDetailState>(() => createInitialState(panditId));
  // Monotonic request id: only the most recent request is allowed to write state,
  // so a slow response for a previously selected pandit can never overwrite the
  // currently selected one.
  const requestIdRef = useRef(0);

  // Clear the previous pandit during the same render as the id change, so no
  // frame ever displays Pandit A's data inside Pandit B's profile.
  if (state.panditId !== panditId) {
    setState(createInitialState(panditId));
  }

  const loadPanditDetail = useCallback(
    async (): Promise<void> => {
      const requestId = ++requestIdRef.current;

      if (!panditId) {
        setState(createInitialState(panditId));
        return;
      }

      setState((prev) => {
        const base = prev.panditId === panditId ? prev : createInitialState(panditId);
        return {
          ...base,
          loading: base.pandit == null,
          videosLoading: true,
          error: null,
        };
      });

      const loadVideos = async () => {
        try {
          const items = await discoveryService.fetchPanditVideos(panditId);
          if (requestIdRef.current !== requestId) return;
          setState((prev) =>
            prev.panditId !== panditId ? prev : { ...prev, videos: items || [], videosLoading: false }
          );
        } catch {
          if (requestIdRef.current !== requestId) return;
          // Media failure must never block or fail the profile.
          setState((prev) =>
            prev.panditId !== panditId ? prev : { ...prev, videos: [], videosLoading: false }
          );
        }
      };

      // Videos are started in parallel but never awaited before the profile.
      void loadVideos();

      try {
        const data = await discoveryService.fetchPanditDetail(panditId);
        if (requestIdRef.current !== requestId) return;
        setState((prev) =>
          prev.panditId !== panditId
            ? prev
            : {
                ...prev,
                pandit: data.pandit,
                offerings: data.offerings || [],
                reviews: data.reviews || [],
                loading: false,
                error: null,
              }
        );
      } catch (err: any) {
        if (requestIdRef.current !== requestId) return;
        setState((prev) =>
          prev.panditId !== panditId
            ? prev
            : {
                ...prev,
                loading: false,
                error: err?.message || "Failed to load pandit details",
              }
        );
      }
    },
    [panditId]
  );

  useEffect(() => {
    void loadPanditDetail();
  }, [loadPanditDetail]);

  const refresh = useCallback(() => loadPanditDetail(), [loadPanditDetail]);

  return {
    pandit: state.pandit,
    offerings: state.offerings,
    reviews: state.reviews,
    videos: state.videos,
    loading: state.loading,
    videosLoading: state.videosLoading,
    error: state.error,
    refresh,
  };
};
