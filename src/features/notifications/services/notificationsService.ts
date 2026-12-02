// src/features/notifications/services/notificationsService.ts
import { supabase } from '../../../infrastructure/supabase/client';
import type {
  Notification,
  NotificationListItem,
  NotificationsPage,
  NotificationChannel,
} from '../types';

const PAGE_SIZE = 20;

function toListItem(item: Notification): NotificationListItem {
  return {
    ...item,
    isUnread: item.read_at === null,
  };
}

export const notificationsService = {
  async fetchPage(
    recipientId: string,
    { limit = PAGE_SIZE, offset = 0, channel }: {
      limit?: number;
      offset?: number;
      channel?: NotificationChannel;
    } = {},
  ): Promise<NotificationsPage> {
    const query = supabase
      .from('notifications')
      .select('*')
      .eq('recipient_id', recipientId)
      .eq('channel', 'in_app')
      .order('created_at', { ascending: false })
      .range(offset, offset + (limit ?? PAGE_SIZE) - 1);

    const { data, error, count: totalRows } = await query;

    if (error) {
      throw new Error(error.message || 'Failed to load notifications');
    }

    const rows: Notification[] = data ?? [];
    const items: NotificationListItem[] = rows.map(toListItem);

    // hasMore is authoritative: True only when the database has more rows beyond this range.
    const fetchedRows = rows.length;
    const isLastPage = totalRows != null && fetchedRows > 0 && fetchedRows < limit;
    const hasMore = !isLastPage && fetchedRows === limit;

    return {
      items,
      totalCount: items.length + offset,
      hasMore,
    };
  },

  async fetchUnreadCount(recipientId: string): Promise<number> {
    const { count: countResult } = await supabase
      .from('notifications')
      .select('*', { count: 'exact', head: true })
      .eq('recipient_id', recipientId)
      .eq('channel', 'in_app')
      .is('read_at', null);

    if (countResult === null || countResult === undefined) {
      return 0;
    }

    return countResult;
  },

  async markAsRead(notificationId: string, recipientId: string): Promise<void> {
    const { error } = await supabase
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', notificationId)
      .eq('recipient_id', recipientId);

    if (error) {
      throw new Error(error.message || 'Failed to mark notification as read');
    }
  },

  async markManyAsRead(
    notificationIds: string[],
    recipientId: string,
  ): Promise<void> {
    if (notificationIds.length === 0) {
      return;
    }

    const { error } = await supabase
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .in('id', notificationIds)
      .eq('recipient_id', recipientId);

    if (error) {
      throw new Error(error.message || 'Failed to mark notifications as read');
    }
  },
};
