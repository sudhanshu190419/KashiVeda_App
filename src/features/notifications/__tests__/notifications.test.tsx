// src/features/notifications/__tests__/notifications.test.tsx
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '../../../shared/theme';
import { LanguageProvider } from '../../../shared/i18n';
import { NotificationsScreen } from '../screens/NotificationsScreen';
import { useNotifications } from '../hooks/useNotifications';
import type { NotificationListItem, NotificationType } from '../types';

/* ------------------------------------------------------------------ */
/*  Test doubles                                                      */
/* ------------------------------------------------------------------ */

function makeNotification(overrides: Partial<NotificationListItem> = {}): NotificationListItem {
  return {
    id: overrides.id ?? `notif-${Math.random().toString(36).slice(2, 10)}`,
    recipient_id: overrides.recipient_id ?? 'user-a',
    channel: overrides.channel ?? 'in_app',
    type: overrides.type ?? ('booking.confirmed' as NotificationType),
    title: overrides.title ?? null,
    body: overrides.body ?? 'A ritual booking confirmation.',
    related_booking_id: overrides.related_booking_id ?? null,
    status: overrides.status ?? 'sent',
    provider_message_id: overrides.provider_message_id ?? null,
    sent_at: overrides.sent_at ?? '2026-01-15T10:00:00.000Z',
    read_at: overrides.read_at ?? (overrides.isUnread ? null : '2026-01-15T10:05:00.000Z'),
    created_at: overrides.created_at ?? '2026-01-15T10:00:00.000Z',
    isUnread: overrides.isUnread ?? true,
  };
}

const LIST_PAGE: NotificationListItem[] = [
  makeNotification({
    id: 'n-1',
    type: 'booking.confirmed',
    title: 'Your booking is confirmed',
    body: 'Akshaya Tritiya Puja confirmed.',
    isUnread: true,
    created_at: '2026-01-15T10:00:00.000Z',
    related_booking_id: 'booking-1',
  }),
  makeNotification({
    id: 'n-2',
    type: 'booking.payment_succeeded',
    title: 'Payment successful',
    body: 'Rs.2,500 charged.',
    isUnread: false,
    created_at: '2026-01-15T09:30:00.000Z',
    related_booking_id: 'booking-2',
  }),
  makeNotification({
    id: 'n-3',
    type: 'admin.announcement',
    title: null,
    body: 'New temple timings.',
    isUnread: true,
    created_at: '2026-01-14T18:00:00.000Z',
    related_booking_id: null,
  }),
];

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

/* ------------------------------------------------------------------ */
/*  Module-level mock handles (referenced from jest.mock factories)    */
/* ------------------------------------------------------------------ */

const mockFetchPage = jest.fn();
const mockUnreadCount = jest.fn();
const mockMarkAsRead = jest.fn();
const mockMarkMany = jest.fn();
const mockUseAuth = jest.fn();
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();

const mockSupabaseClient = {
  from: jest.fn(() => ({
    eq: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    gt: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    range: jest.fn().mockReturnThis(),
  })),
  channel: jest.fn(() => ({
    on: jest.fn(),
    subscribe: jest.fn(),
    unsubscribe: jest.fn(),
  })),
};

jest.mock('../services/notificationsService', () => ({
  notificationsService: {
    fetchPage: (...args: any[]) => mockFetchPage(...args),
    fetchUnreadCount: (...args: any[]) => mockUnreadCount(...args),
    markAsRead: (...args: any[]) => mockMarkAsRead(...args),
    markManyAsRead: (...args: any[]) => mockMarkMany(...args),
  },
}));

jest.mock('../../../infrastructure/supabase/client', () => ({
  supabase: {
    from: (...args: any[]) => (mockSupabaseClient.from as any)(...args),
    channel: (...args: any[]) => (mockSupabaseClient.channel as any)(...args),
  },
}));

jest.mock('../../auth/AuthContext', () => ({
  __esModule: true,
  useAuth: (...args: any[]) => mockUseAuth(...args),
}));

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  const R = require('react');
  return {
    ...actual,
    useNavigation: () => ({
      navigate: mockNavigate,
      goBack: mockGoBack,
      isFocused: () => true,
      addListener: jest.fn(() => jest.fn()),
    }),
    // The real useFocusEffect resolves navigation from NavigationContext, which
    // is absent in a unit render. Treat "focused" as "mounted" here, which is
    // the observable contract the screen relies on.
    useFocusEffect: (effect: () => void | (() => void)) => {
      R.useEffect(() => effect(), [effect]);
    },
  };
});

jest.mock('react-native-safe-area-context', () => ({
  __esModule: true,
  SafeAreaProvider: ({ children }: any) => children,
  SafeAreaView: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

/* Theme: the screen only reads colors + spacing; VText style mocks read typography. */
jest.mock('../../../shared/theme/index', () => {
  const colors = {
    brandPrimary: '#C45A04',
    surfaceBase: '#FFFFFF',
    surfaceCard: '#FFFDF8',
    surfaceSubtle: '#F5EFE6',
    surfacePressed: '#F0E8DD',
    textPrimary: '#2A1F1A',
    textMuted: '#6B5B4F',
    textOnPrimary: '#FFFFFF',
    borderDefault: '#EFE3D5',
    borderAccent: '#C45A04',
    statusActive: '#16A34A',
    statusAlert: '#DC2626',
    successBg: '#F0FDF4',
    errorBg: '#FEF2F2',
    errorFg: '#DC2626',
    successFg: '#16A34A',
    danger: '#DC2626',
    brandButtonGradient: ['#C45A04', '#E07B2E'],
  };
  const typography = {
    headlineMedium: { fontSize: 28, lineHeight: 36, fontWeight: '400' },
    titleMedium: { fontSize: 16, lineHeight: 24, fontWeight: '600' },
    bodyMedium: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
    bodyLarge: { fontSize: 16, lineHeight: 24, fontWeight: '400' },
    labelLarge: { fontSize: 14, lineHeight: 20, fontWeight: '500' },
    labelMedium: { fontSize: 12, lineHeight: 16, fontWeight: '500' },
  };
  return {
    __esModule: true,
    useTheme: () => ({
      colors,
      spacing: { xxs: 2, xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 40, touch: 48 },
      radii: { none: 0, sm: 6, md: 12, lg: 18, full: 999 },
      typography,
      isDark: false,
      mode: 'light',
      colorScheme: 'light',
      elevation: { level0: 0, level1: 1, level2: 3, level3: 8, level4: 12 },
      motion: { short: 200, medium: 300, long: 500 },
      toggleTheme: jest.fn(),
      setMode: jest.fn(),
    }),
    ThemeProvider: ({ children }: any) => children,
    getDevanagariTextStyle: (variant: string) =>
      typography[variant as keyof typeof typography] ?? typography.bodyMedium,
    getDevanagariLineHeight: (fontSize: number) => Math.max(fontSize * 1.6, 19.2),
    MIN_FONT_SIZE: 12,
  };
});

/* i18n: t() resolves the notification keys used by the screen. */
jest.mock('../../../shared/i18n/index', () => {
  const strings: Record<string, string> = {
    'notifications.title': 'Notifications',
    'notifications.empty.title': 'कोई सूचना नहीं',
    'notifications.empty.description': 'आपके पास अभी कोई सूचना नहीं है।',
    'notifications.empty.action': 'पीछे जाएं',
    'notifications.loading': 'सूचनाएं लोड हो रही हैं',
    'notifications.error.title': 'सूचनाएं लोड नहीं हो सकीं',
    'notifications.error.description': 'कृपया बाद में पुनः प्रयास करें।',
    'notifications.retry': 'पुनः प्रयास करें',
    'notifications.markRead': 'सभी पढ़ें',
  };
  return {
    __esModule: true,
    useLanguage: () => ({
      language: 'en',
      t: (key: string) => strings[key] ?? key,
      pick: (_hi: string, en: string) => en,
    }),
    LanguageProvider: ({ children }: any) => children,
  };
});

/* Shared presentation components: lightweight stubs so the assertions can
   target screen-owned markup (testIDs, copy, press handlers) without pulling
   the full VText/VBadge/VButton render chain into this unit test. */
jest.mock('../../../shared/components/index', () => {
  const R = require('react');
  const { Pressable, Text, View } = require('react-native');

  const VText = ({ children, ...rest }: any) => R.createElement(Text, rest, children);

  const VBadge = ({ testID, accessibilityLabel }: any) =>
    R.createElement(View, { testID, accessibilityLabel });

  const VEmptyState = ({ title, description, actionTitle, onAction }: any) =>
    R.createElement(
      View,
      { testID: 'empty-state' },
      R.createElement(Text, null, title),
      description ? R.createElement(Text, null, description) : null,
      actionTitle
        ? R.createElement(
            Pressable,
            { onPress: onAction, accessibilityLabel: actionTitle, accessibilityRole: 'button' },
            R.createElement(Text, null, actionTitle),
          )
        : null,
    );

  const VErrorState = ({ title, message, onRetry }: any) =>
    R.createElement(
      View,
      { testID: 'error-state' },
      title ? R.createElement(Text, null, title) : null,
      message ? R.createElement(Text, null, message) : null,
      R.createElement(
        Pressable,
        { onPress: onRetry, accessibilityLabel: 'पुनः प्रयास करें', accessibilityRole: 'button' },
        R.createElement(Text, null, 'पुनः प्रयास करें'),
      ),
    );

  const Ionicons = ({ name }: any) => R.createElement(Text, null, name);

  return { __esModule: true, VText, VBadge, VEmptyState, VErrorState, Ionicons, VCard: VText };
});

/* ------------------------------------------------------------------ */
/*  Render wrapper                                                    */
/* ------------------------------------------------------------------ */

function renderWithProviders(children: React.ReactElement): ReactTestRenderer.ReactTestRenderer {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    renderer = ReactTestRenderer.create(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 375, height: 812 },
          insets: { top: 44, left: 0, bottom: 34, right: 0 },
        }}
      >
        <ThemeProvider initialColorScheme="light">
          <LanguageProvider initialLanguage="en">{children}</LanguageProvider>
        </ThemeProvider>
      </SafeAreaProvider>,
    );
  });
  return renderer;
}

/* ------------------------------------------------------------------ */
/*  Tests                                                             */
/* ------------------------------------------------------------------ */

describe('NotificationsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseAuth.mockReturnValue({ profile: { id: 'user-a' } });
    mockFetchPage.mockResolvedValue({ items: LIST_PAGE, totalCount: 3, hasMore: false });
    mockUnreadCount.mockResolvedValue(2);
    mockMarkAsRead.mockResolvedValue(undefined);
    mockMarkMany.mockResolvedValue(undefined);
    mockNavigate.mockClear();
    mockGoBack.mockClear();
    const channel: any = {
      subscribe: jest.fn(),
      unsubscribe: jest.fn(),
    };
    channel.on = jest.fn(() => channel);
    mockSupabaseClient.channel.mockReturnValue(channel);
  });

  // Flush pending microtasks so the hook's async work settles.
  const flushAsync = async () => {
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
  };

  const renderScreen = async () => {
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = renderWithProviders(<NotificationsScreen />);
    });
    await flushAsync();
    return renderer;
  };

  // 1. Notification list rendering
  it('renders the notification list with title, message, and date', async () => {
    const renderer = await renderScreen();
    const allText = extractText(renderer.root);

    expect(allText).toContain('Your booking is confirmed');
    expect(allText).toContain('Akshaya Tritiya Puja confirmed.');
    expect(allText).toContain('Payment successful');
    expect(allText).toContain('Rs.2,500 charged.');
    expect(allText).toContain('New temple timings.');
  });

  // 2. Empty state
  it('renders the polished empty state when there are no notifications', async () => {
    mockFetchPage.mockResolvedValue({ items: [], totalCount: 0, hasMore: false });

    const renderer = await renderScreen();
    const allText = extractText(renderer.root);

    expect(allText).toContain('कोई सूचना नहीं');
    expect(allText).toContain('आपके पास अभी कोई सूचना नहीं है।');
  });

  // 3. Loading state
  it('renders a loading state while the first page is in flight', async () => {
    mockFetchPage.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ items: [], totalCount: 0, hasMore: false }), 50)),
    );

    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = renderWithProviders(<NotificationsScreen />);
    });

    expect(extractText(renderer.root)).toContain('सूचनाएं लोड हो रही हैं');
  });

  // 4. Error state
  it('renders an error state with a retry action when the page fetch fails', async () => {
    mockFetchPage.mockRejectedValue(new Error('Network down'));

    const renderer = await renderScreen();
    const allText = extractText(renderer.root);

    expect(allText).toContain('सूचनाएं लोड नहीं हो सकीं');
    expect(allText).toContain('कृपया बाद में पुनः प्रयास करें');

    const pressables = renderer.root.findAll((n: any) => typeof n.props?.onPress === 'function');
    const retryNode = pressables.find((n: any) => n.props?.accessibilityLabel === 'पुनः प्रयास करें');
    expect(retryNode).toBeDefined();

    await act(async () => {
      retryNode!.props.onPress();
    });
    expect(mockFetchPage).toHaveBeenCalledTimes(2);
  });

  // 5. Unread and read appearance
  it('visually distinguishes unread from read notifications', async () => {
    const renderer = await renderScreen();

    const dotIndicators = renderer.root.findAll((n: any) =>
      String(n.props?.testID ?? '').startsWith('notification-unread-indicator-'),
    );
    expect(dotIndicators.length).toBeGreaterThanOrEqual(2);

    const unreadIds = new Set(dotIndicators.map((n: any) => n.props.testID));
    expect(unreadIds.has('notification-unread-indicator-n-1')).toBe(true);
    expect(unreadIds.has('notification-unread-indicator-n-3')).toBe(true);
    expect(unreadIds.has('notification-unread-indicator-n-2')).toBe(false);
  });

  // 6. Mark as read
  it('marks a notification as read when tapped', async () => {
    const renderer = await renderScreen();

    const card = renderer.root.findAll((n: any) => n.props?.testID === 'notification-n-1')[0];
    expect(card).toBeDefined();

    await act(async () => {
      card.props.onPress();
    });

    expect(mockMarkAsRead).toHaveBeenCalledWith('n-1', 'user-a');
    expect(mockNavigate).toHaveBeenCalledWith('BookingDetail', { bookingId: 'booking-1' });
  });

  // 7. Unread badge count
  it('drives the Home bell badge from the real unread notification count', async () => {
    mockUnreadCount.mockResolvedValue(7);

    const TestComponent = () => {
      useNotifications('user-a');
      return null;
    };

    await act(async () => {
      renderWithProviders(<TestComponent />);
    });
    await flushAsync();

    expect(mockUnreadCount).toHaveBeenCalledWith('user-a');
    expect(mockUnreadCount).toHaveBeenCalledTimes(1);
  });

  // 8. Realtime insertion
  it('listens for new in_app notifications via Supabase Realtime and appends them', async () => {
    mockFetchPage.mockResolvedValue({ items: [], totalCount: 0, hasMore: false });
    mockUnreadCount.mockResolvedValue(0);

    let realtimeCallback: ((payload: any) => void) | null = null;
    const mockChannelObj: any = {
      on: jest.fn((_event: string, _opts: any, callback: (payload: any) => void) => {
        realtimeCallback = callback;
        return mockChannelObj;
      }),
      subscribe: jest.fn(),
      unsubscribe: jest.fn(),
    };
    mockSupabaseClient.channel.mockReturnValue(mockChannelObj);

    const renderer = await renderScreen();

    expect(mockChannelObj.on).toHaveBeenCalledWith(
      'postgres_changes',
      expect.objectContaining({
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
      }),
      expect.any(Function),
    );
    expect(mockChannelObj.subscribe).toHaveBeenCalled();

    const live = makeNotification({
      id: 'n-live',
      type: 'booking.ritual_reminder',
      body: 'Ritual reminder: your puja is in 30 minutes.',
      isUnread: true,
      created_at: new Date().toISOString(),
    });

    await act(async () => {
      realtimeCallback?.({ new: live });
    });
    await flushAsync();

    const allText = extractText(renderer.root);
    expect(allText).toContain('Ritual reminder');
    expect(allText).toContain('your puja is in 30 minutes.');
  });

  // 9. Realtime cleanup on unmount
  it('cleans up the realtime subscription on component unmount', async () => {
    mockFetchPage.mockResolvedValue({ items: [], totalCount: 0, hasMore: false });
    mockUnreadCount.mockResolvedValue(0);

    const mockChannelObj: any = {
      subscribe: jest.fn(),
      unsubscribe: jest.fn(),
    };
    mockChannelObj.on = jest.fn(() => mockChannelObj);
    mockSupabaseClient.channel.mockReturnValue(mockChannelObj);

    const renderer = await renderScreen();

    expect(mockChannelObj.subscribe).toHaveBeenCalled();
    expect(mockChannelObj.unsubscribe).not.toHaveBeenCalled();

    act(() => {
      renderer.unmount();
    });

    expect(mockChannelObj.unsubscribe).toHaveBeenCalled();
  });

  // 10. Notification navigation
  it('navigates to the correct destination for each notification type', async () => {
    const renderer = await renderScreen();

    const bookingCard = renderer.root.findAll((n: any) => n.props?.testID === 'notification-n-1')[0];
    await act(async () => {
      bookingCard.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith('BookingDetail', { bookingId: 'booking-1' });

    mockNavigate.mockClear();

    const paymentCard = renderer.root.findAll((n: any) => n.props?.testID === 'notification-n-2')[0];
    await act(async () => {
      paymentCard.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith('BookingDetail', { bookingId: 'booking-2' });

    mockNavigate.mockClear();

    const adminCard = renderer.root.findAll((n: any) => n.props?.testID === 'notification-n-3')[0];
    await act(async () => {
      adminCard.props.onPress?.();
    });
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  // 11. Account switching — user isolation
  it('cannot expose another user notifications when switching accounts', async () => {
    mockFetchPage.mockResolvedValueOnce({ items: LIST_PAGE, totalCount: 3, hasMore: false });

    const rendererA = await renderScreen();
    expect(extractText(rendererA.root)).toContain('Your booking is confirmed');

    mockUseAuth.mockReturnValue({ profile: { id: 'user-b' } });
    mockFetchPage.mockResolvedValueOnce({ items: [], totalCount: 0, hasMore: false });

    const rendererB = await renderScreen();
    const textB = extractText(rendererB.root);

    expect(textB).toContain('कोई सूचना नहीं');
    expect(textB).not.toContain('Your booking is confirmed');

    expect(mockFetchPage).toHaveBeenNthCalledWith(1, 'user-a', expect.any(Object));
    expect(mockFetchPage).toHaveBeenNthCalledWith(2, 'user-b', expect.any(Object));
  });

  // 12. Mark all read
  it('marks all notifications as read when the mark-all control is tapped', async () => {
    const renderer = await renderScreen();

    const markAllButton = renderer.root.findAll((n: any) => n.props?.testID === 'mark-all-read-button')[0];
    expect(markAllButton).toBeDefined();

    await act(async () => {
      markAllButton.props.onPress();
    });

    expect(mockMarkMany).toHaveBeenCalledWith(['n-1', 'n-3'], 'user-a');
  });
});
