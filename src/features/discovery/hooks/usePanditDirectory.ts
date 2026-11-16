// src/features/discovery/hooks/usePanditDirectory.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { discoveryService, FetchPanditsOptions } from "../services/discoveryService.ts";
import { PanditSummary } from "../types/discovery.ts";

export interface UsePanditDirectoryOptions extends FetchPanditsOptions {
  /**
   * Whether the directory query is allowed to run.
   * When false, discovery requests are suspended (e.g. while customer address is hydrating).
   * Defaults to true to maintain full backwards compatibility for existing callers.
   */
  enabled?: boolean;
}

export interface UsePanditDirectoryResult {
  pandits: PanditSummary[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export const usePanditDirectory = (options: UsePanditDirectoryOptions = {}): UsePanditDirectoryResult => {
  const {
    serviceMode,
    latitude,
    longitude,
    pujaServiceId,
    templeId,
    limit,
    offset,
    bookingEligibleOnly,
    city,
    pincode,
    traceId,
    enabled = true,
  } = options;

  const [pandits, setPandits] = useState<PanditSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string | null>(null);

  // Active request token to discard stale or out-of-order asynchronous responses
  const activeRequestIdRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      // Invalidate any in-flight requests on unmount
      activeRequestIdRef.current += 1;
    };
  }, []);

  const loadPandits = useCallback(async () => {
    if (enabled === false) {
      return;
    }

    const currentRequestId = ++activeRequestIdRef.current;

    try {
      setLoading(true);
      setError(null);
      const data = await discoveryService.fetchPandits({
        serviceMode,
        latitude,
        longitude,
        pujaServiceId,
        templeId,
        limit,
        offset,
        bookingEligibleOnly,
        city,
        pincode,
        traceId,
      });

      // Ignore response if a newer request was dispatched or component unmounted
      if (!isMountedRef.current || currentRequestId !== activeRequestIdRef.current) {
        return;
      }

      setPandits(data);
    } catch (err: any) {
      if (!isMountedRef.current || currentRequestId !== activeRequestIdRef.current) {
        return;
      }
      setError(err?.message || "Failed to load pandits directory");
    } finally {
      if (isMountedRef.current && currentRequestId === activeRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [
    enabled,
    serviceMode,
    latitude,
    longitude,
    pujaServiceId,
    templeId,
    limit,
    offset,
    bookingEligibleOnly,
    city,
    pincode,
    traceId,
  ]);

  useEffect(() => {
    if (enabled === false) {
      setLoading(false);
      return;
    }
    void loadPandits();
  }, [enabled, loadPandits]);

  return {
    pandits,
    loading,
    error,
    refresh: loadPandits,
  };
};
