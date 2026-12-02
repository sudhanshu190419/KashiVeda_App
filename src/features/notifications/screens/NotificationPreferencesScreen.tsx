// src/features/notifications/screens/NotificationPreferencesScreen.tsx
//
// PHASE A / G of Coverage Phase 3: the client must understand every reminder
// type before a producer emits it, and the user must be able to switch the
// three reminder categories off. The screen is shared by customer mode and
// Pandit mode — a profile has one set of preferences regardless of mode, which
// is exactly how `public.user_notification_preferences` is keyed.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Share, StyleSheet, Switch, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import {
  AppBar,
  Ionicons,
  LoadingState,
  ScreenWrapper,
  VCard,
  VText,
} from '../../../shared/components/index.ts';
import { useTheme } from '../../../shared/theme/index.ts';
import { useLanguage } from '../../../shared/i18n/index.ts';
import { useAuth } from '../../auth/AuthContext.tsx';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationPreferences,
  notificationPreferencesService,
} from '../services/notificationPreferencesService.ts';
import { useFcm } from '../hooks/useFcm';

type PreferenceKey = keyof NotificationPreferences;

interface PreferenceRow {
  key: PreferenceKey;
  icon: string;
  title: { hi: string; en: string };
  description: { hi: string; en: string };
}

const PREFERENCE_ROWS: PreferenceRow[] = [
  {
    key: 'booking_reminders_enabled',
    icon: 'calendar-clear-outline',
    title: { hi: 'पूजा रिमाइंडर', en: 'Puja Reminders' },
    description: {
      hi: 'पूजा से 24 घंटे और 1 घंटे पहले, तथा व्यक्तिगत पूजा से 30 मिनट पहले सूचना।',
      en: 'A reminder 24 hours and 1 hour before your Puja, and 30 minutes before an in-person Puja.',
    },
  },
  {
    key: 'live_session_reminders_enabled',
    icon: 'videocam-outline',
    title: { hi: 'ऑनलाइन सत्र रिमाइंडर', en: 'Online Session Reminders' },
    description: {
      hi: 'ऑनलाइन पूजा सत्र शुरू होने से 30 मिनट पहले सूचना।',
      en: 'A reminder 30 minutes before an online Puja session begins.',
    },
  },
  {
    key: 'astrology_expiry_reminders_enabled',
    icon: 'hourglass-outline',
    title: { hi: 'ज्योतिष सदस्यता समाप्ति', en: 'Astrology Subscription Expiry' },
    description: {
      hi: 'ज्योतिष सदस्यता समाप्त होने से 3 दिन पहले सूचना।',
      en: 'A reminder 3 days before your astrology subscription ends.',
    },
  },
];

export const NotificationPreferencesScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const { colors, spacing, radii } = useTheme();
  const { pick } = useLanguage();
  const { profile, user } = useAuth();

  const userId = profile?.id ?? user?.id ?? null;

  const [preferences, setPreferences] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const savedNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The last value confirmed by the server, used to roll back a failed save.
  const confirmed = useRef<NotificationPreferences>(DEFAULT_NOTIFICATION_PREFERENCES);

  const { permissionStatus, fcmToken, requestPermission } = useFcm();
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  const handleShareToken = useCallback(async () => {
    if (!fcmToken) return;
    try {
      await Share.share({
        title: 'KashiVeda FCM Token',
        message: fcmToken,
      });
      setCopiedNotice(pick('टोकन कॉपी/शेयर किया गया', 'FCM token ready to paste in Firebase Console'));
      setTimeout(() => setCopiedNotice(null), 3000);
    } catch {
      // non-blocking
    }
  }, [fcmToken, pick]);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      if (!userId) {
        setLoading(false);
        setError(pick('प्राथमिकताएं लोड करने के लिए साइन इन करें।', 'Sign in to manage your reminders.'));
        return;
      }
      try {
        setLoading(true);
        setError(null);
        const loaded = await notificationPreferencesService.fetch(userId);
        if (cancelled) return;
        confirmed.current = loaded;
        setPreferences(loaded);
      } catch (err: any) {
        if (cancelled) return;
        setError(
          err?.message ||
            pick('प्राथमिकताएं लोड नहीं हो सकीं।', 'Unable to load your notification preferences.'),
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [pick, userId]);

  useEffect(
    () => () => {
      if (savedNoticeTimer.current) clearTimeout(savedNoticeTimer.current);
    },
    [],
  );

  const handleToggle = useCallback(
    async (key: PreferenceKey, nextValue: boolean) => {
      if (!userId) return;

      const previous = preferences;
      const next = { ...previous, [key]: nextValue };

      // Optimistic: the switch responds immediately, then rolls back on failure.
      setPreferences(next);
      setSavedNotice(null);
      setSaving(true);
      setError(null);

      try {
        await notificationPreferencesService.save(userId, next);
        confirmed.current = next;
        setSavedNotice(pick('सहेजा गया', 'Saved'));
        if (savedNoticeTimer.current) clearTimeout(savedNoticeTimer.current);
        savedNoticeTimer.current = setTimeout(() => setSavedNotice(null), 2000);
      } catch (err: any) {
        setPreferences(confirmed.current);
        setError(
          err?.message ||
            pick('प्राथमिकता सहेजी नहीं जा सकी।', 'Unable to save your notification preferences.'),
        );
      } finally {
        setSaving(false);
      }
    },
    [pick, preferences, userId],
  );

  return (
    <ScreenWrapper scrollable background="surfaceBase">
      <AppBar
        title={pick('सूचना प्राथमिकताएं', 'Notification Preferences')}
        showBackButton
        onBackPress={() => navigation.goBack()}
        testID="notification-preferences-appbar"
      />

      <View style={[styles.container, { paddingHorizontal: spacing.lg, paddingTop: spacing.md }]}>
        {loading ? (
          <View style={styles.loadingWrap}>
            <LoadingState
              message={pick('प्राथमिकताएं लोड हो रही हैं...', 'Loading your preferences...')}
              fullScreen={false}
            />
          </View>
        ) : (
          <>
            <VCard elevation={1} style={styles.card}>
              <VText variant="titleMedium">
                {pick('रिमाइंडर सेटिंग्स', 'Reminder Settings')}
              </VText>
              <VText variant="caption" color={colors.textMuted} style={styles.cardIntro}>
                {pick(
                  'ये रिमाइंडर ऐप के भीतर सूचना केंद्र में दिखाई देते हैं।',
                  'These reminders appear inside the app notification centre.',
                )}
              </VText>

              {PREFERENCE_ROWS.map((row, index) => (
                <View
                  key={row.key}
                  style={[
                    styles.row,
                    index > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: colors.borderDefault,
                      paddingTop: spacing.md,
                      marginTop: spacing.md,
                    },
                  ]}
                >
                  <View style={[styles.iconCircle, { backgroundColor: colors.surfaceSubtle }]}>
                    <Ionicons name={row.icon} size={20} color={colors.brandPrimary} />
                  </View>
                  <View style={styles.rowText}>
                    <VText variant="labelLarge">{pick(row.title.hi, row.title.en)}</VText>
                    <VText variant="caption" color={colors.textMuted} style={styles.rowDescription}>
                      {pick(row.description.hi, row.description.en)}
                    </VText>
                  </View>
                  <Switch
                    value={preferences[row.key]}
                    onValueChange={(value) => void handleToggle(row.key, value)}
                    disabled={saving || !userId}
                    trackColor={{ false: colors.borderDefault, true: colors.brandPrimary }}
                    thumbColor={colors.surfaceCard}
                    accessibilityLabel={pick(row.title.hi, row.title.en)}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: preferences[row.key], disabled: saving || !userId }}
                    testID={`notification-preference-${row.key}`}
                  />
                </View>
              ))}
            </VCard>

            {error ? (
              <VText
                variant="caption"
                color={colors.errorFg}
                style={styles.statusText}
                testID="notification-preferences-error"
              >
                {error}
              </VText>
            ) : null}

            {savedNotice ? (
              <VText
                variant="caption"
                color={colors.successFg}
                style={styles.statusText}
                testID="notification-preferences-saved"
              >
                {savedNotice}
              </VText>
            ) : null}

            <VCard
              elevation={0}
              style={[
                styles.noteCard,
                { backgroundColor: colors.surfaceSubtle, borderColor: colors.borderDefault, borderRadius: radii.md },
              ]}
            >
              <VText variant="caption" color={colors.textMuted}>
                {pick(
                  'भुगतान, रिफंड, रद्दीकरण और बुकिंग से जुड़ी जानकारी हमेशा भेजी जाती है और इन्हें बंद नहीं किया जा सकता।',
                  'Payment, refund, cancellation and booking-status updates are always sent and cannot be turned off.',
                )}
              </VText>
            </VCard>

            {/* System Push Notification Device Status */}
            <VCard elevation={1} style={[styles.card, { marginTop: spacing.md }]}>
              <View style={styles.row}>
                <View style={[styles.iconCircle, { backgroundColor: colors.surfaceSubtle }]}>
                  <Ionicons
                    name={permissionStatus === 'granted' ? 'notifications' : 'notifications-off-outline'}
                    size={20}
                    color={permissionStatus === 'granted' ? colors.statusActive : colors.brandPrimary}
                  />
                </View>
                <View style={styles.rowText}>
                  <VText variant="labelLarge">
                    {pick('डिवाइस पुश नोटिफिकेशन', 'Device Push Notifications')}
                  </VText>
                  <VText variant="caption" color={colors.textMuted} style={styles.rowDescription}>
                    {permissionStatus === 'granted'
                      ? pick('सिस्टम नोटिफिकेशन सक्षम हैं।', 'Push notifications are enabled on this device.')
                      : pick('सिस्टम नोटिफिकेशन अक्षम हैं।', 'Push notifications are disabled on this device.')}
                  </VText>
                </View>
                {permissionStatus !== 'granted' && permissionStatus !== 'not_applicable' && (
                  <TouchableOpacity
                    onPress={() => void requestPermission()}
                    style={[styles.enableBtn, { backgroundColor: colors.brandPrimary, borderRadius: radii.sm }]}
                    accessibilityRole="button"
                    accessibilityLabel={pick('अनुमति दें', 'Enable')}
                  >
                    <VText variant="caption" color={colors.textOnPrimary} style={{ fontWeight: '700' }}>
                      {pick('सक्षम करें', 'Enable')}
                    </VText>
                  </TouchableOpacity>
                )}
              </View>
            </VCard>

            {/* Development-Only Firebase Console Testing Utility */}
            {__DEV__ && (
              <VCard elevation={0} style={[styles.devCard, { borderColor: colors.borderDefault, borderRadius: radii.md }]}>
                <VText variant="labelLarge" color={colors.brandPrimary}>
                  🛠️ Developer Diagnostics (FCM Testing)
                </VText>
                <VText variant="caption" color={colors.textMuted} style={{ marginTop: 4 }}>
                  Send a test notification from Firebase Console &gt; Cloud Messaging &gt; Send test message.
                </VText>

                <View style={[styles.tokenBox, { backgroundColor: colors.surfaceSubtle }]}>
                  <VText variant="caption" numberOfLines={2} ellipsizeMode="middle" style={{ fontFamily: 'monospace' }}>
                    {fcmToken || 'Retrieving FCM registration token...'}
                  </VText>
                </View>

                {fcmToken ? (
                  <TouchableOpacity
                    onPress={handleShareToken}
                    style={[styles.copyBtn, { backgroundColor: colors.brandPrimary, borderRadius: radii.sm }]}
                    accessibilityRole="button"
                    accessibilityLabel="Copy FCM Token"
                  >
                    <VText variant="caption" color={colors.textOnPrimary} style={{ fontWeight: '700' }}>
                      Share / Copy FCM Token
                    </VText>
                  </TouchableOpacity>
                ) : null}

                {copiedNotice ? (
                  <VText variant="caption" color={colors.statusActive} style={{ marginTop: 6 }}>
                    {copiedNotice}
                  </VText>
                ) : null}

                <VText variant="caption" color={colors.textMuted} style={{ marginTop: 8 }}>
                  Configured Channels: puja_updates (High), booking_reminders (Default), astrology_insights (Default), general_announcements (Default)
                </VText>
              </VCard>
            )}
          </>
        )}
      </View>
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingBottom: 32,
  },
  loadingWrap: {
    paddingTop: 48,
  },
  card: {
    padding: 16,
  },
  cardIntro: {
    marginTop: 4,
    marginBottom: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  rowText: {
    flex: 1,
    marginRight: 12,
  },
  rowDescription: {
    marginTop: 2,
  },
  statusText: {
    marginTop: 12,
  },
  noteCard: {
    marginTop: 16,
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  noteSpacing: {
    marginTop: 8,
  },
  enableBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  devCard: {
    marginTop: 16,
    padding: 14,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  tokenBox: {
    marginTop: 8,
    padding: 8,
    borderRadius: 6,
  },
  copyBtn: {
    marginTop: 10,
    paddingVertical: 8,
    paddingHorizontal: 14,
    alignSelf: 'flex-start',
  },
});
