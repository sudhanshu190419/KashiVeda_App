// src/features/notifications/components/NotificationPermissionModal.tsx
import React from 'react';
import { Modal, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Ionicons, VButton, VText } from '../../../shared/components/index.ts';
import { useLanguage } from '../../../shared/i18n/index.ts';
import { useTheme } from '../../../shared/theme/index.ts';

interface NotificationPermissionModalProps {
  visible: boolean;
  onAllow: () => void;
  onDismiss: () => void;
  isSettingsMode?: boolean;
}

export const NotificationPermissionModal: React.FC<NotificationPermissionModalProps> = ({
  visible,
  onAllow,
  onDismiss,
  isSettingsMode = false,
}) => {
  const { colors, spacing, radii } = useTheme();
  const { pick } = useLanguage();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onDismiss}
    >
      <View style={styles.overlay}>
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surfaceCard,
              borderRadius: radii.xl,
              padding: spacing.xl,
              borderColor: colors.borderDefault,
            },
          ]}
        >
          {/* Header Icon */}
          <View
            style={[
              styles.iconWrapper,
              { backgroundColor: colors.surfaceSubtle },
            ]}
          >
            <Ionicons
              name="notifications"
              size={32}
              color={colors.brandPrimary}
            />
          </View>

          {/* Title */}
          <VText variant="titleMedium" style={styles.title}>
            {isSettingsMode
              ? pick('सूचनाएं सक्षम करें', 'Enable Notifications')
              : pick('सूचनाएं चालू करें', 'Stay Connected with KashiVeda')}
          </VText>

          {/* Description */}
          <VText
            variant="bodyMedium"
            color={colors.textMuted}
            style={styles.description}
          >
            {isSettingsMode
              ? pick(
                  'पूजा के महत्वपूर्ण अपडेट, पंडित जी का आगमन, मुहूर्त रिमाइंडर और दैनिक राशिफल सीधे अपने फोन पर पाने के लिए कृपया सेटिंग्स में जाकर सूचनाएं सक्षम करें।',
                  'To receive sacred puja updates, pandit arrival alerts, muhurat reminders, and daily Vedic guidance, please enable notifications in your Android Settings.'
                )
              : pick(
                  'पूजा के महत्वपूर्ण अपडेट, पंडित जी का आगमन, मुहूर्त रिमाइंडर और दैनिक राशिफल सीधे अपने फोन पर पाएं।',
                  'Get real-time updates for your sacred pujas, pandit arrival notifications, timely muhurat reminders, and daily Vedic astrological guidance.'
                )}
          </VText>

          {/* Value Highlights */}
          <View style={styles.features}>
            <View style={styles.featureRow}>
              <Ionicons
                name="checkmark-circle"
                size={18}
                color={colors.statusActive}
              />
              <VText variant="caption" style={styles.featureText}>
                {pick('पूजा एवं संकल्प रिमाइंडर', 'Puja & Sankalp Reminders')}
              </VText>
            </View>
            <View style={styles.featureRow}>
              <Ionicons
                name="checkmark-circle"
                size={18}
                color={colors.statusActive}
              />
              <VText variant="caption" style={styles.featureText}>
                {pick('दैनिक वैदिक राशिफल', 'Daily Vedic Astrology')}
              </VText>
            </View>
            <View style={styles.featureRow}>
              <Ionicons
                name="checkmark-circle"
                size={18}
                color={colors.statusActive}
              />
              <VText variant="caption" style={styles.featureText}>
                {pick('लाइव सत्र अलर्ट', 'Live Video Session Alerts')}
              </VText>
            </View>
          </View>

          {/* Action Buttons */}
          <View style={styles.buttonContainer}>
            <VButton
              label={
                isSettingsMode
                  ? pick('सेटिंग्स खोलें', 'Open Android Settings')
                  : pick('सूचनाएं सक्षम करें', 'Allow Notifications')
              }
              variant="primary"
              size="lg"
              fullWidth
              onPress={onAllow}
            />
            <TouchableOpacity
              onPress={onDismiss}
              style={[styles.dismissBtn, { marginTop: spacing.md }]}
              accessibilityRole="button"
              accessibilityLabel={pick('बाद में', 'Maybe Later')}
            >
              <VText variant="labelMedium" color={colors.textMuted}>
                {pick('बाद में', 'Maybe Later')}
              </VText>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(7, 9, 14, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  iconWrapper: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  title: {
    textAlign: 'center',
    marginBottom: 8,
  },
  description: {
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 16,
  },
  features: {
    width: '100%',
    gap: 8,
    marginBottom: 24,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  featureText: {
    flex: 1,
  },
  buttonContainer: {
    width: '100%',
    alignItems: 'center',
  },
  dismissBtn: {
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
});

