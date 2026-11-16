/**
 * ControlBar
 *
 * Media controls for Kashi Veda Live Puja Sanctum sessions.
 *
 * Provides:
 * - Toggle microphone (mute / unmute)
 * - Toggle camera (on / off)
 * - Switch camera (front / back)
 * - Leave session
 *
 * @module features/livekit/components/ControlBar
 */

import React from 'react';
import { View, TouchableOpacity, Text, StyleSheet, StyleProp, ViewStyle, Platform } from 'react-native';
import { useTheme } from '../../../shared/theme/index.ts';
import { useLanguage } from '../../../shared/i18n/index.ts';
import { Ionicons } from '../../../shared/components/icons/index.ts';

interface ControlBarProps {
  isCameraEnabled: boolean;
  isMicrophoneEnabled: boolean;
  isFrontCamera?: boolean;
  isFullScreen?: boolean;
  isLandscape?: boolean;
  selectedAudioOutput?: string | null;
  onToggleCamera: () => void;
  onToggleMicrophone: () => void;
  onSwitchCamera?: () => void;
  onToggleFullScreen?: () => void;
  onSelectAudioOutput?: () => void;
  onLeave: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

export default function ControlBar({
  isCameraEnabled,
  isMicrophoneEnabled,
  isFrontCamera = true,
  isFullScreen = false,
  isLandscape = false,
  selectedAudioOutput,
  onToggleCamera,
  onToggleMicrophone,
  onSwitchCamera,
  onToggleFullScreen,
  onSelectAudioOutput,
  onLeave,
  disabled = false,
  style,
}: ControlBarProps): React.JSX.Element {
  const { colors, radii, spacing } = useTheme();
  const { pick } = useLanguage();

  return (
    <View
      style={[
        isLandscape ? styles.containerLandscape : styles.container,
        {
          backgroundColor: colors.surfaceCard,
          borderTopColor: colors.borderDefault,
          borderRadius: radii.md,
          borderColor: colors.borderDefault,
        },
        style,
      ]}
    >
      <View style={[styles.controlsRow, isLandscape && styles.controlsRowLandscape]}>
        {/* Microphone Toggle */}
        <TouchableOpacity
          style={[
            styles.button,
            {
              backgroundColor: isMicrophoneEnabled ? colors.surfaceSubtle : colors.errorBg,
              borderColor: isMicrophoneEnabled ? colors.borderAccent : colors.statusAlert,
              borderRadius: radii.sm,
            },
          ]}
          onPress={onToggleMicrophone}
          disabled={disabled}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={isMicrophoneEnabled ? 'Mute Microphone' : 'Unmute Microphone'}
        >
          <Ionicons
            name={isMicrophoneEnabled ? 'mic' : 'mic-off'}
            size={20}
            color={isMicrophoneEnabled ? colors.brandPrimary : colors.statusAlert}
            style={styles.buttonIcon}
          />
          <Text
            style={[
              styles.buttonLabel,
              { color: isMicrophoneEnabled ? colors.brandPrimary : colors.statusAlert },
            ]}
          >
            {isMicrophoneEnabled ? pick('म्यूट', 'Mute') : pick('अनम्यूट', 'Unmute')}
          </Text>
        </TouchableOpacity>

        {/* Camera Toggle */}
        <TouchableOpacity
          style={[
            styles.button,
            {
              backgroundColor: isCameraEnabled ? colors.surfaceSubtle : colors.errorBg,
              borderColor: isCameraEnabled ? colors.borderAccent : colors.statusAlert,
              borderRadius: radii.sm,
            },
          ]}
          onPress={onToggleCamera}
          disabled={disabled}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={isCameraEnabled ? 'Turn Off Camera' : 'Turn On Camera'}
        >
          <Ionicons
            name={isCameraEnabled ? 'videocam' : 'videocam-off'}
            size={20}
            color={isCameraEnabled ? colors.brandPrimary : colors.statusAlert}
            style={styles.buttonIcon}
          />
          <Text
            style={[
              styles.buttonLabel,
              { color: isCameraEnabled ? colors.brandPrimary : colors.statusAlert },
            ]}
          >
            {isCameraEnabled ? pick('कैमरा बंद', 'Stop Cam') : pick('कैमरा चालू', 'Start Cam')}
          </Text>
        </TouchableOpacity>

        {/* Audio Output Selector (Bluetooth / Headset / Speaker / Earpiece / iOS Picker) */}
        {onSelectAudioOutput && (
          <TouchableOpacity
            style={[
              styles.button,
              {
                backgroundColor: colors.surfaceSubtle,
                borderColor: colors.borderAccent,
                borderRadius: radii.sm,
              },
            ]}
            onPress={onSelectAudioOutput}
            disabled={disabled}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={`Audio Output: ${selectedAudioOutput ?? 'Speaker'}`}
          >
            <Ionicons
              name={
                selectedAudioOutput === 'bluetooth'
                  ? 'bluetooth-outline'
                  : selectedAudioOutput === 'headset'
                  ? 'headset-outline'
                  : selectedAudioOutput === 'earpiece'
                  ? 'call-outline'
                  : 'volume-high-outline'
              }
              size={20}
              color={colors.brandPrimary}
              style={styles.buttonIcon}
            />
            <Text style={[styles.buttonLabel, { color: colors.brandPrimary }]}>
              {selectedAudioOutput === 'bluetooth'
                ? pick('ब्लूटूथ', 'Bluetooth')
                : selectedAudioOutput === 'headset'
                ? pick('हेडफोन', 'Headset')
                : selectedAudioOutput === 'earpiece'
                ? pick('ईयरपीस', 'Earpiece')
                : Platform.OS === 'ios'
                ? pick('ऑडियो', 'Audio')
                : pick('स्पीकर', 'Speaker')}
            </Text>
          </TouchableOpacity>
        )}

        {/* Switch Camera (Flip) */}
        {onSwitchCamera && (
          <TouchableOpacity
            style={[
              styles.button,
              {
                backgroundColor: colors.surfaceSubtle,
                borderColor: colors.borderAccent,
                borderRadius: radii.sm,
              },
            ]}
            onPress={onSwitchCamera}
            disabled={disabled || !isCameraEnabled}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Switch Camera"
          >
            <Ionicons
              name="camera-reverse-outline"
              size={20}
              color={colors.brandPrimary}
              style={styles.buttonIcon}
            />
            <Text style={[styles.buttonLabel, { color: colors.brandPrimary }]}>
              {isFrontCamera ? pick('सामने', 'Front') : pick('पीछे', 'Back')}
            </Text>
          </TouchableOpacity>
        )}

        {/* Full-Screen Toggle (⛶ / Contract) */}
        {onToggleFullScreen && (
          <TouchableOpacity
            style={[
              styles.button,
              {
                backgroundColor: colors.surfaceSubtle,
                borderColor: colors.borderAccent,
                borderRadius: radii.sm,
              },
            ]}
            onPress={onToggleFullScreen}
            disabled={disabled}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={isFullScreen ? 'Exit Full Screen' : 'Enter Full Screen'}
          >
            <Ionicons
              name={isFullScreen ? 'contract-outline' : 'expand-outline'}
              size={20}
              color={colors.brandPrimary}
              style={styles.buttonIcon}
            />
            <Text style={[styles.buttonLabel, { color: colors.brandPrimary }]}>
              {isFullScreen ? pick('सामान्य', 'Exit') : pick('पूर्ण स्क्रीन', 'Full')}
            </Text>
          </TouchableOpacity>
        )}

        {/* In Landscape mode, place Leave button directly in the row */}
        {isLandscape && (
          <TouchableOpacity
            style={[
              styles.button,
              styles.leaveButtonLandscape,
              {
                backgroundColor: colors.statusAlert,
                borderColor: colors.statusAlert,
                borderRadius: radii.sm,
              },
            ]}
            onPress={onLeave}
            disabled={disabled}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel="Leave Live Sanctum"
          >
            <Ionicons
              name="exit-outline"
              size={20}
              color={colors.surfaceCard}
              style={styles.buttonIcon}
            />
            <Text style={[styles.buttonLabel, { color: colors.surfaceCard, fontWeight: '700' }]}>
              {pick('प्रस्थान', 'Leave')}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* In Portrait mode, Leave Room Action sits as a prominent bottom bar */}
      {!isLandscape && (
        <TouchableOpacity
          style={[
            styles.leaveButton,
            {
              backgroundColor: colors.statusAlert,
              borderRadius: radii.md,
            },
          ]}
          onPress={onLeave}
          disabled={disabled}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Leave Live Sanctum"
        >
          <Ionicons
            name="exit-outline"
            size={18}
            color={colors.surfaceCard}
            style={styles.leaveIcon}
          />
          <Text style={[styles.leaveLabel, { color: colors.surfaceCard }]}>
            {pick('गर्भगृह से प्रस्थान', 'Leave Live Sanctum')}
          </Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 3,
    maxWidth: 680,
    alignSelf: 'center',
    width: '100%',
  },
  containerLandscape: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderWidth: 1,
    elevation: 4,
    maxWidth: 680,
    alignSelf: 'center',
    width: '100%',
  },
  controlsRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    marginBottom: 6,
  },
  controlsRowLandscape: {
    marginBottom: 0,
    justifyContent: 'space-evenly',
  },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 48,
    minHeight: 46,
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderWidth: 1,
  },
  buttonIcon: {
    marginBottom: 2,
  },
  buttonLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  leaveButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    paddingVertical: 8,
    paddingHorizontal: 16,
    marginTop: 2,
  },
  leaveButtonLandscape: {
    paddingHorizontal: 12,
  },
  leaveIcon: {
    marginRight: 6,
  },
  leaveLabel: {
    fontWeight: '700',
    fontSize: 13,
  },
});
