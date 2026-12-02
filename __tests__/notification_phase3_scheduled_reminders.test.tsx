/**
 * Coverage Phase 3 — scheduled in-app reminders and notification preferences.
 *
 * Two layers, matching the project's existing conventions:
 *   1. the authoritative SQL of migration 087 (no in-process Postgres harness,
 *      so the migration text is asserted directly — the same approach used by
 *      notification_event_producers.test.ts), and
 *   2. the real TypeScript contracts the client relies on: type registry, Hindi
 *      copy, unknown-type fallback, the notification centre rendering and the
 *      preference screen's optimistic save/rollback.
 *
 * Database behaviour itself (windows, idempotency, RLS, cron) is proven by
 * supabase/tests/notification_phase3_scheduled_test.sql.
 */
export {};
declare const require: any;
declare const __dirname: string;

const fs = require('fs');
const path = require('path');

import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '../src/shared/theme/index.ts';
import { LanguageProvider } from '../src/shared/i18n/index.ts';
import { NotificationsScreen } from '../src/features/notifications/screens/NotificationsScreen.tsx';
import { NotificationPreferencesScreen } from '../src/features/notifications/screens/NotificationPreferencesScreen.tsx';
import { notificationPreferencesService } from '../src/features/notifications/services/notificationPreferencesService.ts';
import { localizeNotification } from '../src/features/notifications/notificationCopy.ts';
import {
  NOTIFICATION_NAV_MAP,
  isKnownNotificationType,
} from '../src/features/notifications/types.ts';
import { useNotifications } from '../src/features/notifications/hooks';

const MIGRATION = path.resolve(
  __dirname,
  '../supabase/migrations/087_scheduled_notification_reminders.sql',
);

function readMigration(): string {
  expect(fs.existsSync(MIGRATION)).toBe(true);
  return fs.readFileSync(MIGRATION, 'utf8') as string;
}

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
  useFocusEffect: jest.fn(),
}));

jest.mock('../src/features/auth/AuthContext.tsx', () => ({
  useAuth: () => ({
    user: { id: 'phase3-customer-uuid', email: 'phase3@kashiveda.com' },
    profile: { id: 'phase3-customer-uuid', display_name: 'Phase 3 Devotee' },
    role: 'customer',
    roles: ['customer'],
  }),
}));

jest.mock('../src/features/notifications/hooks', () => ({
  useNotifications: jest.fn(),
}));

jest.mock(
  '../src/features/notifications/services/notificationPreferencesService.ts',
  () => {
    const actual = jest.requireActual(
      '../src/features/notifications/services/notificationPreferencesService.ts',
    );
    return {
      ...actual,
      notificationPreferencesService: {
        fetch: jest.fn(),
        save: jest.fn(),
      },
    };
  },
);

const initialMetrics = {
  frame: { x: 0, y: 0, width: 375, height: 812 },
  insets: { top: 44, left: 0, bottom: 34, right: 0 },
};

const renderWithProviders = async (
  children: React.ReactElement,
  language: 'en' | 'hi' = 'en',
) => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <ThemeProvider>
          <LanguageProvider initialLanguage={language}>{children}</LanguageProvider>
        </ThemeProvider>
      </SafeAreaProvider>,
    );
  });
  return renderer;
};

const textOf = (renderer: ReactTestRenderer.ReactTestRenderer): string =>
  JSON.stringify(renderer.toJSON());

/* ========================================================================== */
/* 1. Migration 087 contract                                                  */
/* ========================================================================== */

describe('Phase 3 — migration 087 scheduled reminders', () => {
  let sql: string;

  beforeAll(() => {
    sql = readMigration();
  });

  it('1. is the next migration after 086', () => {
    const files = fs
      .readdirSync(path.resolve(__dirname, '../supabase/migrations'))
      .filter((name: string) => /^\d{3}_.*\.sql$/.test(name))
      .sort();
    // Later phases add migrations after this one, so the invariant is the
    // ordering 086 -> 087, not "087 is the newest file in the repository".
    expect(files).toContain('087_scheduled_notification_reminders.sql');
    expect(files).toContain('086_pandit_lifecycle_notification_producers.sql');
    expect(files.indexOf('087_scheduled_notification_reminders.sql')).toBeGreaterThan(
      files.indexOf('086_pandit_lifecycle_notification_producers.sql'),
    );
  });

  it('2. creates the preference table with the three default-on switches', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.user_notification_preferences/);
    expect(sql).toMatch(/user_id UUID PRIMARY KEY REFERENCES public\.profiles\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/booking_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE/);
    expect(sql).toMatch(/live_session_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE/);
    expect(sql).toMatch(/astrology_expiry_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE/);
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
  });

  it('3. scopes every preference policy to auth.uid()', () => {
    const policies = sql.match(/CREATE POLICY "user_notification_preferences_[a-z_]+"/g) ?? [];
    expect(policies).toHaveLength(3);
    const guards = sql.match(/user_id = auth\.uid\(\)/g) ?? [];
    expect(guards.length).toBeGreaterThanOrEqual(4); // select USING, insert WITH CHECK, update USING + WITH CHECK
    expect(sql).not.toMatch(/FOR DELETE ON public\.user_notification_preferences/);
    expect(sql).not.toMatch(/GRANT[^;]*DELETE[^;]*user_notification_preferences/);
  });

  it('4. lets no client role reach the read helper or the dispatcher', () => {
    for (const signature of [
      'public\\.notification_preference_enabled\\(UUID, TEXT\\)',
      'public\\.dispatch_scheduled_notifications\\(TIMESTAMPTZ\\)',
      'public\\.reminder_local_text\\(TIMESTAMPTZ, TEXT\\)',
    ]) {
      expect(sql).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated`),
      );
    }
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.dispatch_scheduled_notifications\(TIMESTAMPTZ\) TO service_role, postgres/,
    );
  });

  it('5. writes the activation watermark once and never resets it', () => {
    expect(sql).toMatch(/VALUES \(\s*'notification_reminders'/);
    expect(sql).toMatch(/ON CONFLICT \(key\) DO NOTHING/);
    expect(sql).toContain("jsonb_build_object('activated_at', now()");
  });

  it('6. skips any reminder that was already due at activation', () => {
    expect(sql).toContain('v_activated_at := COALESCE(v_activated_at, v_now)');
    // Every window must be gated on the watermark, not just the "now" instant.
    const watermarkGuards = sql.match(/>= v_activated_at/g) ?? [];
    expect(watermarkGuards.length).toBeGreaterThanOrEqual(4);
  });

  it('7. schedules exactly one idempotent five-minute cron job', () => {
    expect(sql).toContain("PERFORM cron.unschedule('notification-reminder-dispatch')");
    expect(sql).toMatch(/PERFORM cron\.schedule\(\s*'notification-reminder-dispatch',\s*'\*\/5 \* \* \* \*'/);
    expect(sql).toContain('SELECT public.dispatch_scheduled_notifications();');
    expect(sql).toMatch(/IF EXISTS \(SELECT 1 FROM pg_extension WHERE extname = 'pg_cron'\)/);
  });

  it('8. emits 24h and 1h booking reminders only for confirmed or rescheduled bookings', () => {
    expect(sql).toContain("INTERVAL '24 hours'");
    expect(sql).toContain("INTERVAL '1 hour'");
    expect(sql).toMatch(/b\.status IN \('confirmed'::public\.booking_status,\s*'rescheduled'::public\.booking_status\)/);
    expect(sql).toContain("AND b.scheduled_start_at > v_now");
    // The excluded states are never selected, so they cannot receive anything.
    expect(sql).not.toMatch(/status IN \([^)]*'draft'/);
    expect(sql).not.toMatch(/status IN \([^)]*'payment_pending'/);
  });

  it('9. gates the in-person 30-minute reminder on a non-remote booking', () => {
    expect(sql).toContain("INTERVAL '30 minutes'");
    expect(sql).toContain("v_r.service_mode <> 'remote'::public.service_mode");
    expect(sql).toContain("'booking.ritual_reminder'");
  });

  it('10. reminds both parties about a genuinely upcoming live session', () => {
    expect(sql).toMatch(/FROM public\.live_sessions ls/);
    expect(sql).toMatch(/ls\.status IN \('created'::public\.live_session_status,\s*'scheduled'::public\.live_session_status\)/);
    expect(sql).toContain("'live.session_reminder'");
    expect(sql).toContain('JOIN public.bookings b ON b.id = ls.booking_id');
  });

  it('11. reminds the customer three days before an active subscription ends', () => {
    expect(sql).toContain("INTERVAL '3 days'");
    expect(sql).toContain("s.status = 'active'::public.astrology_subscription_status");
    expect(sql).toContain("'astrology.subscription_expiring'");
  });

  it('12. keys every reminder by entity, recipient role, window and schedule', () => {
    expect(sql).toContain("'booking.upcoming_reminder:' || v_r.id::text || ':' || v_rcpt.rrole");
    expect(sql).toContain("'booking.ritual_reminder:' || v_r.id::text || ':' || v_rcpt.rrole");
    expect(sql).toContain("'live.session_reminder:' || v_r.id::text || ':' || v_rcpt.rrole");
    expect(sql).toContain("'astrology.subscription_expiring:' || v_r.id::text");
    const epochKeys = sql.match(/EXTRACT\(EPOCH FROM v_r\.(scheduled_start_at|ends_at)\)::bigint/g) ?? [];
    expect(epochKeys.length).toBeGreaterThanOrEqual(5);
  });

  it('13. isolates each reminder failure instead of aborting the whole run', () => {
    const warnings = sql.match(/RAISE WARNING 'reminder skipped/g) ?? [];
    expect(warnings.length).toBeGreaterThanOrEqual(5);
    const guards = sql.match(/EXCEPTION WHEN OTHERS THEN/g) ?? [];
    expect(guards.length).toBeGreaterThanOrEqual(5);
  });

  it('14. reuses the existing writer and never inserts a notification directly', () => {
    expect(sql).toContain('public.create_in_app_notification(');
    expect(sql).not.toMatch(/INSERT INTO public\.notifications/i);
    expect(sql).not.toMatch(/UPDATE public\.notifications/i);
    expect(sql).not.toMatch(/DELETE FROM public\.notifications/i);
  });

  it('15. keeps timezone handling out of comparisons', () => {
    const dispatcher = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.dispatch_scheduled_notifications'));
    expect(dispatcher).not.toContain('Asia/Kolkata');
    expect(dispatcher).not.toContain('AT TIME ZONE');
    // Display formatting is the only place a zone appears.
    expect(sql).toContain("to_char(p_ts AT TIME ZONE 'Asia/Kolkata'");
  });

  it('16. introduces no push transport and no queue consumer', () => {
    // Comments explain what was deliberately left out, so only executable SQL is
    // inspected here.
    const code = sql.replace(/--[^\n]*/g, '');
    expect(code).not.toMatch(/FCM|APNs|firebase|notifee/i);
    expect(code).not.toContain("'push'");
    expect(code).not.toMatch(/pgmq/i);
    expect(code).not.toMatch(/http_post|net\.http/i);
  });

  it('17. leaves the deployed producer migrations untouched', () => {
    expect(sql).not.toMatch(/ALTER TABLE public\.notifications/);
    expect(sql).not.toMatch(/DROP TABLE public\.(notifications|bookings|live_sessions|astrology_subscriptions)/);
    expect(sql).not.toMatch(/CREATE POLICY "[a-z_]+" ON public\.notifications/);
  });
});

/* ========================================================================== */
/* 2. Client contracts                                                        */
/* ========================================================================== */

describe('Phase 3 — client reminder contracts', () => {
  it('18. knows both new reminder types and where they navigate', () => {
    expect(isKnownNotificationType('live.session_reminder')).toBe(true);
    expect(isKnownNotificationType('astrology.subscription_expiring')).toBe(true);
    expect(isKnownNotificationType('booking.upcoming_reminder')).toBe(true);
    expect(isKnownNotificationType('booking.ritual_reminder')).toBe(true);

    expect(NOTIFICATION_NAV_MAP['live.session_reminder']).toEqual({
      screen: 'BookingDetail',
      params: { bookingId: null },
    });
    expect(NOTIFICATION_NAV_MAP['astrology.subscription_expiring']).toEqual({
      screen: 'AstrologySubscription',
    });
  });

  it('19. translates the 24h and 1h reminder bodies and keeps the timestamp', () => {
    const time = '19 Nov 2026, 05:30 AM';

    expect(
      localizeNotification(
        { type: 'booking.upcoming_reminder', title: 'Upcoming Puja Reminder', body: `Reminder: your Puja is scheduled for ${time}.` },
        'hi',
      ),
    ).toEqual({ title: 'आगामी पूजा रिमाइंडर', body: `रिमाइंडर: आपकी पूजा निर्धारित है ${time}.` });

    expect(
      localizeNotification(
        { type: 'booking.upcoming_reminder', title: 'Upcoming Puja Reminder', body: `Reminder: your Puja assignment starts in one hour: ${time}.` },
        'hi',
      ).body,
    ).toBe(`रिमाइंडर: आपका पूजा कार्य एक घंटे में शुरू होगा: ${time}.`);

    // English keeps the stored values verbatim.
    expect(
      localizeNotification(
        { type: 'booking.upcoming_reminder', title: 'Upcoming Puja Reminder', body: `Reminder: your Puja is scheduled for ${time}.` },
        'en',
      ).body,
    ).toBe(`Reminder: your Puja is scheduled for ${time}.`);
  });

  it('20. translates ritual, live and subscription reminders', () => {
    const time = '19 Nov 2026, 05:30 AM';

    expect(
      localizeNotification(
        { type: 'booking.ritual_reminder', title: 'Puja Starting Soon', body: `Reminder: your Puja begins in 30 minutes: ${time}.` },
        'hi',
      ),
    ).toEqual({
      title: 'पूजा शीघ्र शुरू होगी',
      body: `रिमाइंडर: आपकी पूजा 30 मिनट में शुरू होगी: ${time}.`,
    });

    expect(
      localizeNotification(
        { type: 'live.session_reminder', title: 'Online Puja Starting Soon', body: `Your online Puja session begins in 30 minutes: ${time}.` },
        'hi',
      ),
    ).toEqual({
      title: 'ऑनलाइन पूजा शीघ्र शुरू होगी',
      body: `आपका ऑनलाइन पूजा सत्र 30 मिनट में शुरू होगा: ${time}.`,
    });

    expect(
      localizeNotification(
        { type: 'astrology.subscription_expiring', title: 'Subscription Expiring Soon', body: 'Your astrology subscription expires on 21 Nov 2026.' },
        'hi',
      ),
    ).toEqual({
      title: 'सदस्यता शीघ्र समाप्त होगी',
      body: 'आपकी ज्योतिष सदस्यता इस तिथि पर समाप्त होगी: 21 Nov 2026.',
    });
  });

  it('21. falls back to the stored text for an unknown reminder type', () => {
    const future = {
      type: 'booking.future_reminder',
      title: 'Some Future Reminder',
      body: 'Something new happened.',
    };
    expect(localizeNotification(future, 'hi')).toEqual({
      title: 'Some Future Reminder',
      body: 'Something new happened.',
    });
    expect(isKnownNotificationType(future.type)).toBe(false);
  });
});

/* ========================================================================== */
/* 3. Rendering                                                               */
/* ========================================================================== */

describe('Phase 3 — notification centre rendering', () => {
  const buildNotification = (overrides: Record<string, unknown>) => ({
    id: `n-${Math.random().toString(36).slice(2)}`,
    recipient_id: 'phase3-customer-uuid',
    channel: 'in_app',
    type: 'live.session_reminder',
    title: 'Online Puja Starting Soon',
    body: 'Your online Puja session begins in 30 minutes: 19 Nov 2026, 05:30 AM.',
    related_booking_id: 'booking-1',
    status: 'sent',
    provider_message_id: null,
    sent_at: null,
    read_at: null,
    created_at: new Date().toISOString(),
    isUnread: true,
    ...overrides,
  });

  const mockHook = (items: Record<string, unknown>[]) => {
    (useNotifications as unknown as jest.Mock).mockReturnValue({
      notifications: items,
      loading: false,
      refreshing: false,
      error: null,
      unreadCount: items.length,
      hasMore: false,
      loadNextPage: jest.fn(),
      refresh: jest.fn(),
      markAsRead: jest.fn(),
      markAllAsRead: jest.fn(),
    });
  };

  beforeEach(() => jest.clearAllMocks());

  it('22. renders a live-session reminder with its own label and copy', async () => {
    mockHook([buildNotification({})]);
    const tree = await renderWithProviders(<NotificationsScreen />);
    const text = textOf(tree);

    expect(text).toContain('Live Session Reminder');
    expect(text).toContain('Online Puja Starting Soon');
    expect(text).toContain('videocam');
  });

  it('23. renders an astrology expiry reminder with its own label and icon', async () => {
    mockHook([
      buildNotification({
        type: 'astrology.subscription_expiring',
        title: 'Subscription Expiring Soon',
        body: 'Your astrology subscription expires on 21 Nov 2026.',
        related_booking_id: null,
      }),
    ]);
    const tree = await renderWithProviders(<NotificationsScreen />);
    const text = textOf(tree);

    expect(text).toContain('Subscription Expiring');
    expect(text).toContain('hourglass-outline');
  });

  it('24. shows a generic label and icon for an unknown stored type', async () => {
    mockHook([
      buildNotification({
        type: 'booking.future_reminder',
        title: 'Some Future Reminder',
        body: 'Something new happened.',
      }),
    ]);
    const tree = await renderWithProviders(<NotificationsScreen />);
    const text = textOf(tree);

    expect(text).toContain('Notification');
    expect(text).toContain('Someth'); // stored title is still rendered
    expect(text).toContain('"notifications"');
  });
});

describe('Phase 3 — notification preferences screen', () => {
  const fetchMock = notificationPreferencesService.fetch as unknown as jest.Mock;
  const saveMock = notificationPreferencesService.save as unknown as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockResolvedValue({
      booking_reminders_enabled: true,
      live_session_reminders_enabled: true,
      astrology_expiry_reminders_enabled: true,
    });
    saveMock.mockResolvedValue({
      booking_reminders_enabled: false,
      live_session_reminders_enabled: true,
      astrology_expiry_reminders_enabled: true,
    });
  });

  it('25. loads the stored preferences and shows all three categories', async () => {
    fetchMock.mockResolvedValueOnce({
      booking_reminders_enabled: false,
      live_session_reminders_enabled: true,
      astrology_expiry_reminders_enabled: false,
    });

    const tree = await renderWithProviders(<NotificationPreferencesScreen />);
    const text = textOf(tree);

    expect(fetchMock).toHaveBeenCalledWith('phase3-customer-uuid');
    expect(text).toContain('Puja Reminders');
    expect(text).toContain('Online Session Reminders');
    expect(text).toContain('Astrology Subscription Expiry');
    // Transactional notices are explicitly out of scope of the switches.
    expect(text).toContain('cannot be turned off');
    // The in-app-only limitation is stated on the screen, not just in the report.
    expect(text).toContain('do not ring in your phone notification panel');
  });

  it('26. persists an opt-out for one category and leaves the others on', async () => {
    const tree = await renderWithProviders(<NotificationPreferencesScreen />);

    const toggle = tree.root.findByProps({
      testID: 'notification-preference-booking_reminders_enabled',
    });
    expect(toggle.props.value).toBe(true);

    await act(async () => {
      await toggle.props.onValueChange(false);
    });

    expect(saveMock).toHaveBeenCalledWith('phase3-customer-uuid', {
      booking_reminders_enabled: false,
      live_session_reminders_enabled: true,
      astrology_expiry_reminders_enabled: true,
    });
    expect(textOf(tree)).toContain('Saved');

    // Unmount clears the "Saved" timer so it cannot fire after the test.
    await act(async () => {
      tree.unmount();
    });
  });

  it('27. rolls the switch back and surfaces an error when the save fails', async () => {
    saveMock.mockRejectedValueOnce(new Error('Unable to save your notification preferences.'));

    const tree = await renderWithProviders(<NotificationPreferencesScreen />);
    const toggle = tree.root.findByProps({
      testID: 'notification-preference-live_session_reminders_enabled',
    });

    await act(async () => {
      await toggle.props.onValueChange(false);
    });

    expect(
      tree.root.findByProps({ testID: 'notification-preference-live_session_reminders_enabled' })
        .props.value,
    ).toBe(true);
    expect(textOf(tree)).toContain('Unable to save your notification preferences.');
  });

  it('28. shows the load error instead of silently pretending everything is on', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Unable to load your notification preferences.'));

    const tree = await renderWithProviders(<NotificationPreferencesScreen />);

    expect(textOf(tree)).toContain('Unable to load your notification preferences.');
  });
});
