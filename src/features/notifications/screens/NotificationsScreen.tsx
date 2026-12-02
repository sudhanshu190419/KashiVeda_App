// src/features/notifications/screens/NotificationsScreen.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Ionicons from 'react-native-vector-icons/Ionicons';import { VBadge, VText, VEmptyState, VErrorState } from '../../../shared/components/index';
import { useTheme } from '../../../shared/theme/index';
import { useAuth } from '../../auth/AuthContext';
import { useLanguage } from '../../../shared/i18n/index';
import { useNotifications } from '../hooks';
import { localizeNotification } from '../notificationCopy';
import { CustomerStackParamList } from '../../../shared/types/navigation';
import type { NotificationType, NotificationListItem } from '../types';
import {
  NOTIFICATION_NAV_MAP,
  UNKNOWN_NOTIFICATION_ICON,
  UNKNOWN_NOTIFICATION_LABEL,
  isKnownNotificationType,
} from '../types';





type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList, 'Notifications'>;

const NOTIFICATION_TYPE_ICON: Readonly<Record<NotificationType, { family: 'Ionicons' | 'MaterialCommunityIcons'; name: string; color: string }>> = {
  'booking.confirmed': { family: 'Ionicons', name: 'checkmark-circle', color: '#16A34A' },
  'booking.completed': { family: 'Ionicons', name: 'checkmark-done-circle', color: '#16A34A' },
  'booking.payment_succeeded': { family: 'Ionicons', name: 'checkmark-circle', color: '#16A34A' },
  'booking.payment_failed': { family: 'Ionicons', name: 'alert-circle', color: '#DC2626' },
  'booking.rescheduled': { family: 'Ionicons', name: 'calendar', color: '#F59E0B' },
  'booking.cancelled': { family: 'Ionicons', name: 'close-circle', color: '#DC2626' },
  'booking.pandit_assigned': { family: 'Ionicons', name: 'people', color: '#B45309' },
  'booking.upcoming_reminder': { family: 'Ionicons', name: 'time', color: '#F59E0B' },
  'booking.ritual_reminder': { family: 'Ionicons', name: 'notifications', color: '#F59E0B' },
  'live.session_reminder': { family: 'Ionicons', name: 'videocam', color: '#F59E0B' },
  'astrology.subscription_expiring': { family: 'Ionicons', name: 'hourglass-outline', color: '#F59E0B' },
  'astrology.subscription_activated': { family: 'Ionicons', name: 'sparkles', color: '#16A34A' },
  'astrology.subscription_expired': { family: 'Ionicons', name: 'hourglass', color: '#78716C' },
  'astrology.subscription_cancelled': { family: 'Ionicons', name: 'close-circle', color: '#DC2626' },
  'astrology.daily_ready': { family: 'Ionicons', name: 'sunny', color: '#F59E0B' },
  'pandit.assignment_update': { family: 'Ionicons', name: 'person', color: '#B45309' },
  'payment.refund_dispatched': { family: 'Ionicons', name: 'cash', color: '#16A34A' },
  'payment.refund_initiated': { family: 'Ionicons', name: 'cash-outline', color: '#F59E0B' },
  'payment.refund_failed': { family: 'Ionicons', name: 'alert-circle', color: '#DC2626' },
  'payment.refund_processed': { family: 'Ionicons', name: 'checkmark-circle', color: '#16A34A' },
  'kundli.order_status': { family: 'Ionicons', name: 'filename', color: '#78716C' },
  'kundli.assigned': { family: 'Ionicons', name: 'star', color: '#B45309' },
  'pandit.application_approved': { family: 'Ionicons', name: 'shield-checkmark', color: '#16A34A' },
  'pandit.application_rejected': { family: 'Ionicons', name: 'shield-outline', color: '#DC2626' },
  'pandit.documents_action_required': { family: 'Ionicons', name: 'document-text', color: '#F59E0B' },
  'pandit.bank_verified': { family: 'Ionicons', name: 'card', color: '#16A34A' },
  'pandit.bank_rejected': { family: 'Ionicons', name: 'card-outline', color: '#DC2626' },
  'pandit.temple_approved': { family: 'Ionicons', name: 'business', color: '#16A34A' },
  'pandit.temple_rejected': { family: 'Ionicons', name: 'business-outline', color: '#DC2626' },
  'pandit.account_suspended': { family: 'Ionicons', name: 'lock-closed', color: '#DC2626' },
  'pandit.account_reactivated': { family: 'Ionicons', name: 'lock-open', color: '#16A34A' },
  'pandit.payout_paid': { family: 'Ionicons', name: 'wallet', color: '#16A34A' },
  'pandit.review_received': { family: 'Ionicons', name: 'chatbubble-ellipses', color: '#F59E0B' },
  'admin.announcement': { family: 'Ionicons', name: 'notifications', color: '#B45309' },
};

const TYPE_LABEL: Readonly<Record<NotificationType, { hi: string; en: string }>> = {
  'booking.confirmed': { hi: 'बुकिंग Confirmed', en: 'Booking Confirmed' },
  'booking.completed': { hi: 'पूजा संपन्न', en: 'Puja Completed' },
  'booking.payment_succeeded': { hi: 'भुगतान सफल', en: 'Payment Successful' },
  'booking.payment_failed': { hi: 'भुगतान विफल', en: 'Payment Failed' },
  'booking.rescheduled': { hi: 'दुबारा बुक की गई', en: 'Rescheduled' },
  'booking.cancelled': { hi: 'रद्द की गई', en: 'Cancelled' },
  'booking.pandit_assigned': { hi: 'पंडित जोड़ा गया', en: 'Pandit Assigned' },
  'booking.upcoming_reminder': { hi: 'आगामी रिमाइंडर', en: 'Upcoming Reminder' },
  'booking.ritual_reminder': { hi: 'अनुष्ठान रिमाइंडर', en: 'Ritual Reminder' },
  'live.session_reminder': { hi: 'ऑनलाइन सत्र रिमाइंडर', en: 'Live Session Reminder' },
  'astrology.subscription_expiring': { hi: 'सदस्यता समाप्ति', en: 'Subscription Expiring' },
  'astrology.subscription_activated': { hi: 'सदस्यता सक्रिय', en: 'Subscription Active' },
  'astrology.subscription_expired': { hi: 'सदस्यता समाप्त', en: 'Subscription Expired' },
  'astrology.subscription_cancelled': { hi: 'सदस्यता रद्द', en: 'Subscription Cancelled' },
  'astrology.daily_ready': { hi: 'दैनिक राशिफल तैयार', en: 'Daily Horoscope Ready' },
  'pandit.assignment_update': { hi: 'पंडित अपडेट', en: 'Pandit Update' },
  'payment.refund_dispatched': { hi: 'रिफंड डिस्पैच', en: 'Refund Dispatched' },
  'payment.refund_initiated': { hi: 'रिफंड शुरू हुआ', en: 'Refund Initiated' },
  'payment.refund_failed': { hi: 'रिफंड अपडेट', en: 'Refund Update' },
  'payment.refund_processed': { hi: 'रिफंड प्रोसेस्ड', en: 'Refund Processed' },
  'kundli.order_status': { hi: 'कुंडली स्थिति', en: 'Kundli Status' },
  'kundli.assigned': { hi: 'कुंडली सौंपी गई', en: 'Kundli Assigned' },
  'pandit.application_approved': { hi: 'आवेदन स्वीकृत', en: 'Application Approved' },
  'pandit.application_rejected': { hi: 'आवेदन अस्वीकृत', en: 'Application Rejected' },
  'pandit.documents_action_required': { hi: 'दस्तावेज़ कार्रवाई', en: 'Document Action Needed' },
  'pandit.bank_verified': { hi: 'बैंक सत्यापित', en: 'Bank Verified' },
  'pandit.bank_rejected': { hi: 'बैंक अस्वीकृत', en: 'Bank Rejected' },
  'pandit.temple_approved': { hi: 'मंदिर संबंध स्वीकृत', en: 'Temple Approved' },
  'pandit.temple_rejected': { hi: 'मंदिर संबंध अस्वीकृत', en: 'Temple Rejected' },
  'pandit.account_suspended': { hi: 'खाता निलंबित', en: 'Account Suspended' },
  'pandit.account_reactivated': { hi: 'खाता पुनः सक्रिय', en: 'Account Reactivated' },
  'pandit.payout_paid': { hi: 'भुगतान किया गया', en: 'Payout Paid' },
  'pandit.review_received': { hi: 'नई समीक्षा', en: 'New Review' },
  'admin.announcement': { hi: 'सूचना', en: 'Announcement' },
};

function formatNotificationDate(isoString?: string): string {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    return d.toLocaleDateString('en-IN', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return '';
  }
}

/**
 * Unknown-safe lookups.
 *
 * `notifications.type` is free-form TEXT, so a row can carry a type this build
 * does not know. Indexing the maps directly would yield `undefined` and throw
 * on `.color` / `.hi`. Everything below degrades to a generic icon and a
 * localized "Notification" label instead, while still rendering the stored
 * title and body.
 */
function getNotificationTypeIcon(type: string): { family: 'Ionicons' | 'MaterialCommunityIcons'; name: string; color: string } {
  return isKnownNotificationType(type) ? NOTIFICATION_TYPE_ICON[type] : UNKNOWN_NOTIFICATION_ICON;
}

function getNotificationTypeLabel(type: string, isHi: boolean): string {
  return isKnownNotificationType(type)
    ? TYPE_LABEL[type][isHi ? 'hi' : 'en']
    : UNKNOWN_NOTIFICATION_LABEL[isHi ? 'hi' : 'en'];
}

const BOOKING_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  'booking.confirmed',
  'booking.completed',
  'booking.payment_succeeded',
  'booking.payment_failed',
  'booking.rescheduled',
  'booking.cancelled',
  'booking.pandit_assigned',
  'booking.upcoming_reminder',
  'booking.ritual_reminder',
  'live.session_reminder',
  'pandit.assignment_update',
  'payment.refund_dispatched',
  'payment.refund_initiated',
  'payment.refund_failed',
  'payment.refund_processed',
]);

export const NotificationsScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const insets = useSafeAreaInsets();
  const { profile, role } = useAuth();
  const isPandit = role === 'pandit';
  const theme = useTheme();
  const { colors, spacing } = theme;
  // Module-scope StyleSheet uses primitive token literals (radius.sm=6, radius.full=999)
  // to avoid re-creating styles on every render; theme-driven colors/spacing stay inline.
  const { language, t } = useLanguage();
  const isHi = language === 'hi';

  const [showMarkAllButton, setShowMarkAllButton] = useState(false);

  const userId = profile?.id ?? null;

  const {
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
  } = useNotifications(userId);

  useEffect(() => {
    setShowMarkAllButton(unreadCount > 0);
  }, [unreadCount]);

  const titleText = t('notifications.title');
  const emptyTitle = t('notifications.empty.title');
  const emptyDescription = t('notifications.empty.description');
  const emptyAction = t('notifications.empty.action');
  const loadingText = t('notifications.loading');
  const errorTitle = t('notifications.error.title');
  const errorDescription = t('notifications.error.description');
  const retryLabel = t('notifications.retry');
  const markReadCopy = t('notifications.markRead');
  const viewOlderLabel = isHi ? 'पुरानी सूचनाएं देखें' : 'View older';

  const retryOnLoadMore = useCallback(async () => {
    await refresh();
  }, [refresh]);

  const handleNotificationPress = useCallback(
    async (notification: NotificationListItem) => {
      await markAsRead(notification.id);

      const navTarget = getNavTarget(
        notification.type,
        notification.related_booking_id,
        isPandit,
      );
      if (!navTarget) return;

      const { screen, params } = navTarget;
      // `getNavTarget` only returns verified screen + param combos.
      (navigation.navigate as (screen: string, params?: Record<string, unknown>) => void)(screen, params);
    },
    [markAsRead, navigation, isPandit],
  );

  const handleEmptyAction = useCallback(() => {
    navigation.goBack();
  }, [navigation]);

  const handleRetry = useCallback(() => {
    void refresh();
  }, [refresh]);

  const handleMarkAll = useCallback(async () => {
    await markAllAsRead();
  }, [markAllAsRead]);

  const renderNotificationItem = useCallback(
    (notification: NotificationListItem) => {
      const iconConfig = getNotificationTypeIcon(notification.type);
      const typeLabel = getNotificationTypeLabel(notification.type, isHi);
      const dateLabel = formatNotificationDate(notification.created_at);
      // Stored title/body are the English source of truth; Hindi copy is
      // resolved client-side by type so no extra DB columns are needed.
      const localized = localizeNotification(notification, language);
      const displayTitle = localized.title ?? typeLabel;
      const displayBody = localized.body ?? '';

      return (
        <Pressable
          onPress={() => handleNotificationPress(notification)}
          style={({ pressed }) => [
            styles.notificationCard,
            {
              backgroundColor: notification.isUnread ? colors.surfaceCard : colors.surfaceSubtle,
              borderLeftColor: notification.isUnread ? colors.brandPrimary : colors.borderDefault,
              borderLeftWidth: notification.isUnread ? 3 : 1,
            },
            pressed && { backgroundColor: colors.surfaceBase },
          ]}
          accessibilityRole="button"
          accessibilityState={{ selected: !!notification.isUnread }}
          testID={`notification-${notification.id}`}
        >
          <View style={styles.notificationIconWrap}>
            <View style={[styles.notificationIconBg, { backgroundColor: iconConfig.color + '1A' }]}>
              <Ionicons name={iconConfig.name} size={20} color={iconConfig.color} />
            </View>
          </View>

          <View style={styles.notificationContent}>
            <View style={styles.notificationTopRow}>
              <Text style={[styles.notificationTypeLabel, { color: colors.textMuted }]} numberOfLines={1}>
                {typeLabel}
              </Text>
              {notification.isUnread ? (
                <VBadge
                  variant="dot"
                  color="brand"
                  size="sm"
                  accessibilityLabel="Unread notification"
                  testID={`notification-unread-indicator-${notification.id}`}
                />
              ) : null}
            </View>

            <VText variant="titleMedium" style={styles.notificationTitle} numberOfLines={1}>
              {displayTitle}
            </VText>

            <VText variant="bodyMedium" color={colors.textMuted} style={styles.notificationBody} numberOfLines={2}>
              {displayBody}
            </VText>

            {dateLabel ? (
              <Text style={[styles.notificationDate, { color: colors.textMuted }]}>
                {dateLabel}
              </Text>
            ) : null}
          </View>
        </Pressable>
      );
    },
    [colors, isHi, language, handleNotificationPress],
  );

  if (error && notifications.length === 0 && !loading) {
    return (
      <View style={[styles.screenBase, { backgroundColor: colors.surfaceBase }]}>
        <View style={[styles.header, { paddingTop: insets.top }]}>
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={styles.backButton}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Ionicons name="chevron-back" size={24} color={colors.textPrimary} />
          </TouchableOpacity>
          <VText variant="headlineMedium" style={styles.headerTitle}>
            {titleText}
          </VText>
        </View>

        <VErrorState
          title={errorTitle}
          message={errorDescription}
          onRetry={handleRetry}
          style={styles.errorContainer}
        />
      </View>
    );
  }

  return (
    <View style={[styles.screenBase, { backgroundColor: colors.surfaceBase }]}>
      <View style={[styles.header, { paddingTop: insets.top }]}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Ionicons name="chevron-back" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <VText variant="headlineMedium" style={styles.headerTitle}>
          {titleText}
        </VText>
        {showMarkAllButton ? (
          <TouchableOpacity
            onPress={handleMarkAll}
            style={styles.markAllButton}
            accessibilityRole="button"
            accessibilityLabel={markReadCopy}
            testID="mark-all-read-button"
          >
            <VText variant="labelLarge" color={colors.brandPrimary}>
              {markReadCopy}
            </VText>
          </TouchableOpacity>
        ) : null}
      </View>

      {loading && notifications.length === 0 ? (
        <View style={styles.loadingContainer}>
          <VText variant="bodyLarge" color={colors.textMuted} style={styles.loadingText}>
            {loadingText}
          </VText>
        </View>
      ) : (
        <ScrollView
          style={styles.listContainer}
          contentContainerStyle={[
            styles.listContent,
            { paddingBottom: insets.bottom + 100 },
          ]}
          showsVerticalScrollIndicator
        >
          {notifications.length === 0 && !loading ? (
            <VEmptyState
              title={emptyTitle}
              description={emptyDescription}
              actionTitle={emptyAction}
              onAction={handleEmptyAction}
              style={styles.emptyState}
            />
          ) : (
            <>
              {notifications.map((notification) => (
                <View key={notification.id} style={styles.notificationItem}>
                  {renderNotificationItem(notification)}
                </View>
              ))}
              {hasMore ? (
                <View style={styles.loadMore}>
                  <Pressable
                    onPress={loadNextPage}
                    style={styles.loadMoreButton}
                    disabled={loading}
                    accessibilityRole="button"
                    accessibilityLabel="Load more notifications"
                  >
                    <VText variant="labelLarge" color={colors.brandPrimary}>
                      {loading ? loadingText : viewOlderLabel}
                    </VText>
                  </Pressable>
                </View>
              ) : null}
            </>
          )}
        </ScrollView>
      )}
    </View>
  );
};

/**
 * Resolves a deep link for a notification.
 *
 * Accepts `string` because the stored type is free-form: an unknown type
 * returns `null`, which leaves the row non-navigable rather than routing to a
 * screen that may not exist.
 *
 * Known limitation: kundli rows are written with `related_booking_id = NULL`
 * (that column references `bookings`, and a kundli order is not a booking), so
 * `kundli.order_status` always opens the `KundliOrders` list rather than the
 * specific order. Fixing that needs a schema-level order reference and is out
 * of scope for client readiness.
 *
 * Pandit mode matters twice: the same booking notification must open
 * `PanditBookingDetail` for a pandit, and the pandit-only types resolve to
 * screens that only exist in the Pandit stack. A type the current stack cannot
 * reach returns `null` so the row stays non-navigable instead of throwing a
 * "screen not found" navigation error.
 */
const ASTROLOGY_CUSTOMER_TYPES: ReadonlySet<string> = new Set([
  'astrology.subscription_expiring',
  'astrology.subscription_activated',
  'astrology.subscription_expired',
  'astrology.subscription_cancelled',
  'astrology.daily_ready',
]);

const PANDIT_SCREEN_TYPES: ReadonlySet<string> = new Set([
  'kundli.assigned',
  'pandit.bank_verified',
  'pandit.bank_rejected',
  'pandit.temple_approved',
  'pandit.temple_rejected',
  'pandit.account_suspended',
  'pandit.account_reactivated',
  'pandit.payout_paid',
  'pandit.review_received',
]);

function getNavTarget(
  type: string,
  relatedBookingId: string | null,
  isPandit: boolean,
): { screen: string; params?: Record<string, unknown> } | null {
  if (BOOKING_NOTIFICATION_TYPES.has(type)) {
    if (isPandit) {
      if (relatedBookingId) {
        return { screen: 'PanditBookingDetail', params: { bookingId: relatedBookingId } };
      }
      return { screen: 'PanditBookings' };
    }
    if (relatedBookingId) {
      return { screen: 'BookingDetail', params: { bookingId: relatedBookingId } };
    }
    return { screen: 'Bookings' };
  }
  // Astrology notifications are customer-only: the subscription row and the
  // Daily Horoscope entitlement belong to the customer, so a Pandit-mode user
  // gets no navigation rather than a screen their stack does not mount.
  if (isPandit && ASTROLOGY_CUSTOMER_TYPES.has(type)) {
    return null;
  }
  if (type === 'astrology.subscription_expiring'
      || type === 'astrology.subscription_activated'
      || type === 'astrology.subscription_expired'
      || type === 'astrology.subscription_cancelled') {
    return { screen: 'AstrologySubscription' };
  }
  if (type === 'astrology.daily_ready') {
    return { screen: 'DailyHoroscope' };
  }
  if (type === 'kundli.order_status') {
    if (relatedBookingId) {
      return { screen: 'KundliDetail', params: { orderId: relatedBookingId } };
    }
    return { screen: 'KundliOrders' };
  }
  // Applicant outcomes: the status screen belongs to the customer stack, so it
  // is reachable only while the applicant is in customer mode. An approved
  // pandit gets the dashboard instead.
  if (type === 'pandit.application_approved') {
    return { screen: isPandit ? 'PanditDashboard' : 'PanditApplicationStatus' };
  }
  if (type === 'pandit.application_rejected' || type === 'pandit.documents_action_required') {
    return isPandit ? null : { screen: 'PanditApplicationStatus' };
  }
  if (isPandit && PANDIT_SCREEN_TYPES.has(type)) {
    const target = NOTIFICATION_NAV_MAP[type as NotificationType];
    if (target) return { screen: target.screen, params: target.params };
  }
  return null;
}

const styles = StyleSheet.create({
  screenBase: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(0,0,0,0.06)',
  },
  backButton: {
    marginRight: 8,
    padding: 4,
  },
  headerTitle: {
    flex: 1,
  },
  markAllButton: {
    padding: 4,
  },
  errorContainer: {
    paddingHorizontal: 24,
    paddingTop: 40,
    paddingBottom: 40,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 80,
  },
  loadingText: {
    textAlign: 'center',
  },
  listContainer: {
    flex: 1,
  },
  listContent: {
    padding: 16,
  },
  emptyState: {
    paddingVertical: 40,
  },
  notificationItem: {
    marginBottom: 10,
  },
  notificationCard: {
    flexDirection: 'row',
    padding: 14,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.06)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  notificationIconWrap: {
    marginRight: 12,
  },
  notificationIconBg: {
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notificationContent: {
    flex: 1,
    justifyContent: 'center',
  },
  notificationTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  notificationTypeLabel: {
    flex: 1,
    fontSize: 12,
    lineHeight: 15,
    marginRight: 8,
  },
  notificationTitle: {
    fontWeight: '600',
    marginBottom: 2,
  },
  notificationBody: {
    lineHeight: 18,
    marginBottom: 4,
  },
  notificationDate: {
    fontSize: 12,
    lineHeight: 15,
  },
  loadMore: {
    alignItems: 'center',
    marginTop: 12,
    marginBottom: 8,
  },
  loadMoreButton: {
    paddingVertical: 6,
  },
});
