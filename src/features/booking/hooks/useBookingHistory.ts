// src/features/booking/hooks/useBookingHistory.ts
import { useCallback, useEffect, useState } from "react";
import { bookingService } from "../services/bookingService.ts";
import { BookingAdvancePaymentOrder, BookingDetail } from "../types/booking.types.ts";

export const useBookingHistory = (statusFilter: string = "all", limit: number = 20) => {
  const [bookings, setBookings] = useState<BookingDetail[]>([]);
  const [advanceOrders, setAdvanceOrders] = useState<Map<string, BookingAdvancePaymentOrder>>(
    new Map()
  );
  const [totalCount, setTotalCount] = useState<number>(0);
  const [offset, setOffset] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadBookings = useCallback(
    async (currentOffset: number = 0, isRefresh: boolean = false) => {
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const result = await bookingService.fetchCustomerBookings({
          limit,
          offset: currentOffset,
          statusFilter,
        });

        if (currentOffset === 0) {
          setBookings(result.bookings);
        } else {
          setBookings((prev) => [...prev, ...result.bookings]);
        }
        setTotalCount(result.totalCount);
        setOffset(currentOffset);

        // One batched lookup for every awaiting booking on this page. A lookup failure must never
        // block the list itself: the cards simply keep their default action.
        const pendingIds = result.bookings
          .filter((booking) => booking.status === "payment_pending")
          .map((booking) => booking.id);

        try {
          const pageOrders = await bookingService.fetchAdvancePaymentOrders(pendingIds);
          setAdvanceOrders((prev) => {
            const next = currentOffset === 0 ? new Map() : new Map(prev);
            pageOrders.forEach((order, bookingId) => next.set(bookingId, order));
            return next;
          });
        } catch {
          if (currentOffset === 0) setAdvanceOrders(new Map());
        }
      } catch (err: any) {
        setError(err?.message || "Failed to load booking history.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [limit, statusFilter]
  );

  useEffect(() => {
    loadBookings(0);
  }, [loadBookings]);

  const refresh = useCallback(() => {
    return loadBookings(0, true);
  }, [loadBookings]);

  const loadMore = useCallback(() => {
    if (!loading && !refreshing && bookings.length < totalCount) {
      loadBookings(offset + limit);
    }
  }, [loading, refreshing, bookings.length, totalCount, offset, limit, loadBookings]);

  return {
    bookings,
    advanceOrders,
    totalCount,
    loading,
    refreshing,
    error,
    refresh,
    loadMore,
  };
};
