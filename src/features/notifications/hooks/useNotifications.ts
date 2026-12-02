// src/features/notifications/hooks/useNotifications.ts
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { supabase } from '../../../infrastructure/supabase/client';
import type { RealtimePostgresInsertPayload } from '@supabase/supabase-js';
import type { Notification, NotificationListItem } from '../types';
import { notificationsService } from '../services';

// Supabase keys channels by topic and returns the existing channel for a topic.
// RealtimeChannel.on() throws once that channel is joined, so every subscriber
// (e.g. the Home bell and the Notifications screen for the same user) needs its
// own topic.
let notificationChannelSequence = 0;

const SUPPORTED_NOTIFICATION_COLUMNS: ReadonlyArray<keyof Notification> = [
  'id',
  'recipient_id',
  'channel',
  'type',
  'title',
  'body',
  'related_booking_id',
  'status',
  'provider_message_id',
  'sent_at',
  'read_at',
  'created_at',
];

function parseRealtimeNotification(raw: Record<string, unknown> | null): Notification | null {
  if (raw == null) return null;

  const parse = (key: keyof Notification): unknown => raw[key];

  if (typeof parse('id') !== 'string') return null;
  if (typeof parse('recipient_id') !== 'string') return null;
  if (typeof parse('channel') !== 'string') return null;
  if (typeof parse('type') !== 'string') return null;
  if (typeof parse('body') !== 'string') return null;
  if (typeof parse('related_booking_id') !== 'string' && parse('related_booking_id') !== null) return null;
  if (typeof parse('status') !== 'string') return null;
  if (typeof parse('provider_message_id') !== 'string' && parse('provider_message_id') !== null) return null;
  if (typeof parse('sent_at') !== 'string' && parse('sent_at') !== null) return null;
  if (typeof parse('read_at') !== 'string' && parse('read_at') !== null) return null;
  if (typeof parse('created_at') !== 'string') return null;

  return {
    id: parse('id') as Notification['id'],
    recipient_id: parse('recipient_id') as Notification['recipient_id'],
    channel: parse('channel') as Notification['channel'],
    type: parse('type') as Notification['type'],
    title: typeof parse('title') === 'string' ? (parse('title') as Notification['title']) : null,
    body: parse('body') as Notification['body'],
    related_booking_id: parse('related_booking_id') as Notification['related_booking_id'],
    status: parse('status') as Notification['status'],
    provider_message_id: parse('provider_message_id') as Notification['provider_message_id'],
    sent_at: parse('sent_at') as Notification['sent_at'],
    read_at: parse('read_at') as Notification['read_at'],
    created_at: parse('created_at') as Notification['created_at'],
  };
}

interface UseNotificationsOptions {
  pageSize?: number;
  initialOffset?: number;
}

interface UseNotificationsResult {
  notifications: NotificationListItem[];
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  unreadCount: number;
  hasMore: boolean;
  loadNextPage: () => Promise<void>;
  refresh: () => Promise<void>;
  markAsRead: (notificationId: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  dismissError: () => void;
}

export function useNotifications(
  recipientId: string | null,
  { pageSize = 20, initialOffset = 0 }: UseNotificationsOptions = {},
): UseNotificationsResult {
  const [notifications, setNotifications] = useState<NotificationListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [hasMore, setHasMore] = useState(true);

  const recipientIdRef = useRef<string | null>(recipientId);
  const mountedRef = useRef(true);
  const updatedIdsRef = useRef<Set<string>>(new Set());
  const lastReadIdsRef = useRef<Set<string>>(new Set());
  const unreadFetchRef = useRef<Promise<number> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    recipientIdRef.current = recipientId;

    return () => {
      mountedRef.current = false;
      recipientIdRef.current = null;
    };
  }, [recipientId]);

  const isRelevantRealtimeNotification = useCallback(
    (payload: { new?: Record<string, unknown> | null } | null): payload is { new: NonNullable<Record<string, unknown>> } => {
      if (!payload?.new) return false;
      const n = parseRealtimeNotification(payload.new);
      return !!n && n.recipient_id === recipientIdRef.current && n.channel === 'in_app';
    },
    [],
  );

  type RealtimeFilterPayload = { new?: Record<string, unknown> | null } | null;

  const appendRealtimeNotification = useCallback(
    (incoming: Notification) => {
      if (!mountedRef.current) return;
      const id = incoming.id;
      if (updatedIdsRef.current.has(id)) {
        updatedIdsRef.current.delete(id);
        return;
      }
      setNotifications((prev) => {
        const existingIndex = prev.findIndex((item) => item.id === id);
        if (existingIndex >= 0) {
          const next = prev.slice();
          next[existingIndex] = {
            ...incoming,
            isUnread: incoming.read_at === null,
          };
          return next;
        }
        const next = [{ ...incoming, isUnread: incoming.read_at === null }, ...prev];
        if (next.length > (pageSize * 4) + 50) {
          return next.slice(0, pageSize * 4);
        }
        return next;
      });
      setUnreadCount((prev) => {
        const wasUnread = incoming.read_at === null;
        return wasUnread ? prev + 1 : Math.max(0, prev - 1);
      });
    },
    [pageSize],
  );

  const handleRealtimeChange = useCallback(
    (payload: { new?: Record<string, unknown> | null } | null) => {
      const parsed = isRelevantRealtimeNotification(payload) ? parseRealtimeNotification(payload.new ?? null) : null;
      if (!parsed) return;
      appendRealtimeNotification(parsed);
    },
    [isRelevantRealtimeNotification, appendRealtimeNotification],
  );

  const subscribe = useCallback(() => {
    if (!recipientId) return null;

    notificationChannelSequence += 1;
    const channel = supabase
      .channel(`notifications:${recipientId}:${notificationChannelSequence}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${recipientId},channel=eq.in_app`,
        },
        handleRealtimeChange,
      );

    channel.subscribe((status: unknown, err?: unknown) => {
      if (status === 'error' && err && mountedRef.current) {
        console.warn('Notification realtime subscription error:', String(err));
      }
    });

    return channel;
  }, [recipientId, handleRealtimeChange]);

  const channelRef = useRef<ReturnType<typeof subscribe> | null>(null);

  const reconnect = useCallback(() => {
    channelRef.current?.unsubscribe();
    channelRef.current = subscribe();
  }, [subscribe]);

  const markAsRead = useCallback(
    async (notificationId: string) => {
      const currentRecipientId = recipientIdRef.current;
      if (!currentRecipientId) return;

      const prior = lastReadIdsRef.current;
      if (prior.has(notificationId)) {
        return;
      }
      lastReadIdsRef.current = new Set([...prior, notificationId]);

      try {
        await notificationsService.markAsRead(notificationId, currentRecipientId);
      } catch {
        return;
      }

      if (!mountedRef.current) return;

      setNotifications((prev) =>
        prev.map((item) =>
          item.id === notificationId ? { ...item, isUnread: false } : item,
        ),
      );
    },
    [],
  );

  const markAllAsRead = useCallback(async () => {
    const currentRecipientId = recipientIdRef.current;
    if (!currentRecipientId) return;

    const unreadIds = notifications
      .filter((item) => item.isUnread)
      .map((item) => item.id);

    if (unreadIds.length === 0) return;

    try {
      await notificationsService.markManyAsRead(unreadIds, currentRecipientId);
    } catch {
      return;
    }

    if (!mountedRef.current) return;

    setNotifications((prev) =>
      prev.map((item) => ({ ...item, isUnread: false })),
    );
    setUnreadCount(0);
  }, [notifications]);

  const fetchUnreadCountOnce = useCallback(async () => {
    const currentRecipientId = recipientIdRef.current;
    if (!currentRecipientId) return 0;

    // Collapse concurrent refreshes onto the request already in flight so a
    // mount-time focus refresh and the subscription effect share one query.
    if (unreadFetchRef.current) {
      return unreadFetchRef.current;
    }

    unreadFetchRef.current = notificationsService.fetchUnreadCount(currentRecipientId);
    try {
      const count = await unreadFetchRef.current;
      if (mountedRef.current) {
        setUnreadCount(count);
      }
      return count;
    } catch {
      return 0;
    } finally {
      unreadFetchRef.current = null;
    }
  }, []);

  const loadNextPage = useCallback(async () => {
    const currentRecipientId = recipientIdRef.current;
    if (!currentRecipientId) return;

    const currentCount = notifications.length;
    const nextOffset = currentCount;

    if (!hasMore) return;

    setLoading(true);
    setError(null);
    try {
      const page = await notificationsService.fetchPage(currentRecipientId, {
        limit: pageSize,
        offset: nextOffset,
      });

      if (!mountedRef.current) return;

      setNotifications((prev) => {
        const existingIds = new Set(prev.map((item) => item.id));
        const next = page.items.filter((item) => !existingIds.has(item.id));
        const updatedIds = next
          .filter((item) => !item.isUnread)
          .map((item) => item.id);
        if (updatedIds.length > 0) {
          updatedIdsRef.current = new Set([...updatedIdsRef.current, ...updatedIds]);
        }
        return [...prev, ...next];
      });
      setHasMore(page.hasMore);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setError(err && typeof err === 'object' && 'message' in err ? String((err as { message: string }).message) : 'Failed to load notifications');
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [recipientId, notifications.length, hasMore, pageSize]);

  const refresh = useCallback(async () => {
    const currentRecipientId = recipientIdRef.current;
    if (!currentRecipientId) return;

    setRefreshing(true);
    setError(null);
    setNotifications([]);
    setHasMore(true);

    try {
      const page = await notificationsService.fetchPage(currentRecipientId, {
        limit: pageSize,
        offset: 0,
      });

      if (!mountedRef.current) return;

      const unreadIds = page.items.filter((item) => !item.isUnread).map((item) => item.id);
      if (unreadIds.length > 0) {
        updatedIdsRef.current = new Set(unreadIds);
      } else {
        updatedIdsRef.current = new Set();
      }
      setNotifications(page.items);
      setHasMore(page.hasMore);
      void fetchUnreadCountOnce();
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setError(err && typeof err === 'object' && 'message' in err ? String((err as { message: string }).message) : 'Failed to load notifications');
      void fetchUnreadCountOnce();
    } finally {
      if (mountedRef.current) {
        setRefreshing(false);
      }
    }
  }, [recipientId, pageSize, fetchUnreadCountOnce]);

  const dismissError = useCallback(() => setError(null), []);

  useFocusEffect(
    useCallback(() => {
      if (!recipientId) return;

      updatedIdsRef.current = new Set();
      lastReadIdsRef.current = new Set();
      setNotifications([]);
      setHasMore(true);

      setLoading(true);
      setError(null);

      refresh()
        .catch(() => {})
        .finally(() => {
          if (mountedRef.current) {
            setLoading(false);
          }
        });
    }, [recipientId, refresh]),
  );

  useEffect(() => {
    if (!recipientId) return;

    // The unread count is fetched by the focus refresh (which re-runs whenever
    // recipientId changes), so this effect only owns the realtime channel.
    channelRef.current = subscribe();

    return () => {
      channelRef.current?.unsubscribe();
      channelRef.current = null;
    };
  }, [recipientId, subscribe]);

  const result = useMemo(
    () => ({
      notifications,
      loading,
      refreshing,
      error,
      unreadCount,
      hasMore,
      loadNextPage,
      refresh,
      markAsRead,
      markAllAsRead,
      dismissError,
      reconnect,
    }),
    [
      notifications,
      loading,
      refreshing,
      error,
      unreadCount,
      hasMore,
      loadNextPage,
      refresh,
      markAsRead,
      markAllAsRead,
      dismissError,
      reconnect,
    ],
  );

  return result;
}