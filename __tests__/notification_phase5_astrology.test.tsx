/**
 * Coverage Phase 5 — astrology lifecycle + daily horoscope notifications.
 *
 * Two layers, matching the project's existing conventions:
 *   1. the authoritative SQL of migration 088 (the project has no in-process
 *      Postgres harness, so the migration text is asserted directly — the same
 *      approach used by notification_phase3_scheduled_reminders.test.tsx), and
 *   2. the real TypeScript contracts the client relies on: type registry, Hindi
 *      copy, navigation targets, unknown-type fallback and rendering.
 *
 * Database behaviour itself (status transitions, entitlement, aggregation,
 * idempotency, watermark) is proven by
 * supabase/tests/notification_phase5_astrology_test.sql.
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
import { localizeNotification } from '../src/features/notifications/notificationCopy.ts';
import {
  NOTIFICATION_NAV_MAP,
  isKnownNotificationType,
} from '../src/features/notifications/types.ts';
import { useNotifications } from '../src/features/notifications/hooks';

const MIGRATION = path.resolve(
  __dirname,
  '../supabase/migrations/088_astrology_lifecycle_notifications.sql',
);

function readMigration(): string {
  expect(fs.existsSync(MIGRATION)).toBe(true);
  return fs.readFileSync(MIGRATION, 'utf8') as string;
}

/** Strips `--` line comments so assertions target executable SQL only. */
function sqlBody(sql: string): string {
  return sql
    .split('\n')
    .map((line: string) => line.replace(/--.*$/, ''))
    .join('\n');
}

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
  useFocusEffect: jest.fn(),
}));

jest.mock('../src/features/auth/AuthContext.tsx', () => ({
  useAuth: () => ({
    user: { id: 'phase5-customer-uuid', email: 'phase5@kashiveda.com' },
    profile: { id: 'phase5-customer-uuid', display_name: 'Phase 5 Devotee' },
    role: 'customer',
    roles: ['customer'],
  }),
}));

jest.mock('../src/features/notifications/hooks', () => ({
  useNotifications: jest.fn(),
}));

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
/* 1. Migration 088 contract                                                  */
/* ========================================================================== */

describe('Phase 5 — migration 088 astrology lifecycle', () => {
  let sql: string;
  let body: string;

  beforeAll(() => {
    sql = readMigration();
    body = sqlBody(sql);
  });

  it('1. is the next migration after 087 and does not edit earlier files', () => {
    const files = fs
      .readdirSync(path.resolve(__dirname, '../supabase/migrations'))
      .filter((name: string) => /^\d{3}_.*\.sql$/.test(name))
      .sort();
    // 088 stays immediately after 087; later phases append after it and never
    // renumber or edit it.
    expect(files).toContain('088_astrology_lifecycle_notifications.sql');
    expect(files.indexOf('088_astrology_lifecycle_notifications.sql')).toBe(
      files.indexOf('087_scheduled_notification_reminders.sql') + 1,
    );
  });

  it('2. writes every notification through the existing 084 writer', () => {
    expect(body).toMatch(/public\.create_in_app_notification\(/);
    // No direct notification INSERT, so the required event_key can never be
    // skipped and Phase 1's idempotency contract stays authoritative.
    expect(body).not.toMatch(/INSERT\s+INTO\s+public\.notifications/i);
  });

  it('3. produces activation, expiry and cancellation from a status transition', () => {
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.trg_notify_astrology_subscription_event\(\)/);
    expect(sql).toMatch(
      /CREATE TRIGGER trg_notify_astrology_subscription_event\s+AFTER UPDATE OF status ON public\.astrology_subscriptions/,
    );
    expect(sql).toMatch(/WHEN \(NEW\.status IS DISTINCT FROM OLD\.status\)/);

    expect(sql).toContain("'astrology.subscription_activated'");
    expect(sql).toContain("'astrology.subscription_expired'");
    expect(sql).toContain("'astrology.subscription_cancelled'");

    // Deterministic subscription+customer keys.
    expect(sql).toMatch(
      /v_type \|\| ':' \|\| NEW\.id::text \|\| ':' \|\| NEW\.customer_id::text/,
    );
  });

  it('4. isolates notification failures from the business transaction', () => {
    const guard = sql.indexOf('EXCEPTION WHEN OTHERS THEN');
    const insert = sql.indexOf('PERFORM public.create_in_app_notification(');
    expect(guard).toBeGreaterThan(0);
    expect(insert).toBeGreaterThan(0);
    // The guard opens before the producer runs and only logs a WARNING.
    expect(sql.slice(insert, sql.indexOf('RETURN NEW;', insert))).toContain('EXCEPTION WHEN OTHERS THEN');
    expect(sql).toMatch(/RAISE WARNING 'in-app notification skipped for astrology subscription/);
  });

  it('5. never re-implements the Phase 3 expiry reminder', () => {
    expect(sql).not.toContain("'astrology.subscription_expiring'");
    expect(body).toContain('dispatch_scheduled_notifications');
  });

  it('6. aggregates the daily horoscope over all 12 Rashis', () => {
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.dispatch_daily_horoscope_notifications\(/,
    );
    expect(sql).toMatch(/HAVING count\(DISTINCT d\.rashi_id\) = 12/);
    expect(sql).toContain("'astrology.daily_ready:'");
    expect(sql).toMatch(
      /'astrology\.daily_ready:' \|\| v_date::text \|\| ':' \|\| v_r\.customer_id::text/,
    );
  });

  it('7. uses the authoritative entitlement predicate and not a new one', () => {
    expect(sql).toMatch(/s\.status = 'active'::public\.astrology_subscription_status/);
    expect(sql).toMatch(/s\.starts_at <= v_now/);
    expect(sql).toMatch(/s\.ends_at > v_now/);
    expect(sql).toMatch(/p\.daily_in_app_enabled = true/);
    // AST-Q02: a deactivated plan must not silently exclude existing subscribers.
    expect(sql).not.toMatch(/p\.is_active = true/);
  });

  it('8. only announces dates inside the IST activation window', () => {
    expect(sql).toMatch(/AT TIME ZONE 'Asia\/Kolkata'\)::DATE/);
    expect(sql).toMatch(/v_date > v_today_ist OR v_date < v_activated_on/);
    expect(sql).toMatch(/v_completed_at < v_activated_at/);
    expect(sql).toContain("'notification_daily_horoscope'");
    expect(sql).toMatch(/ON CONFLICT \(key\) DO NOTHING/);
  });

  it('9. schedules a bounded, idempotent job', () => {
    expect(sql).toMatch(/cron\.unschedule\('daily-horoscope-notification-dispatch'\)/);
    expect(sql).toMatch(/'daily-horoscope-notification-dispatch',\s*\n?\s*'\*\/15 \* \* \* \*'/);
    // The existing astrology jobs are documented, never rescheduled.
    expect(body).not.toMatch(/'daily_astrology_subscription_housekeeping'/);
    expect(body).not.toMatch(/'daily_astrology_delivery_dispatch'/);
    expect(body).not.toMatch(/'notification-reminder-dispatch'/);
  });

  it('10. is security definer, empty search_path and revoked from clients', () => {
    expect(sql).toMatch(/SECURITY DEFINER\s*\n\s*SET search_path = ''/);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.dispatch_daily_horoscope_notifications\(DATE, TIMESTAMPTZ\)\s*\n\s*FROM PUBLIC, anon, authenticated/,
    );
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.trg_notify_astrology_subscription_event\(\)\s*\n\s*FROM PUBLIC, anon, authenticated/,
    );
  });

  it('11. adds no push, WhatsApp or admin-broadcast path', () => {
    expect(body).not.toMatch(/FCM|APNs|firebase|whatsapp/i);
    expect(body).not.toMatch(/admin\.announcement/);
    expect(body).not.toMatch(/channel\s*=\s*'push'/);
  });

  it('12a. notifies a customer only when their own content language is complete', () => {
    // Per-customer resolution instead of a single "any language" day.
    expect(sql).toContain('public.customer_horoscope_language(v_r.customer_id)');
    expect(sql).toMatch(/v_completed_langs ->> v_language/);
    expect(sql).toMatch(/IF v_completed_at IS NULL OR v_completed_at < v_activated_at THEN/);
    expect(sql).toContain("'skipped_language'");

    // One completeness entry per language, normalised so casing cannot split a set.
    expect(sql).toMatch(/GROUP BY lower\(btrim\(d\.language\)\)/);
    expect(sql).toMatch(/jsonb_object_agg\(t\.language, to_jsonb\(t\.completed_at\)\)/);

    // Missing, blank and unsupported preferences fall back to the app default.
    expect(sql).toMatch(/WHEN lower\(btrim\(COALESCE\(p_language, ''\)\)\) IN \('en', 'hi'\)/);
    expect(sql).toMatch(/ELSE 'en'/);

    // No invented preference storage: no column, table or setting for language.
    expect(body).not.toMatch(/ADD COLUMN[\s\S]{0,80}language/i);
    expect(body).not.toMatch(/ADD COLUMN[\s\S]{0,80}locale/i);
    expect(body).not.toMatch(/CREATE TABLE[\s\S]{0,80}(language|locale)/i);
    expect(body).not.toMatch(/INSERT INTO public\.platform_settings[\s\S]{0,200}language/i);

    // Subscription lifecycle producers are untouched by this correction.
    expect(sql).toContain("'astrology.subscription_activated'");
    expect(sql).toContain("'astrology.subscription_expired'");
    expect(sql).toContain("'astrology.subscription_cancelled'");
  });

  it('12. does not modify horoscope content or delivery rows', () => {
    expect(body).not.toMatch(/INSERT\s+INTO\s+public\.daily_rashi_insights/i);
    expect(body).not.toMatch(/UPDATE\s+public\.daily_rashi_insights/i);
    expect(body).not.toMatch(/DELETE\s+FROM\s+public\.daily_rashi_insights/i);
    expect(body).not.toMatch(/UPDATE\s+public\.astrology_deliveries/i);
  });
});

/* ========================================================================== */
/* 2. Client types, copy and navigation                                       */
/* ========================================================================== */

const PHASE5_TYPES = [
  'astrology.subscription_activated',
  'astrology.subscription_expired',
  'astrology.subscription_cancelled',
  'astrology.daily_ready',
] as const;

describe('Phase 5 — client notification vocabulary', () => {
  it('13. registers every new type as known', () => {
    for (const type of PHASE5_TYPES) {
      expect(isKnownNotificationType(type)).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(NOTIFICATION_NAV_MAP, type)).toBe(true);
    }
  });

  it('14. routes subscription events to the subscription screen', () => {
    expect(NOTIFICATION_NAV_MAP['astrology.subscription_activated']).toEqual({
      screen: 'AstrologySubscription',
    });
    expect(NOTIFICATION_NAV_MAP['astrology.subscription_expired']).toEqual({
      screen: 'AstrologySubscription',
    });
    expect(NOTIFICATION_NAV_MAP['astrology.subscription_cancelled']).toEqual({
      screen: 'AstrologySubscription',
    });
  });

  it('15. routes the daily readiness notification to the Daily Horoscope screen', () => {
    expect(NOTIFICATION_NAV_MAP['astrology.daily_ready']).toEqual({ screen: 'DailyHoroscope' });
  });

  it('16. keeps the Phase 3 expiry reminder untouched', () => {
    expect(NOTIFICATION_NAV_MAP['astrology.subscription_expiring']).toEqual({
      screen: 'AstrologySubscription',
    });
  });

  it('17. translates every lifecycle notification into Hindi', () => {
    expect(
      localizeNotification(
        {
          type: 'astrology.subscription_activated',
          title: 'Astrology Subscription Active',
          body: 'Your astrology subscription is now active.',
        },
        'hi',
      ),
    ).toEqual({
      title: 'ज्योतिष सदस्यता सक्रिय',
      body: 'आपकी ज्योतिष सदस्यता अब सक्रिय है।',
    });

    expect(
      localizeNotification(
        {
          type: 'astrology.subscription_expired',
          title: 'Astrology Subscription Expired',
          body: 'Your astrology subscription has expired.',
        },
        'hi',
      ),
    ).toEqual({
      title: 'ज्योतिष सदस्यता समाप्त',
      body: 'आपकी ज्योतिष सदस्यता समाप्त हो गई है।',
    });

    expect(
      localizeNotification(
        {
          type: 'astrology.subscription_cancelled',
          title: 'Astrology Subscription Cancelled',
          body: 'Your astrology subscription has been cancelled.',
        },
        'hi',
      ),
    ).toEqual({
      title: 'ज्योतिष सदस्यता रद्द',
      body: 'आपकी ज्योतिष सदस्यता रद्द कर दी गई है।',
    });

    expect(
      localizeNotification(
        {
          type: 'astrology.daily_ready',
          title: 'Daily Horoscope Ready',
          body: 'Your daily Vedic horoscope is now available. Open Daily Horoscope to read it.',
        },
        'hi',
      ),
    ).toEqual({
      title: 'दैनिक राशिफल तैयार',
      body: 'आपका दैनिक वैदिक राशिफल अब उपलब्ध है। पढ़ने के लिए दैनिक राशिफल खोलें।',
    });
  });

  it('18. keeps English as the stored canonical text', () => {
    expect(
      localizeNotification(
        {
          type: 'astrology.daily_ready',
          title: 'Daily Horoscope Ready',
          body: 'Your daily Vedic horoscope is now available. Open Daily Horoscope to read it.',
        },
        'en',
      ),
    ).toEqual({
      title: 'Daily Horoscope Ready',
      body: 'Your daily Vedic horoscope is now available. Open Daily Horoscope to read it.',
    });
  });

  it('19. falls back to stored text for an unknown astrology type', () => {
    const future = {
      type: 'astrology.horoscope_future',
      title: 'Some Future Event',
      body: 'Something new happened.',
    };
    expect(localizeNotification(future, 'hi')).toEqual({
      title: 'Some Future Event',
      body: 'Something new happened.',
    });
    expect(isKnownNotificationType(future.type)).toBe(false);
  });
});

/* ========================================================================== */
/* 3. Rendering                                                               */
/* ========================================================================== */

describe('Phase 5 — notification centre rendering', () => {
  const buildNotification = (overrides: Record<string, unknown>) => ({
    id: `n-${Math.random().toString(36).slice(2)}`,
    recipient_id: 'phase5-customer-uuid',
    channel: 'in_app',
    type: 'astrology.daily_ready',
    title: 'Daily Horoscope Ready',
    body: 'Your daily Vedic horoscope is now available. Open Daily Horoscope to read it.',
    related_booking_id: null,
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

  it('20. renders an activated subscription notification with its label and icon', async () => {
    mockHook([
      buildNotification({
        type: 'astrology.subscription_activated',
        title: 'Astrology Subscription Active',
        body: 'Your astrology subscription is now active.',
      }),
    ]);
    const tree = await renderWithProviders(<NotificationsScreen />);
    const text = textOf(tree);

    expect(text).toContain('Subscription Active');
    expect(text).toContain('sparkles');
    expect(text).toContain('Your astrology subscription is now active.');
  });

  it('21. renders the daily horoscope notification in English and Hindi', async () => {
    mockHook([buildNotification({})]);

    const en = await renderWithProviders(<NotificationsScreen />, 'en');
    expect(textOf(en)).toContain('Daily Horoscope Ready');
    expect(textOf(en)).toContain('sunny');

    const hi = await renderWithProviders(<NotificationsScreen />, 'hi');
    expect(textOf(hi)).toContain('दैनिक राशिफल तैयार');
    expect(textOf(hi)).toContain('आपका दैनिक वैदिक राशिफल अब उपलब्ध है।');
  });

  it('22. renders expired and cancelled notifications with distinct icons', async () => {
    mockHook([
      buildNotification({
        type: 'astrology.subscription_expired',
        title: 'Astrology Subscription Expired',
        body: 'Your astrology subscription has expired.',
      }),
      buildNotification({
        type: 'astrology.subscription_cancelled',
        title: 'Astrology Subscription Cancelled',
        body: 'Your astrology subscription has been cancelled.',
      }),
    ]);
    const text = textOf(await renderWithProviders(<NotificationsScreen />));

    expect(text).toContain('Subscription Expired');
    expect(text).toContain('"hourglass"');
    expect(text).toContain('Subscription Cancelled');
    expect(text).toContain('close-circle');
  });

  it('23. still renders an unknown stored type safely alongside the new ones', async () => {
    mockHook([
      buildNotification({}),
      buildNotification({
        type: 'astrology.horoscope_future',
        title: 'Some Future Event',
        body: 'Something new happened.',
      }),
    ]);
    const text = textOf(await renderWithProviders(<NotificationsScreen />));

    expect(text).toContain('Daily Horoscope Ready');
    expect(text).toContain('Some Future Event');
    expect(text).toContain('"Notification"');
  });
});
