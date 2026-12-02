// src/features/notifications/types.ts

export type NotificationChannel = 'in_app' | 'push' | 'whatsapp' | 'email';

export type NotificationType =
  | 'booking.confirmed'
  | 'booking.completed'
  | 'booking.payment_succeeded'
  | 'booking.payment_failed'
  | 'booking.rescheduled'
  | 'booking.cancelled'
  | 'booking.pandit_assigned'
  | 'booking.upcoming_reminder'
  | 'booking.ritual_reminder'
  | 'live.session_reminder'
  | 'astrology.subscription_expiring'
  | 'astrology.subscription_activated'
  | 'astrology.subscription_expired'
  | 'astrology.subscription_cancelled'
  | 'astrology.daily_ready'
  | 'pandit.assignment_update'
  | 'payment.refund_dispatched'
  | 'payment.refund_initiated'
  | 'payment.refund_failed'
  | 'payment.refund_processed'
  | 'kundli.order_status'
  | 'kundli.assigned'
  | 'pandit.application_approved'
  | 'pandit.application_rejected'
  | 'pandit.documents_action_required'
  | 'pandit.bank_verified'
  | 'pandit.bank_rejected'
  | 'pandit.temple_approved'
  | 'pandit.temple_rejected'
  | 'pandit.account_suspended'
  | 'pandit.account_reactivated'
  | 'pandit.payout_paid'
  | 'pandit.review_received'
  | 'admin.announcement';

export type NotificationStatus = 'queued' | 'sent' | 'failed' | 'read';

export interface Notification {
  id: string;
  recipient_id: string;
  channel: NotificationChannel;
  type: NotificationType;
  title: string | null;
  body: string;
  related_booking_id: string | null;
  status: NotificationStatus;
  provider_message_id: string | null;
  sent_at: string | null;
  read_at: string | null;
  created_at: string;
}

export interface NotificationListItem extends Notification {
  isUnread: boolean;
}

export interface NotificationsPage {
  items: NotificationListItem[];
  totalCount: number;
  hasMore: boolean;
}

export interface NotificationNavTarget {
  screen: string;
  params?: Record<string, unknown>;
}

/**
 * The type vocabulary the client can render today.
 *
 * `public.notifications.type` is free-form TEXT in PostgreSQL, so a stored row
 * may legitimately carry a type this union does not know (a producer shipped
 * ahead of the app, or a future event). Rendering code must therefore treat
 * every lookup as "known or fallback" — see `isKnownNotificationType` and the
 * fallback helpers in `screens/NotificationsScreen.tsx`. The union itself stays
 * strict so the client cannot *emit* an undeclared type internally.
 */
export const NOTIFICATION_NAV_MAP: Readonly<Record<NotificationType, NotificationNavTarget | null>> = {
  'booking.confirmed': { screen: 'BookingDetail', params: { bookingId: null } },
  'booking.completed': { screen: 'BookingDetail', params: { bookingId: null } },
  'booking.payment_succeeded': { screen: 'BookingDetail', params: { bookingId: null } },
  'booking.payment_failed': { screen: 'BookingDetail', params: { bookingId: null } },
  'booking.rescheduled': { screen: 'BookingDetail', params: { bookingId: null } },
  'booking.cancelled': { screen: 'BookingDetail', params: { bookingId: null } },
  'booking.pandit_assigned': { screen: 'BookingDetail', params: { bookingId: null } },
  'booking.upcoming_reminder': { screen: 'BookingDetail', params: { bookingId: null } },
  'booking.ritual_reminder': { screen: 'BookingDetail', params: { bookingId: null } },
  // Phase 3 reminders (migration 087).
  //
  // A live reminder cannot deep-link into the LiveKit room: the room name,
  // token and server URL are minted by the session RPC, not stored in the
  // notification. It therefore opens the booking, which owns the join button —
  // the safe fallback for both the customer and the Pandit.
  'live.session_reminder': { screen: 'BookingDetail', params: { bookingId: null } },
  'astrology.subscription_expiring': { screen: 'AstrologySubscription' },
  // Phase 5 astrology lifecycle (migration 088). All three subscription events
  // open the customer's existing subscription screen; the daily availability
  // notification opens the existing Daily Horoscope screen. Both routes are
  // mounted in the customer stack only, so the screen's resolver returns null
  // for them in Pandit mode.
  'astrology.subscription_activated': { screen: 'AstrologySubscription' },
  'astrology.subscription_expired': { screen: 'AstrologySubscription' },
  'astrology.subscription_cancelled': { screen: 'AstrologySubscription' },
  'astrology.daily_ready': { screen: 'DailyHoroscope' },
  'pandit.assignment_update': { screen: 'BookingDetail', params: { bookingId: null } },
  'payment.refund_dispatched': { screen: 'BookingDetail', params: { bookingId: null } },
  'payment.refund_initiated': { screen: 'BookingDetail', params: { bookingId: null } },
  'payment.refund_failed': { screen: 'BookingDetail', params: { bookingId: null } },
  'payment.refund_processed': { screen: 'BookingDetail', params: { bookingId: null } },
  'kundli.order_status': { screen: 'KundliDetail', params: { orderId: null } },
  // Pandit-facing types (migration 086). Each target is a screen that really
  // exists in the Pandit stack; `PanditApplicationStatus` lives in the customer
  // stack because a rejected applicant is still a customer, and the screen
  // resolves the applicant's own row either way.
  'kundli.assigned': { screen: 'PanditKundli' },
  'pandit.application_approved': { screen: 'PanditApplicationStatus' },
  'pandit.application_rejected': { screen: 'PanditApplicationStatus' },
  'pandit.documents_action_required': { screen: 'PanditApplicationStatus' },
  'pandit.bank_verified': { screen: 'PanditPayoutSetup' },
  'pandit.bank_rejected': { screen: 'PanditPayoutSetup' },
  'pandit.temple_approved': { screen: 'PanditTemples' },
  'pandit.temple_rejected': { screen: 'PanditTemples' },
  'pandit.account_suspended': { screen: 'PanditProfile' },
  'pandit.account_reactivated': { screen: 'PanditProfile' },
  'pandit.payout_paid': { screen: 'PanditEarnings' },
  'pandit.review_received': { screen: 'PanditProfile' },
  'admin.announcement': null,
};

/**
 * Runtime guard for the closed set above.
 *
 * The nav map holds every known type, so it doubles as the registry: a type is
 * known exactly when it has an entry there (including known types with a `null`
 * target, such as `admin.announcement`).
 */
export function isKnownNotificationType(type: string): type is NotificationType {
  return Object.prototype.hasOwnProperty.call(NOTIFICATION_NAV_MAP, type);
}

/** Fallback label shown when a stored type is not in the known vocabulary. */
export const UNKNOWN_NOTIFICATION_LABEL = { hi: 'सूचना', en: 'Notification' } as const;

/** Fallback icon shown when a stored type is not in the known vocabulary. */
export const UNKNOWN_NOTIFICATION_ICON = {
  family: 'Ionicons',
  name: 'notifications',
  color: '#B45309',
} as const;
