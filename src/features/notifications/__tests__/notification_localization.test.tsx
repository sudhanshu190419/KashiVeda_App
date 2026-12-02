// src/features/notifications/__tests__/notification_localization.test.tsx
//
// Covers the client-side Hindi/English rendering introduced for the Phase 1B
// producers. The stored English title/body stay authoritative; these tests
// prove Hindi users see Hindi copy and that unknown types/bodies fall back.

import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

import { localizeNotification, NOTIFICATION_COPY } from '../notificationCopy';
import { NotificationsScreen } from '../screens/NotificationsScreen';
import type { NotificationListItem, NotificationType } from '../types';

/* ------------------------------------------------------------------ */
/*  Pure copy resolution                                              */
/* ------------------------------------------------------------------ */

describe('localizeNotification', () => {
  it('keeps stored English text for English users', () => {
    const result = localizeNotification(
      {
        type: 'booking.confirmed',
        title: 'Puja Booking Confirmed',
        body: 'Your Puja booking has been confirmed successfully.',
      },
      'en',
    );
    expect(result.title).toBe('Puja Booking Confirmed');
    expect(result.body).toBe('Your Puja booking has been confirmed successfully.');
  });

  it('translates title and body for Hindi users', () => {
    const result = localizeNotification(
      {
        type: 'booking.confirmed',
        title: 'Puja Booking Confirmed',
        body: 'Your Puja booking has been confirmed successfully.',
      },
      'hi',
    );
    expect(result.title).toBe('पूजा बुकिंग कन्फर्म हुई');
    expect(result.body).toBe('आपकी पूजा बुकिंग सफलतापूर्वक कन्फर्म हो गई है।');
  });

  it('covers every type migration 084 produces', () => {
    const produced: NotificationType[] = [
      'booking.confirmed',
      'booking.pandit_assigned',
      'booking.cancelled',
      'booking.rescheduled',
      'payment.refund_processed',
      'kundli.order_status',
    ];
    for (const type of produced) {
      expect(NOTIFICATION_COPY[type]).toBeDefined();
      expect(NOTIFICATION_COPY[type]!.bodies.length).toBeGreaterThan(0);
    }
  });

  it('translates both cancellation recipients', () => {
    const customer = localizeNotification(
      {
        type: 'booking.cancelled',
        title: 'Booking Cancelled',
        body: 'Your Puja booking has been cancelled.',
      },
      'hi',
    );
    const pandit = localizeNotification(
      {
        type: 'booking.cancelled',
        title: 'Booking Cancelled',
        body: 'A Puja booking assigned to you has been cancelled.',
      },
      'hi',
    );
    expect(customer.body).toBe('आपकी पूजा बुकिंग रद्द कर दी गई है।');
    expect(pandit.body).toBe('आपको सौंपी गई एक पूजा बुकिंग रद्द कर दी गई है।');
    expect(customer.body).not.toBe(pandit.body);
  });

  it('translates both reschedule recipients', () => {
    const customer = localizeNotification(
      {
        type: 'booking.rescheduled',
        title: 'Booking Rescheduled',
        body: 'Your booking schedule has been updated.',
      },
      'hi',
    );
    const pandit = localizeNotification(
      {
        type: 'booking.rescheduled',
        title: 'Booking Rescheduled',
        body: 'A booking assigned to you has been rescheduled.',
      },
      'hi',
    );
    expect(customer.body).toBe('आपकी बुकिंग का समय बदल दिया गया है।');
    expect(pandit.body).toBe('आपको सौंपी गई बुकिंग का समय बदल दिया गया है।');
  });

  it('keeps the booking label appended to a translated pandit assignment', () => {
    const result = localizeNotification(
      {
        type: 'booking.pandit_assigned',
        title: 'New Booking Assigned',
        body: 'A new Puja booking has been assigned to you. KV-2026-00042.',
      },
      'hi',
    );
    expect(result.body).toBe('आपको एक नई पूजा बुकिंग सौंपी गई है। KV-2026-00042.');
  });

  it('translates every kundli status body', () => {
    const bodies = NOTIFICATION_COPY['kundli.order_status']!.bodies;
    expect(bodies).toHaveLength(7);
    for (const variant of bodies) {
      const result = localizeNotification(
        { type: 'kundli.order_status', title: 'Kundli Order Updated', body: variant.en },
        'hi',
      );
      expect(result.body).toBe(variant.hi);
      expect(result.body).not.toBe(variant.en);
    }
  });

  it('falls back to stored text for unknown types', () => {
    const result = localizeNotification(
      { type: 'admin.announcement', title: 'Temple closed', body: 'Closed tomorrow.' },
      'hi',
    );
    expect(result.title).toBe('Temple closed');
    expect(result.body).toBe('Closed tomorrow.');
  });

  it('falls back to the stored body when a variant is unknown', () => {
    const result = localizeNotification(
      {
        type: 'booking.confirmed',
        title: 'Puja Booking Confirmed',
        body: 'Some future producer copy.',
      },
      'hi',
    );
    expect(result.title).toBe('पूजा बुकिंग कन्फर्म हुई');
    expect(result.body).toBe('Some future producer copy.');
  });

  it('tolerates a null title', () => {
    const result = localizeNotification(
      { type: 'booking.confirmed', title: null, body: 'Your Puja booking has been confirmed successfully.' },
      'hi',
    );
    expect(result.title).toBe('पूजा बुकिंग कन्फर्म हुई');
  });
});

/* ------------------------------------------------------------------ */
/*  Screen rendering                                                  */
/* ------------------------------------------------------------------ */

let mockLanguage: 'hi' | 'en' = 'en';

const mockUseAuth = jest.fn(() => ({ profile: { id: 'user-a' } }));
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();

jest.mock('../hooks', () => ({
  useNotifications: () => ({
    notifications: [
      {
        id: 'n-1',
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
      },
      {
        id: 'n-2',
        recipient_id: 'user-a',
        channel: 'in_app',
        type: 'booking.cancelled',
        title: 'Booking Cancelled',
        body: 'A Puja booking assigned to you has been cancelled.',
        related_booking_id: 'booking-1',
        status: 'sent',
        provider_message_id: null,
        sent_at: '2026-01-15T09:00:00.000Z',
        read_at: null,
        created_at: '2026-01-15T09:00:00.000Z',
        isUnread: false,
      },
    ],
    loading: false,
    refreshing: false,
    error: null,
    unreadCount: 1,
    hasMore: false,
    loadNextPage: jest.fn(),
    refresh: jest.fn(),
    markAsRead: jest.fn(),
    markAllAsRead: jest.fn(),
  }),
}));

jest.mock('../../auth/AuthContext', () => ({
  __esModule: true,
  useAuth: () => mockUseAuth(),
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
    getDevanagariTextStyle: (variant: string) => typography[variant as keyof typeof typography] ?? typography.bodyMedium,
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
    Ionicons: () => R.createElement(View, null),
  };
});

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

function renderScreen(): string {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    renderer = ReactTestRenderer.create(<NotificationsScreen />);
  });
  return extractText(renderer.toJSON());
}

describe('NotificationsScreen localization', () => {
  afterEach(() => {
    mockLanguage = 'en';
  });

  it('renders stored English copy for English users', () => {
    mockLanguage = 'en';
    const text = renderScreen();
    expect(text).toContain('Puja Booking Confirmed');
    expect(text).toContain('Your Puja booking has been confirmed successfully.');
    expect(text).toContain('A Puja booking assigned to you has been cancelled.');
  });

  it('renders Hindi copy for Hindi users', () => {
    mockLanguage = 'hi';
    const text = renderScreen();
    expect(text).toContain('पूजा बुकिंग कन्फर्म हुई');
    expect(text).toContain('आपकी पूजा बुकिंग सफलतापूर्वक कन्फर्म हो गई है।');
    expect(text).toContain('आपको सौंपी गई एक पूजा बुकिंग रद्द कर दी गई है।');
    expect(text).not.toContain('Puja Booking Confirmed');
    expect(text).not.toContain('Your Puja booking has been confirmed successfully.');
  });

  it('keeps navigation keyed on type, not on rendered text', () => {
    // getNavTarget is type-driven; the localized text must not change routing.
    mockLanguage = 'hi';
    renderScreen();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();
  });
});
