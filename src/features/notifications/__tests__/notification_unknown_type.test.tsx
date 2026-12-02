// src/features/notifications/__tests__/notification_unknown_type.test.tsx
//
// Phase 0 — client readiness.
//
// `public.notifications.type` is free-form TEXT, so a stored row can carry a
// type this build has never heard of (a producer shipped ahead of the app).
// These tests prove the notification centre degrades gracefully instead of
// throwing, while known types keep their exact current appearance.

import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

import { localizeNotification, NOTIFICATION_COPY } from '../notificationCopy';
import { NotificationsScreen } from '../screens/NotificationsScreen';
import { isKnownNotificationType } from '../types';
import type { NotificationListItem } from '../types';

// A producer planned for a later phase. `booking.completed` filled this role
// until Phase 1 shipped it, which is exactly the situation these tests model.
const UNKNOWN_TYPE = 'booking.review_requested';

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

const unknownItem = item({
  id: 'n-unknown',
  // Deliberately outside the NotificationType union: this is what the database
  // will look like once a new producer ships before the next app release.
  type: UNKNOWN_TYPE as NotificationListItem['type'],
  title: 'Puja Completed',
  body: 'Your puja has been completed. Please share your experience.',
  related_booking_id: 'booking-9',
});

const bookingItem = item({
  id: 'n-booking',
  type: 'booking.confirmed',
  related_booking_id: 'booking-1',
});

const kundliItem = item({
  id: 'n-kundli',
  type: 'kundli.order_status',
  title: 'Kundli Order Updated',
  body: 'Your Kundli is ready for review.',
  related_booking_id: null,
});

let mockNotifications: NotificationListItem[] = [unknownItem, bookingItem, kundliItem];

jest.mock('../hooks', () => ({
  useNotifications: () => ({
    notifications: mockNotifications,
    loading: false,
    refreshing: false,
    error: null,
    unreadCount: 1,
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
    VBadge: () => R.createElement(View, { testID: 'v-badge' }),
    VEmptyState: () => R.createElement(View, { testID: 'v-empty' }),
    VErrorState: () => R.createElement(View, { testID: 'v-error' }),
  };
});

// The screen imports Ionicons directly; record which glyph was requested so the
// generic-icon test can assert on it.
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

async function pressNotification(
  renderer: ReactTestRenderer.ReactTestRenderer,
  where: (props: any) => boolean,
): Promise<void> {
  const node = renderer.root.findAll(
    (n: any) => typeof n.props?.onPress === 'function' && where(n.props),
  )[0];
  expect(node).toBeDefined();
  // The press handler awaits markAsRead before routing, so flush the microtask.
  await act(async () => {
    await node.props.onPress();
  });
}

describe('notification client readiness — unknown types', () => {
  beforeEach(() => {
    mockLanguage = 'en';
    mockNotifications = [unknownItem, bookingItem, kundliItem];
    mockNavigate.mockClear();
    mockGoBack.mockClear();
    mockMarkAsRead.mockClear();
  });

  it('renders a list containing an unknown type without crashing', () => {
    expect(() => render()).not.toThrow();
    const text = extractText(render().toJSON());
    expect(text).toContain('Puja Completed');
  });

  it('gives an unknown type the generic notification icon', () => {
    const renderer = render();
    const iconTestIds = renderer.root
      .findAll((n: any) => typeof n.props?.testID === 'string')
      .map((n: any) => n.props.testID as string)
      .filter((id) => id.startsWith('icon-'));

    // Generic glyph for the unknown row, plus the known rows' own glyphs.
    expect(iconTestIds).toContain('icon-notifications');
    expect(iconTestIds).toContain('icon-checkmark-circle');
    expect(iconTestIds).toContain('icon-filename');
  });

  it('gives an unknown type a localized fallback label', () => {
    mockLanguage = 'en';
    expect(extractText(render().toJSON())).toContain('Notification');

    mockLanguage = 'hi';
    expect(extractText(render().toJSON())).toContain('सूचना');
  });

  it('still shows the stored title and body for an unknown type', () => {
    const text = extractText(render().toJSON());
    expect(text).toContain('Puja Completed');
    expect(text).toContain('Your puja has been completed. Please share your experience.');
  });

  it('does not crash when notificationCopy has no entry for the type', () => {
    expect(isKnownNotificationType(UNKNOWN_TYPE)).toBe(false);
    expect(NOTIFICATION_COPY[UNKNOWN_TYPE as keyof typeof NOTIFICATION_COPY]).toBeUndefined();
    const result = localizeNotification(
      { type: UNKNOWN_TYPE, title: 'Puja Completed', body: 'Your puja has been completed.' },
      'hi',
    );
    expect(result.title).toBe('Puja Completed');
    expect(result.body).toBe('Your puja has been completed.');
  });

  it('does not resolve prototype members as copy for adversarial type strings', () => {
    for (const type of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const result = localizeNotification(
        { type, title: 'Stored title', body: 'Stored body' },
        'hi',
      );
      expect(result).toEqual({ title: 'Stored title', body: 'Stored body' });
    }
  });

  it('does not navigate for an unknown type, but still marks it read', async () => {
    const renderer = render();
    await pressNotification(renderer, (props) => props.testID === 'notification-n-unknown');

    expect(mockMarkAsRead).toHaveBeenCalledWith('n-unknown');
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it('preserves existing booking notification rendering and deep link', async () => {
    const renderer = render();
    const text = extractText(renderer.toJSON());
    expect(text).toContain('Puja Booking Confirmed');
    expect(text).toContain('Your Puja booking has been confirmed successfully.');

    await pressNotification(renderer, (props) => props.testID === 'notification-n-booking');
    expect(mockNavigate).toHaveBeenCalledWith('BookingDetail', { bookingId: 'booking-1' });
  });

  it('preserves kundli rendering and opens the order list (documented limitation)', async () => {
    const renderer = render();
    expect(extractText(renderer.toJSON())).toContain('Kundli Order Updated');

    await pressNotification(renderer, (props) => props.testID === 'notification-n-kundli');
    // related_booking_id is NULL for kundli rows, so the specific order id is
    // not available on the client; the list is the only safe destination.
    expect(mockNavigate).toHaveBeenCalledWith('KundliOrders', undefined);
  });

  it('keeps Hindi and English rendering correct for known types', () => {
    mockLanguage = 'en';
    const en = extractText(render().toJSON());
    expect(en).toContain('Puja Booking Confirmed');
    expect(en).not.toContain('पूजा बुकिंग कन्फर्म हुई');

    mockLanguage = 'hi';
    const hi = extractText(render().toJSON());
    expect(hi).toContain('पूजा बुकिंग कन्फर्म हुई');
    expect(hi).toContain('आपकी पूजा बुकिंग सफलतापूर्वक कन्फर्म हो गई है।');
    expect(hi).toContain('आपकी कुंडली समीक्षा के लिए तैयार है।');
    // Unknown type keeps its stored English copy even in Hindi mode.
    expect(hi).toContain('Puja Completed');
  });
});

describe('isKnownNotificationType', () => {
  it('recognises every declared type and rejects free-form database values', () => {
    expect(isKnownNotificationType('booking.confirmed')).toBe(true);
    expect(isKnownNotificationType('admin.announcement')).toBe(true);
    expect(isKnownNotificationType(UNKNOWN_TYPE)).toBe(false);
    expect(isKnownNotificationType('')).toBe(false);
    expect(isKnownNotificationType('toString')).toBe(false);
  });
});
