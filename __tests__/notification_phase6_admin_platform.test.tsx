/**
 * Coverage Phase 6 — admin platform notifications, from the mobile app's side.
 *
 * Phase 6 is an admin-portal feature. The only row a customer or Pandit can
 * receive is `admin.announcement`, so this suite locks down exactly that
 * contract plus the migration rules that keep it safe:
 *
 *   1. migration 089 reuses public.notifications (no second notification store),
 *   2. announcement rows are addressed to end users only (never administrators),
 *   3. clients still cannot insert notifications directly,
 *   4. the mobile app already knows the type, labels it in EN/HI, has no invented
 *      navigation target, and never machine-translates admin-authored text.
 *
 * Database behaviour (alerts, dedupe, resolution, RLS, fan-out batching) is
 * proven by supabase/tests/notification_phase6_admin_platform_test.sql.
 */
export {};
declare const require: any;
declare const __dirname: string;

const fs = require('fs');
const path = require('path');

import { localizeNotification } from '../src/features/notifications/notificationCopy.ts';
import {
  NOTIFICATION_NAV_MAP,
  isKnownNotificationType,
} from '../src/features/notifications/types.ts';

const MIGRATION = path.resolve(
  __dirname,
  '../supabase/migrations/089_admin_platform_notifications.sql',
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

describe('migration 089 — admin platform notifications', () => {
  const sql = readMigration();
  const body = sqlBody(sql);

  it('1. reuses public.notifications instead of a second notification store', () => {
    expect(body).toMatch(/ALTER TABLE public\.notifications[\s\S]{0,200}ADD COLUMN IF NOT EXISTS severity/);
    expect(body).not.toMatch(/CREATE TABLE[\s\S]{0,300}?public\.notifications\s*\(/);
    expect(body).toContain('public.create_in_app_notification(');
  });

  it('2. admin inbox rows carry severity, category and a real action path', () => {
    expect(body).toContain("CHECK (severity IS NULL OR severity IN ('info', 'warning', 'critical'))");
    expect(body).toContain("'onboarding', 'kundli', 'finance', 'system', 'content', 'announcement'");
    expect(body).toContain("CHECK (action_path IS NULL OR action_path LIKE '/%')");
    // Customer/Pandit rows keep all three columns NULL.
    expect(body).toMatch(/WHERE id = v_notification;/);
  });

  it('3. every operational event has an authoritative trigger', () => {
    expect(body).toContain('trg_admin_alert_pandit_application');
    expect(body).toContain('trg_admin_alert_kundli_document');
    expect(body).toContain('trg_admin_alert_refund');
    expect(body).toContain('trg_admin_alert_reconciliation');
    expect(body).toContain('trg_admin_alert_webhook');
    expect(body).toContain('trg_admin_alert_gateway_rate_limit');
    expect(body).toContain('trg_admin_alert_livekit_cleanup');
    expect(body).toContain('check_horoscope_content_readiness');
  });

  it('4. alerts dedupe on incident state and resolving clears the inbox row', () => {
    expect(body).toContain('CREATE TABLE IF NOT EXISTS public.admin_alert_incidents');
    expect(body).toContain("'admin.alert:' || p_alert_key || ':' || v_generation::TEXT");
    expect(body).toMatch(/IF v_incident\.status = 'open' THEN[\s\S]{0,400}RETURN NULL;/);
    expect(body).toContain('SET status = \'resolved\'');
    // A resolved/recovered incident must not linger in the admin inbox, and the
    // delete must be prefix-based (starts_with) so '_' in a bucket name is literal.
    expect(body).toMatch(
      /DELETE FROM public\.notifications[\s\S]{0,300}starts_with\(event_key, 'admin\.alert:' \|\| p_alert_key \|\| ':'\)/,
    );
  });

  it('5. announcement audiences are exactly the supported user roles', () => {
    expect(body).toMatch(/audience\s+TEXT NOT NULL CHECK \(audience IN \('all', 'customers', 'pandits'\)\)/);
    expect(body).not.toMatch(/audience[^;]*'(city|state|language|temple)'/i);
    // Admins hold the baseline customer role, so broadcasts exclude them.
    expect(body).toMatch(/NOT EXISTS \(\s*SELECT 1 FROM public\.user_roles ar[\s\S]{0,200}'admin', 'super_admin'/);
  });

  it('6. publication is idempotent and fan-out is bounded per call', () => {
    expect(body).toContain("'admin.announcement:' || v_ann.id::TEXT || ':' || v_recipient_id::TEXT");
    expect(body).toContain("IF v_ann.status = 'published' THEN");
    expect(body).toContain("'already_published', true");
    expect(body).toContain('LIMIT 1');
    expect(body).toContain('GREATEST(1, LEAST(COALESCE(p_limit, 200), 1000))');
    expect(body).toContain("'admin-announcement-fanout'");
  });

  it('7. drafts never notify and publication is audited', () => {
    expect(body).toMatch(/WHERE status = 'published' AND fanout_completed_at IS NULL/);
    expect(body).toContain("'announcement.published'");
    expect(body).toContain("'announcement.created'");
    expect(body).toContain("'announcement.archived'");
  });

  it('8. client privileges and RLS are not widened', () => {
    expect(body).not.toMatch(/CREATE POLICY[^;]*notifications[^;]*INSERT/i);
    expect(body).not.toMatch(/GRANT INSERT ON TABLE public\.notifications/i);
    expect(body).toContain('REVOKE ALL ON TABLE public.admin_alert_incidents FROM PUBLIC, anon, authenticated');
    expect(body).toContain('REVOKE ALL ON TABLE public.admin_announcements FROM PUBLIC, anon, authenticated');
    expect(body).toContain('GRANT SELECT ON TABLE public.admin_announcements TO authenticated;');
    expect(body).toContain('SECURITY DEFINER');
    expect(body).toContain("SET search_path = ''");
  });

  it('9. announcement writes cannot bypass the audited RPCs', () => {
    // Only the SELECT policy is created; earlier write policies are dropped.
    expect(body).toContain('DROP POLICY IF EXISTS "admin_announcements_insert_admin"');
    expect(body).toContain('DROP POLICY IF EXISTS "admin_announcements_update_admin"');
    expect(body).not.toMatch(/CREATE POLICY "admin_announcements_(insert|update)_admin"/);
    // No direct INSERT/UPDATE grant reaches authenticated.
    expect(body).not.toMatch(
      /GRANT\s+(INSERT|UPDATE|ALL)[^;]*ON TABLE public\.admin_announcements TO[^;]*authenticated/,
    );
    // The audited RPCs remain the only write path.
    for (const fn of ['save_admin_announcement', 'publish_admin_announcement', 'archive_admin_announcement']) {
      expect(body).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\)[\\s\\S]{0,120}TO authenticated`),
      );
    }
  });

  it('10. no backfill and no touching of earlier phase producers', () => {
    expect(body).not.toMatch(/INSERT INTO public\.notifications[\s\S]{0,200}SELECT/);
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.trg_notify_booking_event');
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.dispatch_daily_horoscope_notifications');
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.dispatch_scheduled_notifications');
  });
});

describe('mobile contract for admin.announcement', () => {
  it('11. the type is known and has no invented navigation destination', () => {
    expect(isKnownNotificationType('admin.announcement')).toBe(true);
    expect(NOTIFICATION_NAV_MAP['admin.announcement']).toBeNull();
  });

  it('12. admin-authored text is never replaced by client copy', () => {
    const notification = {
      type: 'admin.announcement',
      title: 'Scheduled maintenance',
      body: 'The app will be unavailable from 2am to 3am IST.',
    };

    expect(localizeNotification(notification, 'hi')).toEqual({
      title: 'Scheduled maintenance',
      body: 'The app will be unavailable from 2am to 3am IST.',
    });
    expect(localizeNotification(notification, 'en')).toEqual({
      title: 'Scheduled maintenance',
      body: 'The app will be unavailable from 2am to 3am IST.',
    });
  });

  it('13. the notification centre labels the type in both languages', () => {
    const screen = fs.readFileSync(
      path.resolve(__dirname, '../src/features/notifications/screens/NotificationsScreen.tsx'),
      'utf8',
    ) as string;

    expect(screen).toContain("'admin.announcement': { hi: 'सूचना', en: 'Announcement' }");
    expect(screen).toContain("'admin.announcement': { family: 'Ionicons', name: 'notifications'");
  });
});
