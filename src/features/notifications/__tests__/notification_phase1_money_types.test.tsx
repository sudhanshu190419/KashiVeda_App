// src/features/notifications/__tests__/notification_phase1_money_types.test.tsx
//
// Coverage Phase 1 — client support for the money/trust notification types that
// migration 085 produces. Written before the database producers, as required.
//
//   booking.payment_failed       (existing union member, never produced until 085)
//   booking.payment_succeeded    (existing union member, never produced until 085)
//   payment.refund_initiated     (new)
//   payment.refund_failed        (new)
//   booking.completed            (new)

import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

import { localizeNotification, NOTIFICATION_COPY } from '../notificationCopy';
import { NotificationsScreen } from '../screens/NotificationsScreen';
import { isKnownNotificationType, NOTIFICATION_NAV_MAP } from '../types';
import type { NotificationListItem, NotificationType } from '../types';

const NEW_TYPES: NotificationType[] = [
  'booking.payment_failed',
  'booking.payment_succeeded',
  'payment.refund_initiated',
  'payment.refund_failed',
  'booking.completed',
];

let mockLanguage: 'hi' | 'en' = 'en';
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockMarkAsRead = jest.fn();

function item(overrides: Partial<NotificationListItem> & { id: string }): NotificationListItem {
  const { id, ...rest } = overrides;
  return {
    id,
    recipient_id: 'user-a',
    channel: 'in_app',
    type: 'booking.confirmed',
    title: 'Puja Booking Confirmed',
    body: 'Your Puja booking has been confirmed successfully.',
    related_booking_id: 'booking-1',
    status: 'sent',
    provider_message_id: null,
    sent_at: '2026-01-15T10:00:00.000Z',
    read_at: null,
    created_at: '2026-01-15T10:00:00.000Z',
    isUnread: true,
    ...rest,
  } as NotificationListItem;
}

const mockItems: NotificationListItem[] = [
  item({
    id: 'n-failed',
    type: 'booking.payment_failed',
    title: 'Payment Not Completed',
    body: 'Your booking payment was not completed before the checkout expired. If any amount was deducted, it will be refunded automatically.',
    related_booking_id: 'booking-7',
  }),
  item({
    id: 'n-succeeded',
    type: 'booking.payment_succeeded',
    title: 'Balance Payment Received',
    body: 'Your remaining dakshina balance has been received successfully.',
    related_booking_id: 'booking-8',
  }),
  item({
    id: 'n-refund-initiated',
    type: 'payment.refund_initiated',
    title: 'Refund Initiated',
    body: 'Your refund has been initiated. It will be credited to your original payment method within 5-7 business days.',
    related_booking_id: 'booking-9',
  }),
  item({
    id: 'n-refund-failed',
    type: 'payment.refund_failed',
    title: 'Refund Update Needed',
    body: 'We could not complete your refund automatically. Our support team will contact you to finish it.',
    related_booking_id: 'booking-10',
  }),
  item({
    id: 'n-completed',
    type: 'booking.completed',
    title: 'Puja Completed',
    body: 'Your puja has been completed. Thank you for choosing Kashi Veda.',
    related_booking_id: 'booking-11',
  }),
];

jest.mock('../hooks', () => ({
  useNotifications: () => ({
    notifications: mockItems,
    loading: false,
    refreshing: false,
    error: null,
    unreadCount: mockItems.length,
    hasMore: false,
    loadNextPage: jest.fn(),
    refresh: jest.fn(),
    markAsRead: mockMarkAsRead,
    markAllAsRead: jest.fn(),
  }),
}));

jest.mock('../../auth/AuthContext', () => ({
  __esModule: true,
  useAuth: () => ({ profile: { id: 'user-a' } }),
}));

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return {
    ...actual,
    useNavigation: () => ({
      navigate: mockNavigate,
      goBack: mockGoBack,
      isFocused: () => true,
      addListener: jest.fn(() => jest.fn()),
    }),
  };
});

jest.mock('react-native-safe-area-context', () => ({
  __esModule: true,
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

jest.mock('../../../shared/theme/index', () => {
  const colors = {
    brandPrimary: '#C45A04',
    surfaceBase: '#FFFFFF',
    surfaceCard: '#FFFDF8',
    surfaceSubtle: '#F5EFE6',
    textPrimary: '#2A1F1A',
    textMuted: '#6B5B4F',
    borderDefault: '#EFE3D5',
  };
  const typography = {
    headlineMedium: { fontSize: 28, lineHeight: 36 },
    titleMedium: { fontSize: 16, lineHeight: 24 },
    bodyMedium: { fontSize: 14, lineHeight: 20 },
    bodyLarge: { fontSize: 16, lineHeight: 24 },
    labelLarge: { fontSize: 14, lineHeight: 20 },
  };
  return {
    __esModule: true,
    useTheme: () => ({
      colors,
      spacing: { xxs: 2, xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 40, touch: 48 },
      radii: { sm: 6, md: 12, lg: 18, full: 999 },
      typography,
      isDark: false,
      mode: 'light',
    }),
    ThemeProvider: ({ children }: any) => children,
    getDevanagariTextStyle: (variant: string) =>
      typography[variant as keyof typeof typography] ?? typography.bodyMedium,
    getDevanagariLineHeight: (fontSize: number) => Math.max(fontSize * 1.6, 19.2),
    MIN_FONT_SIZE: 12,
  };
});

jest.mock('../../../shared/i18n/index', () => ({
  __esModule: true,
  useLanguage: () => ({
    language: mockLanguage,
    t: (key: string) => key,
    pick: (hi: string, en: string) => (mockLanguage === 'hi' ? hi : en),
  }),
  LanguageProvider: ({ children }: any) => children,
}));

jest.mock('../../../shared/components/index', () => {
  const R = require('react');
  const { Text, View } = require('react-native');
  const VText = ({ children, ...rest }: any) => R.createElement(Text, rest, children);
  return {
    __esModule: true,
    VText,
    VBadge: () => R.createElement(View, null),
    VEmptyState: () => R.createElement(View, null),
    VErrorState: () => R.createElement(View, null),
  };
});

jest.mock('react-native-vector-icons/Ionicons', () => {
  const R = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: ({ name }: { name: string }) =>
      R.createElement(View, { testID: `icon-${name}` }),
  };
});

function render(): ReactTestRenderer.ReactTestRenderer {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    renderer = ReactTestRenderer.create(<NotificationsScreen />);
  });
  return renderer;
}

function extractText(node: any): string {
  function collect(n: any): string {
    if (!n) return '';
    if (typeof n === 'string' || typeof n === 'number') return String(n);
    if (Array.isArray(n)) return n.map(collect).join(' ');
    if (n.children) return collect(n.children);
    if (n.props && n.props.children) return collect(n.props.children);
    return '';
  }
  return collect(node).replace(/\s+/g, ' ').trim();
}

async function press(
  renderer: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  const node = renderer.root.findAll(
    (n: any) => typeof n.props?.onPress === 'function' && n.props?.testID === testID,
  )[0];
  expect(node).toBeDefined();
  await act(async () => {
    await node.props.onPress();
  });
}

describe('Phase 1 client support — money and trust types', () => {
  beforeEach(() => {
    mockLanguage = 'en';
    mockNavigate.mockClear();
    mockMarkAsRead.mockClear();
  });

  it('declares every new type in the known vocabulary and nav map', () => {
    for (const type of NEW_TYPES) {
      expect(isKnownNotificationType(type)).toBe(true);
      expect(NOTIFICATION_NAV_MAP[type]).not.toBeNull();
      expect(NOTIFICATION_NAV_MAP[type]!.screen).toBe('BookingDetail');
    }
  });

  it('ships English and Hindi copy for every new type', () => {
    for (const type of NEW_TYPES) {
      const copy = NOTIFICATION_COPY[type];
      expect(copy).toBeDefined();
      expect(copy!.title.en.length).toBeGreaterThan(0);
      expect(copy!.title.hi.length).toBeGreaterThan(0);
      expect(copy!.bodies.length).toBeGreaterThan(0);
      for (const body of copy!.bodies) {
        expect(body.hi).not.toBe(body.en);
      }
    }
  });

  it('localizes all four payment-not-completed bodies', () => {
    const bodies = NOTIFICATION_COPY['booking.payment_failed']!.bodies;
    expect(bodies).toHaveLength(4);
    for (const variant of bodies) {
      const result = localizeNotification(
        { type: 'booking.payment_failed', title: 'Payment Not Completed', body: variant.en },
        'hi',
      );
      expect(result.title).toBe('भुगतान पूरा नहीं हुआ');
      expect(result.body).toBe(variant.hi);
    }
  });

  it('localizes the success, completion and refund bodies', () => {
    const cases: Array<[NotificationType, string, string]> = [
      [
        'booking.payment_succeeded',
        'Your remaining dakshina balance has been received successfully.',
        'आपका शेष दक्षिणा बैलेंस सफलतापूर्वक प्राप्त हो गया है।',
      ],
      [
        'booking.completed',
        'Your puja has been completed. Thank you for choosing Kashi Veda.',
        'आपकी पूजा संपन्न हो गई है। काशी वेद चुनने के लिए धन्यवाद।',
      ],
      [
        'payment.refund_initiated',
        'Your refund has been initiated. It will be credited to your original payment method within 5-7 business days.',
        'आपका रिफंड शुरू कर दिया गया है। यह 5-7 कार्य दिवसों में आपके मूल भुगतान माध्यम में जमा हो जाएगा।',
      ],
      [
        'payment.refund_failed',
        'We could not complete your refund automatically. Our support team will contact you to finish it.',
        'हम आपका रिफंड स्वतः पूरा नहीं कर सके। हमारी सहायता टीम इसे पूरा करने के लिए आपसे संपर्क करेगी।',
      ],
    ];
    for (const [type, en, hi] of cases) {
      expect(localizeNotification({ type, title: 'x', body: en }, 'hi').body).toBe(hi);
      expect(localizeNotification({ type, title: 'x', body: en }, 'en').body).toBe(en);
    }
  });

  it('renders every new type with its stored title and body', () => {
    const text = extractText(render().toJSON());
    expect(text).toContain('Payment Not Completed');
    expect(text).toContain('Balance Payment Received');
    expect(text).toContain('Refund Initiated');
    expect(text).toContain('Refund Update Needed');
    expect(text).toContain('Puja Completed');
  });

  it('uses a distinct, non-generic icon for each new type', () => {
    const renderer = render();
    const iconIds = renderer.root
      .findAll((n: any) => typeof n.props?.testID === 'string')
      .map((n: any) => n.props.testID as string)
      .filter((id) => id.startsWith('icon-'));
    expect(iconIds).toContain('icon-alert-circle'); // payment failed
    expect(iconIds).toContain('icon-checkmark-circle'); // balance received
    expect(iconIds).toContain('icon-cash-outline'); // refund initiated
    expect(iconIds).toContain('icon-checkmark-done-circle'); // completed
    expect(iconIds).not.toContain('icon-notifications'); // no generic fallback
  });

  it.each([
    ['payment.refund_initiated', 'n-refund-initiated', 'booking-9'],
    ['booking.payment_succeeded', 'n-succeeded', 'booking-8'],
    ['booking.completed', 'n-completed', 'booking-11'],
    ['booking.payment_failed', 'n-failed', 'booking-7'],
  ])('%s navigates to BookingDetail with related_booking_id', async (_type, id, bookingId) => {
    const renderer = render();
    await press(renderer, `notification-${id}`);
    expect(mockNavigate).toHaveBeenCalledWith('BookingDetail', { bookingId });
  });

  it('keeps the existing refund-processed behaviour unchanged', async () => {
    expect(isKnownNotificationType('payment.refund_processed')).toBe(true);
    expect(NOTIFICATION_COPY['payment.refund_processed']!.bodies[0].hi).toBe(
      'आपका रिफंड सफलतापूर्वक पूरा कर दिया गया है।',
    );
  });

  it('still renders the unknown-type fallback alongside the new types', () => {
    // Phase 0 behaviour must survive the added vocabulary.
    expect(isKnownNotificationType('booking.upcoming_reminder')).toBe(true);
    expect(isKnownNotificationType('something.new')).toBe(false);
    expect(localizeNotification({ type: 'something.new', title: 't', body: 'b' }, 'hi')).toEqual({
      title: 't',
      body: 'b',
    });
  });
});
