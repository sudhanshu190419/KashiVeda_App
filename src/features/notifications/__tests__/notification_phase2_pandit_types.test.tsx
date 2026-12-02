// src/features/notifications/__tests__/notification_phase2_pandit_types.test.tsx
//
// Coverage Phase 2 — client support for the Pandit lifecycle notification types
// that migration 086 produces. Written before the database producers.
//
//   kundli.assigned
//   pandit.application_approved        pandit.application_rejected
//   pandit.documents_action_required
//   pandit.bank_verified               pandit.bank_rejected
//   pandit.temple_approved             pandit.temple_rejected
//   pandit.account_suspended           pandit.account_reactivated
//   pandit.payout_paid                 pandit.review_received
//
// Two roles share this screen: a customer (unchanged behaviour) and a pandit
// (booking rows open PanditBookingDetail, pandit-only rows open Pandit screens).

import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

import { localizeNotification, NOTIFICATION_COPY } from '../notificationCopy';
import { NotificationsScreen } from '../screens/NotificationsScreen';
import { isKnownNotificationType, NOTIFICATION_NAV_MAP } from '../types';
import type { NotificationListItem, NotificationType } from '../types';

const PANDIT_TYPES: NotificationType[] = [
  'kundli.assigned',
  'pandit.application_approved',
  'pandit.application_rejected',
  'pandit.documents_action_required',
  'pandit.bank_verified',
  'pandit.bank_rejected',
  'pandit.temple_approved',
  'pandit.temple_rejected',
  'pandit.account_suspended',
  'pandit.account_reactivated',
  'pandit.payout_paid',
  'pandit.review_received',
];

let mockLanguage: 'hi' | 'en' = 'en';
let mockRole: 'customer' | 'pandit' = 'pandit';
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockMarkAsRead = jest.fn();

function item(overrides: Partial<NotificationListItem> & { id: string }): NotificationListItem {
  const { id, ...rest } = overrides;
  return {
    id,
    recipient_id: 'pandit-user',
    channel: 'in_app',
    type: 'kundli.assigned',
    title: 'New Kundli Assigned',
    body: 'A new Kundli order has been assigned to you. Open your Kundli queue to review it.',
    related_booking_id: null,
    status: 'sent',
    provider_message_id: null,
    sent_at: '2026-02-01T10:00:00.000Z',
    read_at: null,
    created_at: '2026-02-01T10:00:00.000Z',
    isUnread: true,
    ...rest,
  } as NotificationListItem;
}

const mockItems: NotificationListItem[] = [
  item({ id: 'n-approved', type: 'pandit.application_approved', title: 'Application Approved', body: 'Congratulations! Your Pandit application has been approved.' }),
  item({ id: 'n-rejected', type: 'pandit.application_rejected', title: 'Application Not Approved', body: 'Your Pandit application was not approved. Reason: Documents were unreadable.' }),
  item({ id: 'n-documents', type: 'pandit.documents_action_required', title: 'Document Action Required', body: 'One of your submitted documents needs attention. Please review and upload it again.' }),
  item({ id: 'n-bank-verified', type: 'pandit.bank_verified', title: 'Bank Account Verified', body: 'Your payout bank account has been verified. You can now receive payouts.' }),
  item({ id: 'n-bank-rejected', type: 'pandit.bank_rejected', title: 'Bank Verification Failed', body: 'Your payout bank account could not be verified. Please update your bank details and try again.' }),
  item({ id: 'n-temple-approved', type: 'pandit.temple_approved', title: 'Temple Association Approved', body: 'Temple association approved: Kashi Vishwanath Temple.' }),
  item({ id: 'n-temple-rejected', type: 'pandit.temple_rejected', title: 'Temple Association Not Approved', body: 'Temple association not approved: Kashi Vishwanath Temple.' }),
  item({ id: 'n-suspended', type: 'pandit.account_suspended', title: 'Account Suspended', body: 'Your Pandit account has been suspended. Please contact Kashi Veda support for details.' }),
  item({ id: 'n-reactivated', type: 'pandit.account_reactivated', title: 'Account Reactivated', body: 'Your Pandit account has been reactivated. You can receive bookings again.' }),
  item({ id: 'n-payout', type: 'pandit.payout_paid', title: 'Payout Marked Paid', body: 'Your payout has been marked as paid: ₹1250.00' }),
  item({ id: 'n-review', type: 'pandit.review_received', title: 'New Customer Review', body: 'You received a new customer review. Open your profile to read it.' }),
  item({ id: 'n-assigned', type: 'kundli.assigned', title: 'New Kundli Assigned', body: 'A new Kundli order has been assigned to you. Open your Kundli queue to review it.' }),
  item({ id: 'n-booking', type: 'booking.pandit_assigned', title: 'New Booking Assigned', body: 'A new Puja booking has been assigned to you. KV-123.', related_booking_id: 'booking-42' }),
  // A stored row can legitimately carry a type this build does not know (a
  // producer shipped ahead of the app), so the fixture casts past the union.
  item({ id: 'n-mystery', type: 'pandit.something_new' as NotificationType, title: 'Stored Title', body: 'Stored body text.' }),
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
  useAuth: () => ({ profile: { id: 'pandit-user' }, role: mockRole }),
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
    default: ({ name }: { name: string }) => R.createElement(View, { testID: `icon-${name}` }),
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

describe('Phase 2 client support — Pandit lifecycle types', () => {
  beforeEach(() => {
    mockLanguage = 'en';
    mockRole = 'pandit';
    mockNavigate.mockClear();
    mockMarkAsRead.mockClear();
  });

  it('declares every Pandit lifecycle type in the known vocabulary', () => {
    for (const type of PANDIT_TYPES) {
      expect(isKnownNotificationType(type)).toBe(true);
      expect(NOTIFICATION_NAV_MAP[type]).not.toBeNull();
      expect(NOTIFICATION_NAV_MAP[type]!.screen.length).toBeGreaterThan(0);
    }
  });

  it('maps each type to a screen that exists in the app', () => {
    const expected: Record<string, string> = {
      'kundli.assigned': 'PanditKundli',
      'pandit.application_approved': 'PanditApplicationStatus',
      'pandit.application_rejected': 'PanditApplicationStatus',
      'pandit.documents_action_required': 'PanditApplicationStatus',
      'pandit.bank_verified': 'PanditPayoutSetup',
      'pandit.bank_rejected': 'PanditPayoutSetup',
      'pandit.temple_approved': 'PanditTemples',
      'pandit.temple_rejected': 'PanditTemples',
      'pandit.account_suspended': 'PanditProfile',
      'pandit.account_reactivated': 'PanditProfile',
      'pandit.payout_paid': 'PanditEarnings',
      'pandit.review_received': 'PanditProfile',
    };
    for (const [type, screen] of Object.entries(expected)) {
      expect(NOTIFICATION_NAV_MAP[type as NotificationType]!.screen).toBe(screen);
    }
  });

  it('ships English and Hindi titles and bodies for every type', () => {
    for (const type of PANDIT_TYPES) {
      const copy = NOTIFICATION_COPY[type];
      expect(copy).toBeDefined();
      expect(copy!.title.en.length).toBeGreaterThan(0);
      expect(copy!.title.hi.length).toBeGreaterThan(0);
      expect(copy!.bodies.length).toBeGreaterThan(0);
      for (const body of copy!.bodies) {
        expect(body.en.length).toBeGreaterThan(0);
        expect(body.hi.length).toBeGreaterThan(0);
        expect(body.hi).not.toBe(body.en);
      }
    }
  });

  it('localizes the static bodies', () => {
    const cases: Array<[NotificationType, string, string]> = [
      [
        'pandit.application_approved',
        'Congratulations! Your Pandit application has been approved.',
        'बधाई हो! आपका पंडित आवेदन स्वीकृत हो गया है।',
      ],
      [
        'pandit.documents_action_required',
        'One of your submitted documents needs attention. Please review and upload it again.',
        'आपके द्वारा जमा किए गए एक दस्तावेज़ पर ध्यान देने की आवश्यकता है। कृपया उसे जाँचकर फिर से अपलोड करें।',
      ],
      [
        'pandit.bank_verified',
        'Your payout bank account has been verified. You can now receive payouts.',
        'आपका भुगतान बैंक खाता सत्यापित हो गया है। अब आप भुगतान प्राप्त कर सकते हैं।',
      ],
      [
        'pandit.account_suspended',
        'Your Pandit account has been suspended. Please contact Kashi Veda support for details.',
        'आपका पंडित खाता निलंबित कर दिया गया है। विवरण के लिए कृपया काशी वेद सहायता से संपर्क करें।',
      ],
      [
        'kundli.assigned',
        'A new Kundli order has been assigned to you. Open your Kundli queue to review it.',
        'आपको एक नया कुंडली ऑर्डर सौंपा गया है। समीक्षा के लिए अपनी कुंडली सूची खोलें।',
      ],
      [
        'pandit.review_received',
        'You received a new customer review. Open your profile to read it.',
        'आपको एक नई ग्राहक समीक्षा मिली है। पढ़ने के लिए अपनी प्रोफ़ाइल खोलें।',
      ],
    ];
    for (const [type, en, hi] of cases) {
      expect(localizeNotification({ type, title: 'x', body: en }, 'en').body).toBe(en);
      expect(localizeNotification({ type, title: 'x', body: en }, 'hi').body).toBe(hi);
    }
  });

  it('keeps the variable part of prefixed bodies verbatim in Hindi', () => {
    expect(
      localizeNotification(
        { type: 'pandit.application_rejected', title: 'x', body: 'Your Pandit application was not approved. Reason: blurry ID' },
        'hi',
      ).body,
    ).toBe('आपका पंडित आवेदन स्वीकृत नहीं हुआ। कारण: blurry ID');

    expect(
      localizeNotification(
        { type: 'pandit.temple_approved', title: 'x', body: 'Temple association approved: Kashi Vishwanath Temple.' },
        'hi',
      ).body,
    ).toBe('मंदिर संबंध स्वीकृत: Kashi Vishwanath Temple.');

    expect(
      localizeNotification(
        { type: 'pandit.payout_paid', title: 'x', body: 'Your payout has been marked as paid: ₹1250.00' },
        'hi',
      ).body,
    ).toBe('आपका भुगतान सफलतापूर्वक दर्ज किया गया: ₹1250.00');
  });

  it('renders every Pandit type with its stored title and body', () => {
    const text = extractText(render().toJSON());
    for (const expected of [
      'Application Approved',
      'Application Not Approved',
      'Document Action Required',
      'Bank Account Verified',
      'Bank Verification Failed',
      'Temple Association Approved',
      'Temple Association Not Approved',
      'Account Suspended',
      'Account Reactivated',
      'Payout Marked Paid',
      'New Customer Review',
      'New Kundli Assigned',
    ]) {
      expect(text).toContain(expected);
    }
  });

  it('gives every Pandit type a distinct, non-generic icon', () => {
    const iconIds = render()
      .root.findAll((n: any) => typeof n.props?.testID === 'string')
      .map((n: any) => n.props.testID as string)
      .filter((id) => id.startsWith('icon-'));
    for (const icon of [
      'icon-shield-checkmark',
      'icon-shield-outline',
      'icon-document-text',
      'icon-card',
      'icon-card-outline',
      'icon-business',
      'icon-business-outline',
      'icon-lock-closed',
      'icon-lock-open',
      'icon-wallet',
      'icon-chatbubble-ellipses',
      'icon-star',
    ]) {
      expect(iconIds).toContain(icon);
    }
  });

  it('shows Hindi entity labels and copy when the language is Hindi', () => {
    mockLanguage = 'hi';
    const text = extractText(render().toJSON());
    expect(text).toContain('आवेदन स्वीकृत');
    expect(text).toContain('बैंक खाता सत्यापित');
    expect(text).toContain('आपका भुगतान सफलतापूर्वक दर्ज किया गया: ₹1250.00');
  });

  it('routes a pandit booking notification to PanditBookingDetail', async () => {
    const renderer = render();
    await press(renderer, 'notification-n-booking');
    expect(mockNavigate).toHaveBeenCalledWith('PanditBookingDetail', { bookingId: 'booking-42' });
  });

  it.each([
    ['pandit.bank_verified', 'n-bank-verified', 'PanditPayoutSetup'],
    ['pandit.bank_rejected', 'n-bank-rejected', 'PanditPayoutSetup'],
    ['pandit.temple_approved', 'n-temple-approved', 'PanditTemples'],
    ['pandit.temple_rejected', 'n-temple-rejected', 'PanditTemples'],
    ['pandit.account_suspended', 'n-suspended', 'PanditProfile'],
    ['pandit.account_reactivated', 'n-reactivated', 'PanditProfile'],
    ['pandit.payout_paid', 'n-payout', 'PanditEarnings'],
    ['pandit.review_received', 'n-review', 'PanditProfile'],
    ['kundli.assigned', 'n-assigned', 'PanditKundli'],
  ])('%s opens %s in Pandit mode', async (_type, id, screen) => {
    const renderer = render();
    await press(renderer, `notification-${id}`);
    expect(mockNavigate).toHaveBeenCalledWith(screen, undefined);
  });

  it('sends an approved applicant to the dashboard once they are a pandit', async () => {
    const renderer = render();
    await press(renderer, 'notification-n-approved');
    expect(mockNavigate).toHaveBeenCalledWith('PanditDashboard', undefined);
  });

  it('sends an applicant to the application status screen while still a customer', async () => {
    mockRole = 'customer';
    const renderer = render();
    await press(renderer, 'notification-n-approved');
    expect(mockNavigate).toHaveBeenCalledWith('PanditApplicationStatus', undefined);
    mockNavigate.mockClear();
    await press(renderer, 'notification-n-rejected');
    expect(mockNavigate).toHaveBeenCalledWith('PanditApplicationStatus', undefined);
    mockNavigate.mockClear();
    await press(renderer, 'notification-n-documents');
    expect(mockNavigate).toHaveBeenCalledWith('PanditApplicationStatus', undefined);
  });

  it('keeps customer booking navigation unchanged', async () => {
    mockRole = 'customer';
    const renderer = render();
    await press(renderer, 'notification-n-booking');
    expect(mockNavigate).toHaveBeenCalledWith('BookingDetail', { bookingId: 'booking-42' });
  });

  it('does not route a pandit-only screen from customer mode', async () => {
    mockRole = 'customer';
    const renderer = render();
    await press(renderer, 'notification-n-payout');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('still degrades an unknown stored type to the generic fallback', async () => {
    expect(isKnownNotificationType('pandit.something_new')).toBe(false);
    const renderer = render();
    const text = extractText(renderer.toJSON());
    expect(text).toContain('Stored Title');
    expect(text).toContain('Notification'); // generic label, not a crash
    const iconIds = renderer.root
      .findAll((n: any) => typeof n.props?.testID === 'string')
      .map((n: any) => n.props.testID as string);
    expect(iconIds).toContain('icon-notifications');
    await press(renderer, 'notification-n-mystery');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('leaves the existing customer kundli and refund routing untouched', () => {
    expect(isKnownNotificationType('kundli.order_status')).toBe(true);
    expect(isKnownNotificationType('payment.refund_processed')).toBe(true);
    expect(NOTIFICATION_NAV_MAP['kundli.order_status']!.screen).toBe('KundliDetail');
    expect(NOTIFICATION_NAV_MAP['payment.refund_processed']!.screen).toBe('BookingDetail');
  });
});
