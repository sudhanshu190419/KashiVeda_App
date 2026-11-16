/**
 * AudioOutputSelectorModal
 *
 * Dedicated modal for selecting the active audio output device in Kashi Veda Live Sanctum:
 * - Speakerphone (Device Loudspeaker)
 * - Bluetooth Earbuds / Headset (ONLY shown when a compatible device is connected)
 * - Wired Earphones / Headset (ONLY shown when 3.5mm or USB-C earphones are plugged in)
 * - Phone Earpiece (for private listening)
 * - iOS Native Route Picker (for AirPods / Apple system routing)
 *
 * Designed with Kashi Veda devotional aesthetics:
 * - Gold/saffron accents
 * - Clean high-elevation card
 * - 48dp+ touch targets with explicit radio indicators
 *
 * @module features/livekit/components/AudioOutputSelectorModal
 */

import React from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  Platform,
} from 'react-native';
import { Ionicons } from '../../../shared/components/icons/index.ts';
import { useTheme } from '../../../shared/theme/index.ts';
import { useLanguage } from '../../../shared/i18n/index.ts';

export interface AudioOutputSelectorModalProps {
  visible: boolean;
  onClose: () => void;
  availableOutputs: string[];
  selectedOutput: string | null;
  onSelectOutput: (deviceId: string) => Promise<void> | void;
  onShowIOSPicker?: () => Promise<void> | void;
}

interface AudioOptionItem {
  id: string;
  icon: string;
  titleEn: string;
  titleHi: string;
  descEn: string;
  descHi: string;
  isIOSPicker?: boolean;
}

export default function AudioOutputSelectorModal({
  visible,
  onClose,
  availableOutputs,
  selectedOutput,
  onSelectOutput,
  onShowIOSPicker,
}: AudioOutputSelectorModalProps): React.JSX.Element {
  const { colors, radii, spacing, elevation } = useTheme();
  const { pick } = useLanguage();

  // Build the list of selectable options strictly based on hardware availability
  const options: AudioOptionItem[] = [];

  // 1. Bluetooth Earbuds / Headset — ONLY when a compatible device is available
  if (availableOutputs.includes('bluetooth')) {
    options.push({
      id: 'bluetooth',
      icon: 'bluetooth-outline',
      titleEn: 'Bluetooth Earbuds / Headset',
      titleHi: 'ब्लूटूथ ईयरबड्स / हेडसेट',
      descEn: 'Connected wireless audio device',
      descHi: 'कनेक्टेड वायरलेस ऑडियो उपकरण',
    });
  }

  // 2. Wired Headphones / Earphones — ONLY when plugged in
  if (availableOutputs.includes('headset')) {
    options.push({
      id: 'headset',
      icon: 'headset-outline',
      titleEn: 'Wired Earphones / Headset',
      titleHi: 'वायर्ड ईयरफोन / हेडसेट',
      descEn: '3.5mm or USB-C connected earphones',
      descHi: '3.5mm या USB-C कनेक्टेड ईयरफोन',
    });
  }

  // 3. Built-in Speakerphone — always available on smartphone
  if (availableOutputs.includes('speaker') || options.length === 0) {
    options.push({
      id: 'speaker',
      icon: 'volume-high-outline',
      titleEn: 'Speakerphone',
      titleHi: 'डिवाइस लाउडस्पीकर',
      descEn: 'Main device speaker for open listening',
      descHi: 'पवित्र मंत्रोच्चार सुनने हेतु मुख्य स्पीकर',
    });
  }

  // 4. Phone Earpiece — for private listening
  if (availableOutputs.includes('earpiece')) {
    options.push({
      id: 'earpiece',
      icon: 'call-outline',
      titleEn: 'Phone Earpiece',
      titleHi: 'फोन ईयरपीस',
      descEn: 'Private ear receiver',
      descHi: 'व्यक्तिगत श्रवण हेतु ईयरपीस',
    });
  }

  // 5. iOS System Route Picker — for AirPods & Apple audio routing
  if (Platform.OS === 'ios' && onShowIOSPicker) {
    options.push({
      id: 'ios_picker',
      icon: 'headset-outline',
      titleEn: 'AirPods & iOS Devices',
      titleHi: 'AirPods व iOS ऑडियो डिवाइस',
      descEn: 'Open Apple system audio route picker',
      descHi: 'Apple सिस्टम ऑडियो पिकर खोलें',
      isIOSPicker: true,
    });
  }

  const effectiveSelected = selectedOutput ?? 'speaker';

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="fade"
      onRequestClose={onClose}
      accessibilityViewIsModal={true}
    >
      <View style={styles.overlayContainer}>
        {/* Backdrop Press Dismiss */}
        <Pressable
          style={[styles.backdrop, { backgroundColor: colors.overlayScrim }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={pick('संवाद बंद करें', 'Close dialog')}
        />

        {/* Dialog Card */}
        <View
          style={[
            styles.dialogCard,
            {
              backgroundColor: colors.surfaceCard,
              borderColor: colors.borderAccent,
              borderRadius: radii.xl,
              ...elevation.elevation4,
            },
          ]}
        >
          {/* Header */}
          <View style={styles.headerRow}>
            <View style={styles.headerTitleRow}>
              <View
                style={[
                  styles.iconBadge,
                  {
                    backgroundColor: colors.surfaceSubtle,
                    borderColor: colors.borderAccent,
                    borderRadius: radii.full,
                  },
                ]}
              >
                <Ionicons name="volume-high" size={20} color={colors.brandPrimary} />
              </View>
              <View style={styles.headerTextGroup}>
                <Text style={[styles.title, { color: colors.textPrimary }]}>
                  {pick('ध्वनि आउटपुट चुनें', 'Select Audio Output')}
                </Text>
                <Text style={[styles.subtitle, { color: colors.textMuted }]}>
                  {pick('पूजा ध्वनि के लिए उपकरण चुनें', 'Select device for ritual audio')}
                </Text>
              </View>
            </View>

            <TouchableOpacity
              onPress={onClose}
              style={[
                styles.closeButton,
                {
                  borderRadius: radii.full,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={pick('बंद करें', 'Close')}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Ionicons name="close" size={20} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          {/* Options List */}
          <View style={styles.optionsList}>
            {options.map((option) => {
              const isSelected =
                !option.isIOSPicker &&
                (effectiveSelected === option.id ||
                  (option.id === 'speaker' && !availableOutputs.includes(effectiveSelected)));

              return (
                <TouchableOpacity
                  key={option.id}
                  style={[
                    styles.optionRow,
                    {
                      backgroundColor: isSelected ? colors.surfaceSubtle : colors.surfaceCard,
                      borderColor: isSelected ? colors.brandPrimary : colors.borderDefault,
                      borderRadius: radii.md,
                    },
                  ]}
                  onPress={() => {
                    if (option.isIOSPicker && onShowIOSPicker) {
                      onShowIOSPicker();
                    } else {
                      onSelectOutput(option.id);
                    }
                  }}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={`${pick(option.titleHi, option.titleEn)} ${
                    isSelected ? 'Selected' : ''
                  }`}
                >
                  <View
                    style={[
                      styles.optionIconContainer,
                      {
                        backgroundColor: isSelected ? colors.brandPrimary : colors.surfaceBase,
                        borderRadius: radii.sm,
                      },
                    ]}
                  >
                    <Ionicons
                      name={option.icon}
                      size={20}
                      color={isSelected ? '#FFFFFF' : colors.brandPrimary}
                    />
                  </View>

                  <View style={styles.optionTextContainer}>
                    <Text
                      style={[
                        styles.optionTitle,
                        {
                          color: isSelected ? colors.brandPrimary : colors.textPrimary,
                          fontWeight: isSelected ? '700' : '600',
                        },
                      ]}
                    >
                      {pick(option.titleHi, option.titleEn)}
                    </Text>
                    <Text style={[styles.optionDesc, { color: colors.textMuted }]}>
                      {pick(option.descHi, option.descEn)}
                    </Text>
                  </View>

                  <View style={styles.checkIndicator}>
                    {option.isIOSPicker ? (
                      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                    ) : isSelected ? (
                      <Ionicons
                        name="checkmark-circle"
                        size={22}
                        color={colors.brandPrimary}
                      />
                    ) : (
                      <Ionicons
                        name="ellipse-outline"
                        size={20}
                        color={colors.borderDefault}
                      />
                    )}
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlayContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  dialogCard: {
    width: '100%',
    maxWidth: 420,
    borderWidth: 1.5,
    padding: 20,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  headerTextGroup: {
    flex: 1,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    lineHeight: 22,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 1,
  },
  closeButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionsList: {
    gap: 10,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: 1.5,
    minHeight: 56,
  },
  optionIconContainer: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  optionTextContainer: {
    flex: 1,
  },
  optionTitle: {
    fontSize: 14,
    lineHeight: 18,
  },
  optionDesc: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  checkIndicator: {
    marginLeft: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

