// src/features/notifications/services/notificationPreferencesService.ts
import { supabase } from '../../../infrastructure/supabase/client';

/**
 * Reminder categories a user may switch off.
 *
 * Only scheduled reminders are configurable. Transactional notifications
 * (payments, refunds, cancellations, assignment, application decisions,
 * payouts) are account-critical and stay outside this table entirely.
 */
export interface NotificationPreferences {
  booking_reminders_enabled: boolean;
  live_session_reminders_enabled: boolean;
  astrology_expiry_reminders_enabled: boolean;
}

/**
 * The server's default when no preference row exists: everything on.
 * Mirrors `public.notification_preference_enabled`, so the screen shows what
 * the dispatcher will actually do before the first save.
 */
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  booking_reminders_enabled: true,
  live_session_reminders_enabled: true,
  astrology_expiry_reminders_enabled: true,
};

const PREFERENCE_COLUMNS =
  'booking_reminders_enabled, live_session_reminders_enabled, astrology_expiry_reminders_enabled';

export const notificationPreferencesService = {
  /**
   * Reads the caller's row. RLS restricts the query to that user, and a missing
   * row is not an error — it means every reminder is still enabled.
   */
  async fetch(userId: string): Promise<NotificationPreferences> {
    if (!userId) {
      throw new Error('A signed-in user is required to load notification preferences.');
    }

    const { data, error } = await supabase
      .from('user_notification_preferences')
      .select(PREFERENCE_COLUMNS)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      if (__DEV__) {
        console.error('[notificationPreferencesService] fetch failed:', {
          code: error.code,
          message: error.message,
        });
      }
      throw new Error('Unable to load your notification preferences. Please try again.');
    }

    if (!data) return { ...DEFAULT_NOTIFICATION_PREFERENCES };

    return {
      booking_reminders_enabled: data.booking_reminders_enabled,
      live_session_reminders_enabled: data.live_session_reminders_enabled,
      astrology_expiry_reminders_enabled: data.astrology_expiry_reminders_enabled,
    };
  },

  /**
   * Writes the full preference set. Upsert rather than update so the first save
   * creates the row; RLS makes the insert policy and the update policy both
   * require `user_id = auth.uid()`.
   */
  async save(
    userId: string,
    preferences: NotificationPreferences,
  ): Promise<NotificationPreferences> {
    if (!userId) {
      throw new Error('A signed-in user is required to save notification preferences.');
    }

    const { error } = await supabase.from('user_notification_preferences').upsert(
      {
        user_id: userId,
        ...preferences,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    );

    if (error) {
      if (__DEV__) {
        console.error('[notificationPreferencesService] save failed:', {
          code: error.code,
          message: error.message,
        });
      }
      if (error.code === '42501' || error.message?.toLowerCase().includes('policy')) {
        throw new Error('You can only change your own notification preferences.');
      }
      throw new Error('Unable to save your notification preferences. Please try again.');
    }

    return preferences;
  },
};
