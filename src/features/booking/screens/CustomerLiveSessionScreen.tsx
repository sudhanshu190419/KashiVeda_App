// src/features/booking/screens/CustomerLiveSessionScreen.tsx
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  StyleSheet,
  View,
  ActivityIndicator,
  Alert,
  TouchableOpacity,
  Pressable,
  StatusBar,
  AppState,
  useWindowDimensions,
  BackHandler,
  PanResponder,
  Animated,
  Modal,
  ScrollView,
} from "react-native";
import { RouteProp, useNavigation, useRoute } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import {
  useLiveKit,
  LiveKitVideoView,
  ControlBar,
  useAutoHideControls,
  AudioOutputSelectorModal,
} from "../../livekit/index.ts";
import { LiveStatusPill } from "../../../shared/components/spiritual/LiveStatusPill.tsx";
import { SolarBrandGlyph } from "../../../shared/components/foundations/SolarBrandGlyph.tsx";
import { ActionDialog } from "../../../shared/components/feedback/ActionDialog.tsx";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { Text } from "../../../shared/components/ui/index.ts";

type CustomerLiveSessionRouteProp = RouteProp<
  {
    params: {
      bookingId: string;
      roomName: string;
      token: string;
      serverUrl: string;
      pujaName: string;
      panditName: string;
      scheduledEndAt?: string;
      cutoffAt?: string;
    };
  },
  "params"
>;

export const CustomerLiveSessionScreen: React.FC = () => {
  const navigation = useNavigation();
  const route = useRoute<CustomerLiveSessionRouteProp>();
  const insets = useSafeAreaInsets();
  const { colors, radii, spacing } = useTheme();
  const { language, pick } = useLanguage();
  const isHi = language === "hi";

  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const isTablet = Math.min(width, height) >= 600;

  const {
    token = "",
    serverUrl = "",
    pujaName = "Maha Rudrabhishek Puja",
    panditName = "Officiating Priest",
  } = route.params || {};

  const {
    roomState,
    room,
    isFrontCamera,
    audioOutputs,
    selectedAudioOutput,
    connect,
    disconnect,
    toggleCamera,
    toggleMicrophone,
    switchCamera,
    selectAudioOutput,
    cycleAudioOutput,
    showAudioRoutePicker,
    refreshAudioOutputs,
  } = useLiveKit();

  const connectionAttemptedRef = useRef(false);

  // Screen UI state
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [showSankalpModal, setShowSankalpModal] = useState(false);
  const [showAudioModal, setShowAudioModal] = useState(false);
  const [pipCornerIndex, setPipCornerIndex] = useState<0 | 1 | 2 | 3>(0); // 0: bottom-right, 1: bottom-left, 2: top-left, 3: top-right
  const [showLeaveDialog, setShowLeaveDialog] = useState(false);
  const pan = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;

  // Auto-hide controls in full-screen mode (Google Meet-style show/hide)
  const isModalOpen = showLeaveDialog || showSankalpModal || showAudioModal;
  const {
    areControlsVisible,
    controlsOpacity,
    showControls,
    hideControls,
    toggleControls,
    resetTimer,
  } = useAutoHideControls({
    isFullScreen,
    hideDelayMs: 4000,
    isModalOpen,
  });

  const handleToggleCamera = useCallback(() => {
    toggleCamera();
    resetTimer();
  }, [toggleCamera, resetTimer]);

  const handleToggleMicrophone = useCallback(() => {
    toggleMicrophone();
    resetTimer();
  }, [toggleMicrophone, resetTimer]);

  const handleSwitchCamera = useCallback(() => {
    switchCamera();
    resetTimer();
  }, [switchCamera, resetTimer]);

  const handleToggleFullScreen = useCallback(() => {
    setIsFullScreen((prev) => !prev);
  }, []);

  // Authoritative Cutoff State & Client Safeguards
  const [cutoffWarning, setCutoffWarning] = useState<"5min" | "1min" | null>(null);
  const [isSessionExpired, setIsSessionExpired] = useState(false);

  const cutoffMs = useMemo(() => {
    if (route.params?.cutoffAt) {
      const t = new Date(route.params.cutoffAt).getTime();
      if (!isNaN(t)) return t;
    }
    if (route.params?.scheduledEndAt) {
      const t = new Date(route.params.scheduledEndAt).getTime();
      if (!isNaN(t)) return t + 30 * 60 * 1000;
    }
    return null;
  }, [route.params?.cutoffAt, route.params?.scheduledEndAt]);

  // Client-side Cutoff Countdown & AppState Foreground Recheck
  useEffect(() => {
    if (!cutoffMs) return;

    const evaluateCutoff = () => {
      const now = Date.now();
      const remainingMs = cutoffMs - now;

      if (remainingMs <= 0) {
        setIsSessionExpired(true);
        setCutoffWarning(null);
        disconnect();
        return;
      }

      if (remainingMs <= 60 * 1000) {
        setCutoffWarning("1min");
      } else if (remainingMs <= 5 * 60 * 1000) {
        setCutoffWarning("5min");
      } else {
        setCutoffWarning(null);
      }
    };

    evaluateCutoff();
    const intervalId = setInterval(evaluateCutoff, 1000);

    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        evaluateCutoff();
      }
    });

    return () => {
      clearInterval(intervalId);
      appStateSub.remove();
    };
  }, [cutoffMs, disconnect]);

  // Handle Android Back Navigation: exit full-screen first, or prompt leave
  useEffect(() => {
    const onBackPress = () => {
      if (isFullScreen) {
        setIsFullScreen(false);
        return true;
      }
      setShowLeaveDialog(true);
      return true;
    };

    const backHandler = BackHandler.addEventListener("hardwareBackPress", onBackPress);
    return () => backHandler.remove();
  }, [isFullScreen]);

  // Orientation and Full-Screen change: snap PiP to recommended default corner
  useEffect(() => {
    if (isLandscape) {
      setPipCornerIndex(3); // top-right in landscape
    } else {
      setPipCornerIndex(0); // bottom-right in portrait
    }
    pan.setValue({ x: 0, y: 0 });
  }, [isLandscape, isFullScreen, pan]);

  const handleLeaveRoom = useCallback(() => {
    disconnect();
    navigation.goBack();
  }, [disconnect, navigation]);

  const handleConfirmLeave = useCallback(() => {
    setShowLeaveDialog(false);
    handleLeaveRoom();
  }, [handleLeaveRoom]);

  const cyclePipCorner = useCallback(() => {
    setPipCornerIndex((prev) => ((prev + 1) % 4) as 0 | 1 | 2 | 3);
    pan.setValue({ x: 0, y: 0 });
  }, [pan]);

  // PanResponder for smooth dragging & snapping of the floating self-preview
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, gesture) =>
          Math.abs(gesture.dx) > 4 || Math.abs(gesture.dy) > 4,
        onPanResponderGrant: () => {
          pan.setOffset({
            x: (pan.x as any)._value || 0,
            y: (pan.y as any)._value || 0,
          });
          pan.setValue({ x: 0, y: 0 });
        },
        onPanResponderMove: Animated.event([null, { dx: pan.x, dy: pan.y }], {
          useNativeDriver: false,
        }),
        onPanResponderRelease: (_, gesture) => {
          pan.flattenOffset();
          // If small movement, treat as tap to cycle corner
          if (Math.abs(gesture.dx) < 6 && Math.abs(gesture.dy) < 6) {
            cyclePipCorner();
            return;
          }
          // If dragged, snap to appropriate corner based on drag displacement
          const currentCorner = pipCornerIndex;
          let targetCorner: 0 | 1 | 2 | 3 = currentCorner;
          const movedX = gesture.dx;
          const movedY = gesture.dy;
          if (Math.abs(movedX) > Math.abs(movedY)) {
            if (movedX > 30) {
              targetCorner = currentCorner === 1 ? 0 : currentCorner === 2 ? 3 : currentCorner;
            } else if (movedX < -30) {
              targetCorner = currentCorner === 0 ? 1 : currentCorner === 3 ? 2 : currentCorner;
            }
          } else {
            if (movedY > 30) {
              targetCorner = currentCorner === 3 ? 0 : currentCorner === 2 ? 1 : currentCorner;
            } else if (movedY < -30) {
              targetCorner = currentCorner === 0 ? 3 : currentCorner === 1 ? 2 : currentCorner;
            }
          }

          setPipCornerIndex(targetCorner);
          Animated.spring(pan, {
            toValue: { x: 0, y: 0 },
            useNativeDriver: false,
            friction: 7,
          }).start();
        },
      }),
    [pipCornerIndex, pan, cyclePipCorner]
  );

  // PiP Corner Position relative to the bounded Video Stage:
  // In full-screen mode, bottom corners are elevated above the floating bottom dock to guarantee 100% visibility.
  const getPipPositionStyle = () => {
    if (isFullScreen) {
      const bottomPad = (isLandscape ? 68 : 124) + (insets.bottom > 0 ? insets.bottom : 0);
      const topPad = 54 + (insets.top > 0 ? insets.top : 0);
      const sidePad = 12 + (isLandscape && insets.left > 0 ? insets.left : 0);
      switch (pipCornerIndex) {
        case 1:
          return { bottom: bottomPad, left: sidePad };
        case 2:
          return { top: topPad, left: sidePad };
        case 3:
          return { top: topPad, right: sidePad };
        case 0:
        default:
          return { bottom: bottomPad, right: sidePad };
      }
    }

    switch (pipCornerIndex) {
      case 1:
        return { bottom: 12, left: 12 };
      case 2:
        return { top: 12, left: 12 };
      case 3:
        return { top: 12, right: 12 };
      case 0:
      default:
        return { bottom: 12, right: 12 };
    }
  };

  // Safe Connect on Mount with Credentials Validation
  useEffect(() => {
    if (connectionAttemptedRef.current) return;
    if (!token || !serverUrl) {
      Alert.alert(
        pick("प्रवेश में त्रुटि", "Connection Error"),
        pick(
          "लाइव सत्र का टोकन या यूआरएल प्राप्त नहीं हुआ। कृपया पुनः प्रयास करें।",
          "Live sanctum token or server URL missing. Please rejoin from booking details."
        ),
        [{ text: pick("वापस जाएं", "Go Back"), onPress: () => navigation.goBack() }]
      );
      return;
    }

    connectionAttemptedRef.current = true;
    connect(serverUrl, token, {
      autoPublish: true,
    });

    return () => {
      disconnect();
    };
  }, [token, serverUrl, connect, disconnect, navigation, pick]);

  // Identify Participants
  const localParticipant = room?.localParticipant;
  const remoteParticipants = roomState.participants.filter((p) => !p.isLocal);
  const primaryRemote = remoteParticipants[0];

  const isConnecting = roomState.connectionState === "connecting";
  const isReconnecting = roomState.connectionState === "reconnecting";
  const isConnected = roomState.connectionState === "connected";
  const isError =
    roomState.connectionState === "error" ||
    (roomState.error !== null && !isConnected);

  return (
    <View style={[styles.container, { backgroundColor: colors.obsidianVoid }]}>
      <StatusBar barStyle="light-content" />

      {/* 1. Dedicated Top Sacred Header Bar (Standard Portrait Mode: Non-overlapping, Safe-Area aware) */}
      {!isFullScreen && !isLandscape && (
        <View
          style={[
            styles.headerContainer,
            {
              paddingTop: insets.top > 0 ? insets.top : spacing.sm,
              paddingHorizontal: spacing.md,
              backgroundColor: colors.obsidianVoid,
            },
          ]}
        >
          {/* Left: Back / Exit Button (48x48dp minimum touch target) */}
          <TouchableOpacity
            style={[
              styles.headerIconButton,
              {
                backgroundColor: colors.surfaceCard,
                borderColor: colors.borderDefault,
                borderRadius: radii.full,
              },
            ]}
            onPress={() => setShowLeaveDialog(true)}
            accessibilityRole="button"
            accessibilityLabel={isHi ? "कक्ष से बाहर जाएं" : "Leave room"}
          >
            <Ionicons name="chevron-back" size={24} color={colors.textPrimary} />
          </TouchableOpacity>

          {/* Center: LiveStatusPill, Title & Puja Name */}
          <View style={styles.headerCenter}>
            <View style={styles.pillWrapper}>
              <LiveStatusPill
                status="live"
                showRadarPulse={true}
                customLabel="LIVE RITUAL"
                customLabelHi="लाइव अनुष्ठान"
              />
            </View>
            <Text
              variant="captionMedium"
              color="#FFFFFF"
              style={[styles.headerTitle, { color: "#FFFFFF" }]}
              numberOfLines={1}
            >
              {pick("लाइव वीडियो गर्भगृह", "Live Video Sanctum")}
            </Text>
            <Text
              variant="caption"
              color={colors.brandPrimary}
              numberOfLines={1}
              ellipsizeMode="tail"
              style={styles.headerSubtitle}
            >
              {pujaName}
            </Text>
          </View>

          {/* Right Action Row: Camera Switch + Ritual Info (48x48dp touch targets) */}
          <View style={styles.headerRightActions}>
            <TouchableOpacity
              style={[
                styles.headerIconButton,
                {
                  backgroundColor: colors.surfaceCard,
                  borderColor: colors.borderDefault,
                  borderRadius: radii.full,
                  marginRight: 6,
                },
              ]}
              onPress={switchCamera}
              accessibilityRole="button"
              accessibilityLabel="Switch Camera"
            >
              <Ionicons name="camera-reverse-outline" size={22} color={colors.brandPrimary} />
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.headerIconButton,
                {
                  backgroundColor: colors.surfaceCard,
                  borderColor: colors.borderDefault,
                  borderRadius: radii.full,
                },
              ]}
              onPress={() => setShowSankalpModal(true)}
              accessibilityRole="button"
              accessibilityLabel="Ritual Details"
            >
              <Ionicons name="book-outline" size={20} color={colors.brandPrimary} />
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Minimal Floating Top Overlay for Full-Screen / Landscape Mode */}
      {(isFullScreen || isLandscape) && (
        <Animated.View
          pointerEvents={isFullScreen ? (areControlsVisible ? "box-none" : "none") : "box-none"}
          style={[
            styles.floatingTopBar,
            isFullScreen && { opacity: controlsOpacity },
            {
              paddingTop: insets.top > 0 ? insets.top : 8,
              paddingLeft: insets.left > 0 ? insets.left + 8 : 12,
              paddingRight: insets.right > 0 ? insets.right + 8 : 12,
            },
          ]}
          onTouchStart={resetTimer}
        >
          {/* Exactly one clearly identifiable Exit Full Screen button (or Back in landscape standard) */}
          <TouchableOpacity
            style={[
              styles.exitFullScreenHeaderBtn,
              {
                backgroundColor: colors.overlayScrim,
                borderColor: colors.borderAccent,
                borderRadius: radii.sm,
              },
            ]}
            onPress={() => {
              if (isFullScreen) {
                setIsFullScreen(false);
              } else {
                setShowLeaveDialog(true);
              }
            }}
            accessibilityRole="button"
            accessibilityLabel={isFullScreen ? "Exit Full Screen" : "Leave room"}
          >
            <Ionicons
              name={isFullScreen ? "contract-outline" : "chevron-back"}
              size={18}
              color="#FFFFFF"
            />
            {isFullScreen && (
              <Text variant="captionMedium" color="#FFFFFF" style={styles.exitBtnText}>
                {pick("सामान्य", "Exit Full")}
              </Text>
            )}
          </TouchableOpacity>

          {/* Center Compact Pill & Puja Name */}
          <View style={styles.floatingCenterPill}>
            <LiveStatusPill
              status="live"
              showRadarPulse={false}
              customLabel="LIVE RITUAL"
              customLabelHi="लाइव"
            />
            <Text
              variant="captionMedium"
              color="#FFFFFF"
              numberOfLines={1}
              style={{ marginLeft: 8, maxWidth: isLandscape ? 280 : 160, fontWeight: "600" }}
            >
              {pujaName}
            </Text>
          </View>

          {/* Right Action Row: Camera Switch + Ritual Info */}
          <View style={styles.headerRightActions}>
            <TouchableOpacity
              style={[
                styles.floatingHeaderBtn,
                {
                  backgroundColor: colors.overlayScrim,
                  borderColor: colors.borderAccent,
                  borderRadius: radii.full,
                  marginRight: 6,
                },
              ]}
              onPress={handleSwitchCamera}
              accessibilityRole="button"
              accessibilityLabel="Switch Camera"
            >
              <Ionicons name="camera-reverse-outline" size={18} color="#FFFFFF" />
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.floatingHeaderBtn,
                {
                  backgroundColor: colors.overlayScrim,
                  borderColor: colors.borderAccent,
                  borderRadius: radii.full,
                },
              ]}
              onPress={() => {
                setShowSankalpModal(true);
                resetTimer();
              }}
              accessibilityRole="button"
              accessibilityLabel="Ritual Details"
            >
              <Ionicons name="book-outline" size={18} color={colors.brandPrimary} />
            </TouchableOpacity>
          </View>
        </Animated.View>
      )}

      {/* 2. Notifications & Alerts Bar (Dedicated slot below header, never overlaps, remains visible in full-screen) */}
      {cutoffWarning && !isSessionExpired && (
        <View
          style={[
            styles.warningBanner,
            isFullScreen && styles.warningBannerFullScreen,
            {
              backgroundColor: cutoffWarning === "1min" ? "#DC2626" : "#D97706",
              borderRadius: radii.sm,
            },
          ]}
        >
          <Ionicons
            name={cutoffWarning === "1min" ? "alert-circle" : "time-outline"}
            size={16}
            color="#FFFFFF"
          />
          <Text variant="captionMedium" style={styles.warningBannerText}>
            {cutoffWarning === "1min"
              ? pick("अंतिम चेतावनी: सत्र 1 मिनट से कम समय में समाप्त होगा।", "Final Warning: Session closing in < 1 minute.")
              : pick("चेतावनी: अनुष्ठान में 5 मिनट शेष हैं।", "Warning: 5 minutes remaining in session window.")}
          </Text>
        </View>
      )}

      {isReconnecting && !isSessionExpired && (
        <View
          style={[
            styles.reconnectingBanner,
            isFullScreen && styles.reconnectingBannerFullScreen,
            {
              backgroundColor: colors.overlayScrim,
              borderColor: colors.warningFg,
              borderRadius: radii.sm,
            },
          ]}
        >
          <ActivityIndicator size="small" color={colors.warningFg} />
          <Text variant="captionMedium" color={colors.warningFg} style={{ marginLeft: 8 }}>
            {pick("लाइव गर्भगृह से पुनः जुड़ रहे हैं...", "Reconnecting to Live Sanctum...")}
          </Text>
        </View>
      )}

      {/* 3. Main Video Stage Viewport (Occupies available space between header and bottom controls) */}
      <View
        style={[
          isFullScreen || isLandscape ? styles.videoStageFullScreen : styles.videoStage,
          {
            backgroundColor: colors.surfaceCard,
            borderColor: colors.borderDefault,
          },
        ]}
      >
        {/* Session Expired / Concluded View */}
        {isSessionExpired && (
          <View style={styles.centerOverlay}>
            <SolarBrandGlyph size={72} showOm={true} tint={colors.brandPrimary} />
            <Text
              variant="h3"
              color={colors.textPrimary}
              style={[styles.errorTitle, { marginTop: spacing.md }]}
            >
              {pick("सत्र संपन्न", "Session Concluded")}
            </Text>
            <Text
              variant="caption"
              color={colors.textMuted}
              style={styles.errorText}
            >
              {pick(
                "अनुष्ठान और अतिरिक्त समय समाप्त हो चुका है। गर्भगृह सत्र बंद कर दिया गया है।",
                "The scheduled ritual and grace period have ended. Connection to the Live Sanctum has concluded."
              )}
            </Text>
            <TouchableOpacity
              style={[
                styles.retryBtn,
                {
                  backgroundColor: colors.brandPrimary,
                  borderRadius: radii.sm,
                  marginTop: spacing.md,
                },
              ]}
              onPress={() => navigation.goBack()}
            >
              <Text variant="captionMedium" color={colors.surfaceCard}>
                {pick("विवरण पर वापस जाएं", "Return to Booking Details")}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Loading / Connecting View */}
        {isConnecting && !isSessionExpired && (
          <View style={styles.centerOverlay}>
            <SolarBrandGlyph size={72} showOm={true} tint={colors.brandPrimary} />
            <ActivityIndicator
              size="large"
              color={colors.brandPrimary}
              style={{ marginTop: spacing.md }}
            />
            <Text
              variant="body"
              color={colors.textPrimary}
              style={styles.loadingText}
            >
              {pick("पवित्र गर्भगृह में प्रवेश कर रहे हैं...", "Entering Live Sanctum...")}
            </Text>
            <Text variant="caption" color={colors.textMuted}>
              {pick("गर्भगृह से जुड़ रहे हैं...", "Connecting to Sanctum")}
            </Text>
          </View>
        )}

        {/* Error View */}
        {isError && !isSessionExpired && (
          <View style={styles.centerOverlay}>
            <Text style={styles.errorIcon}>⚠️</Text>
            <Text
              variant="h3"
              color={colors.textPrimary}
              style={styles.errorTitle}
            >
              {pick("संपर्क बाधित हुआ", "Connection Interrupted")}
            </Text>
            <Text
              variant="caption"
              color={colors.textMuted}
              style={styles.errorText}
            >
              {roomState.error ||
                pick(
                  "लाइव गर्भगृह से संपर्क बनाए रखने में असमर्थ।",
                  "Unable to maintain connection with Live Sanctum."
                )}
            </Text>
            <TouchableOpacity
              style={[
                styles.retryBtn,
                {
                  backgroundColor: colors.brandPrimary,
                  borderRadius: radii.sm,
                },
              ]}
              onPress={() => {
                if (isSessionExpired) return;
                connect(serverUrl, token, { autoPublish: true });
              }}
            >
              <Text variant="captionMedium" color={colors.surfaceCard}>
                {pick("पुनः प्रयास करें", "Retry Connection")}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Connected Primary View (Priest Feed or Centered Waiting Sanctum) */}
        {isConnected && !isSessionExpired && (
          <>
            {primaryRemote && room ? (
              <LiveKitVideoView
                key={primaryRemote.sid}
                room={room}
                participantIdentity={primaryRemote.identity}
                displayName={panditName}
                isLocal={false}
                objectFit={isLandscape ? "contain" : "cover"}
                style={styles.fullVideo}
              />
            ) : (
              <View style={styles.waitingContainer}>
                <SolarBrandGlyph size={isLandscape ? 52 : 64} showOm={true} tint={colors.brandPrimary} />
                <Text
                  variant="h3"
                  color={colors.textPrimary}
                  style={[styles.waitingTitle, { fontSize: isLandscape ? 15 : 18 }]}
                >
                  {pick("पंडित जी के जुड़ने की प्रतीक्षा", "Waiting for Pandit Ji to join")}
                </Text>
                <Text
                  variant="caption"
                  color={colors.textMuted}
                  style={styles.waitingSub}
                  numberOfLines={2}
                >
                  {pick(
                    `${panditName} गर्भगृह में प्रवेश करते ही यहाँ दिखाई देंगे।`,
                    `${panditName} will appear here as soon as they enter the Sanctum.`
                  )}
                </Text>
                <View
                  style={[
                    styles.liveIndicator,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.statusActive,
                      borderRadius: radii.sm,
                    },
                  ]}
                  accessibilityLabel="🟢 Sanctum Ready"
                >
                  <Text style={styles.liveDot}>🟢</Text>
                  <Text variant="captionMedium" color={colors.statusActive}>
                    {pick("गर्भगृह तैयार", "Sanctum Ready")}
                  </Text>
                </View>
              </View>
            )}

            {/* Full-Screen tap surface to show/hide controls (Google Meet style) */}
            {isFullScreen && (
              <Pressable
                style={StyleSheet.absoluteFill}
                onPress={toggleControls}
                accessible={true}
                accessibilityRole="button"
                accessibilityLabel={
                  areControlsVisible
                    ? pick("नियंत्रण छिपाएं", "Hide controls")
                    : pick("नियंत्रण दिखाएं", "Show controls")
                }
              />
            )}

            {/* Self-preview (PiP) constrained strictly within videoStage bounds with PanResponder */}
            <Animated.View
              {...panResponder.panHandlers}
              style={[
                styles.selfPipContainer,
                isTablet && styles.selfPipContainerTablet,
                getPipPositionStyle(),
                {
                  transform: [{ translateX: pan.x }, { translateY: pan.y }],
                  backgroundColor: colors.surfaceCard,
                  borderColor: colors.borderAccent,
                  borderRadius: radii.md,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={pick(
                "यजमान कैमरा दृश्य (स्थान बदलने हेतु टैप या ड्रैग करें)",
                "Devotee camera preview (tap or drag to change position)"
              )}
            >
              <Pressable style={styles.pipTouchArea} onPress={cyclePipCorner}>
                {roomState.isCameraEnabled && localParticipant && room ? (
                  <LiveKitVideoView
                    key={localParticipant.sid}
                    room={room}
                    participantIdentity={localParticipant.identity}
                    displayName="You (Devotee)"
                    isLocal={true}
                    style={styles.selfPipVideo}
                  />
                ) : (
                  <View style={styles.pipCameraOffView}>
                    <Ionicons name="videocam-off" size={22} color={colors.textMuted} />
                    <Text variant="caption" color={colors.textMuted} style={{ marginTop: 2, fontSize: 10 }}>
                      {pick("कैमरा बंद", "Camera off")}
                    </Text>
                  </View>
                )}

                {/* Devotee Badge on PiP */}
                <View
                  style={[
                    styles.pipBadgeRow,
                    {
                      backgroundColor: colors.overlayScrim,
                      borderRadius: radii.sm,
                    },
                  ]}
                >
                  <Text variant="caption" color={colors.textPrimary} style={{ fontSize: 10, fontWeight: "600" }}>
                    {pick("यजमान", "Devotee")}
                  </Text>
                  {!roomState.isMicrophoneEnabled && (
                    <Ionicons
                      name="mic-off"
                      size={11}
                      color={colors.statusAlert}
                      style={{ marginLeft: 3 }}
                    />
                  )}
                </View>
              </Pressable>
            </Animated.View>
          </>
        )}
      </View>

      {/* 5. LiveKit Media Control Dock (Guaranteed 48dp touch targets, Safe-Area aware, compact layout) */}
      <Animated.View
        pointerEvents={isFullScreen ? (areControlsVisible ? "auto" : "none") : "auto"}
        style={[
          isFullScreen ? styles.bottomDockFullScreen : styles.bottomDock,
          isFullScreen && { opacity: controlsOpacity },
          {
            paddingBottom: insets.bottom > 0 ? insets.bottom : spacing.xs,
            paddingLeft: insets.left > 0 ? insets.left : 12,
            paddingRight: insets.right > 0 ? insets.right : 12,
          },
        ]}
        onTouchStart={resetTimer}
      >
        <ControlBar
          isCameraEnabled={roomState.isCameraEnabled}
          isMicrophoneEnabled={roomState.isMicrophoneEnabled}
          isFrontCamera={isFrontCamera}
          isFullScreen={isFullScreen}
          isLandscape={isLandscape}
          selectedAudioOutput={selectedAudioOutput}
          onSelectAudioOutput={async () => {
            resetTimer();
            await refreshAudioOutputs();
            setShowAudioModal(true);
          }}
          onToggleCamera={handleToggleCamera}
          onToggleMicrophone={handleToggleMicrophone}
          onSwitchCamera={handleSwitchCamera}
          onToggleFullScreen={handleToggleFullScreen}
          onLeave={() => {
            setShowLeaveDialog(true);
          }}
          disabled={isConnecting}
        />
      </Animated.View>

      {/* Sacred Ritual Details Modal (Collapsible on-demand, zero financial triggers) */}
      <Modal
        visible={showSankalpModal}
        transparent={true}
        animationType="slide"
        onRequestClose={() => setShowSankalpModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: colors.surfaceCard,
                borderColor: colors.borderAccent,
                borderRadius: radii.lg,
                maxHeight: height * 0.75,
              },
            ]}
          >
            <View style={styles.modalHeaderRow}>
              <View style={styles.modalHeaderTitleRow}>
                <Ionicons name="book-outline" size={20} color={colors.brandPrimary} />
                <Text
                  variant="bodyMedium"
                  color={colors.brandPrimary}
                  style={{ marginLeft: 8, fontWeight: "700" }}
                >
                  {isHi ? "पवित्र संकल्प एवं अनुष्ठान विवरण" : "Sacred Ritual & Sankalp Details"}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setShowSankalpModal(false)}
                style={styles.modalCloseButton}
                accessibilityRole="button"
                accessibilityLabel="Close ritual details"
              >
                <Ionicons name="close" size={22} color={colors.textPrimary} />
              </TouchableOpacity>
            </View>

            <ScrollView
              style={styles.modalScroll}
              showsVerticalScrollIndicator={true}
            >
              <Text variant="captionMedium" color={colors.brandPrimary} style={{ marginBottom: 4 }}>
                {pujaName}
              </Text>
              <Text variant="caption" color={colors.textMuted} style={{ marginBottom: 12 }}>
                {pick(`आचार्य: ${panditName}`, `Officiating Priest: ${panditName}`)}
              </Text>

              <Text
                variant="caption"
                color={colors.textPrimary}
                style={styles.shastricText}
              >
                {pick(
                  "ॐ विष्णुर्विष्णुर्विष्णुः श्रीमद्भगवतो महापुरुषस्य विष्णोराज्ञया प्रवर्तमानस्य अद्य श्रीब्रह्मणो द्वितीयपरार्धे श्रीश्वेतवाराहकल्पे वैवस्वतमन्वन्तरे अष्टाविंशतितमे युगे कलियुगे कलिप्रथमचरणे जम्बूद्वीपे भारतवर्षे आर्यावर्तैकदेशे श्रीकाशीक्षेत्रे... मम आत्मनः श्रुतिस्मृतिपुराणोक्त फलप्राप्त्यर्थं श्रीपरमेश्वरप्रीत्यर्थं सर्वकामसिद्ध्यर्थं श्रीपूजनं अहं करिष्ये।",
                  "Om Vishnur Vishnur Vishnuh Shrimad Bhagavato Mahapurushasya Vishnor-ajnaya pravartamanasya adya Shri Brahmano dvitiya-parardhe Shri Shveta-varaha-kalpe Vaivasvata-manvantare ashtavimshatitame yuge kaliyuge kali-prathama-charane Jambu-dvipe Bharata-varshe Aryavartaika-deshe Shri Kashi-kshetre... mama atmanah shruti-smriti-puranokta phala-praptyartham Shri Parameshvara-prityartham sarva-kama-siddhyartham Shri pujanam aham karishye."
                )}
              </Text>

              <Text variant="caption" color={colors.textMuted} style={styles.shastricMeaning}>
                {pick(
                  "(भावार्थ: समस्त पापों के क्षय एवं मनोकामना सिद्धि हेतु भगवान की प्रीति के निमित्त पावन अनुष्ठान संकल्प)",
                  "(Meaning: Sacred ritual resolution for dissolution of sins, divine grace, and spiritual elevation)"
                )}
              </Text>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Leave Room Confirmation ActionDialog */}
      <ActionDialog
        visible={showLeaveDialog}
        title={isHi ? "पवित्र अनुष्ठान से प्रस्थान?" : "Leave the sacred ritual?"}
        titleHi={isHi ? "अनुष्ठान कक्ष से बाहर जाएं?" : undefined}
        description={
          isHi
            ? "क्या आप वास्तव में लाइव संकल्प अनुष्ठान कक्ष से बाहर जाना चाहते हैं? आप बुकिंग विवरण से पुनः जुड़ सकते हैं।"
            : "Do you really want to leave the live sanctum room? You can rejoin from the booking details."
        }
        primaryLabel={isHi ? "हाँ, बाहर जाएं" : "Yes, leave"}
        primaryVariant="destructive"
        onPrimaryPress={handleConfirmLeave}
        secondaryLabel={isHi ? "कक्ष में रहें" : "Stay in the room"}
        onSecondaryPress={() => setShowLeaveDialog(false)}
        onClose={() => setShowLeaveDialog(false)}
      />

      {/* Audio Output Device Selector Modal */}
      <AudioOutputSelectorModal
        visible={showAudioModal}
        onClose={() => setShowAudioModal(false)}
        availableOutputs={audioOutputs}
        selectedOutput={selectedAudioOutput}
        onSelectOutput={async (deviceId) => {
          await selectAudioOutput(deviceId);
          setShowAudioModal(false);
        }}
        onShowIOSPicker={async () => {
          await showAudioRoutePicker();
          setShowAudioModal(false);
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  headerContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.06)",
    zIndex: 10,
  },
  headerIconButton: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  headerRightActions: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  pillWrapper: {
    marginBottom: 2,
  },
  headerTitle: {
    color: "#FFFFFF",
    fontWeight: "700",
    fontSize: 13,
    letterSpacing: 0.3,
  },
  headerSubtitle: {
    fontSize: 11,
    marginTop: 1,
    fontWeight: "600",
  },
  floatingTopBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 4,
  },
  exitFullScreenHeaderBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 12,
    borderWidth: 1,
  },
  exitBtnText: {
    marginLeft: 6,
    fontSize: 12,
    fontWeight: "700",
  },
  floatingHeaderBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  floatingCenterPill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(0, 0, 0, 0.55)",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.1)",
  },
  warningBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 7,
    paddingHorizontal: 12,
    marginHorizontal: 16,
    marginTop: 6,
    marginBottom: 4,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  warningBannerFullScreen: {
    position: "absolute",
    top: 54,
    left: 16,
    right: 16,
    zIndex: 35,
    marginHorizontal: 0,
  },
  warningBannerText: {
    color: "#FFFFFF",
    marginLeft: 6,
    fontWeight: "600",
    fontSize: 12,
    textAlign: "center",
  },
  reconnectingBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 7,
    marginHorizontal: 16,
    marginTop: 6,
    marginBottom: 4,
    borderWidth: 1,
  },
  reconnectingBannerFullScreen: {
    position: "absolute",
    top: 54,
    left: 16,
    right: 16,
    zIndex: 35,
    marginHorizontal: 0,
  },
  videoStage: {
    flex: 1,
    minHeight: 240,
    marginHorizontal: 12,
    marginTop: 6,
    marginBottom: 6,
    overflow: "hidden",
    position: "relative",
    borderWidth: 1,
  },
  videoStageFullScreen: {
    flex: 1,
    marginHorizontal: 0,
    marginTop: 0,
    marginBottom: 0,
    borderWidth: 0,
    borderRadius: 0,
    position: "relative",
    overflow: "hidden",
  },
  fullVideo: {
    width: "100%",
    height: "100%",
  },
  centerOverlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  loadingText: {
    marginTop: 12,
    marginBottom: 4,
    textAlign: "center",
  },
  errorIcon: {
    fontSize: 40,
    marginBottom: 8,
  },
  errorTitle: {
    marginBottom: 4,
    textAlign: "center",
  },
  errorText: {
    textAlign: "center",
    marginBottom: 16,
    paddingHorizontal: 20,
  },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
  },
  waitingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  waitingTitle: {
    marginTop: 8,
    marginBottom: 4,
    textAlign: "center",
    fontWeight: "700",
  },
  waitingSub: {
    textAlign: "center",
    marginBottom: 10,
    maxWidth: 280,
    lineHeight: 16,
  },
  liveIndicator: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderWidth: 1,
    gap: 6,
  },
  liveDot: {
    fontSize: 10,
  },
  selfPipContainer: {
    position: "absolute",
    width: 96,
    height: 128,
    borderWidth: 1.5,
    overflow: "hidden",
    elevation: 8,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    zIndex: 25,
  },
  selfPipContainerTablet: {
    width: 128,
    height: 170,
  },
  pipTouchArea: {
    width: "100%",
    height: "100%",
  },
  selfPipVideo: {
    width: "100%",
    height: "100%",
  },
  pipCameraOffView: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pipBadgeRow: {
    position: "absolute",
    bottom: 4,
    left: 4,
    right: 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  bottomDock: {
    paddingHorizontal: 12,
    paddingTop: 2,
  },
  bottomDockFullScreen: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 25,
    paddingHorizontal: 12,
    paddingTop: 2,
    backgroundColor: "rgba(7, 9, 14, 0.75)",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.7)",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  modalCard: {
    width: "100%",
    maxWidth: 520,
    padding: 18,
    borderWidth: 1,
  },
  modalHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.08)",
    paddingBottom: 10,
    marginBottom: 12,
  },
  modalHeaderTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
  modalCloseButton: {
    padding: 4,
    minWidth: 36,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  modalScroll: {
    marginTop: 4,
  },
  shastricText: {
    fontStyle: "italic",
    lineHeight: 20,
    fontSize: 13,
    marginBottom: 8,
  },
  shastricMeaning: {
    fontStyle: "italic",
    fontSize: 11,
    lineHeight: 16,
  },
});
