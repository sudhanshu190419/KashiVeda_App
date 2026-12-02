// src/features/booking/components/FloatingRatingCard.tsx
import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Modal,
  StyleProp,
  StyleSheet,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
  ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { VCard, VText, VButton } from "../../../shared/components/index.ts";
import { RatingStars } from "../../../shared/components/spiritual/RatingStars.tsx";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";

export interface FloatingRatingCardProps {
  pujaName: string;
  panditName: string;
  onRatePress: () => void;
  onDismiss: () => void;
  visible?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const FloatingRatingCard: React.FC<FloatingRatingCardProps> = ({
  pujaName,
  panditName,
  onRatePress,
  onDismiss,
  visible = true,
  style,
  testID = "floating-rating-card",
}) => {
  const { colors, radii, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { language } = useLanguage();
  const isHi = language === "hi";

  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const cardOpacity = useRef(new Animated.Value(0)).current;
  const cardScale = useRef(new Animated.Value(0.94)).current;
  const isDismissingRef = useRef<boolean>(false);

  useEffect(() => {
    if (visible) {
      isDismissingRef.current = false;
      Animated.parallel([
        Animated.timing(overlayOpacity, {
          toValue: 1,
          duration: 260,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(cardOpacity, {
          toValue: 1,
          duration: 260,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(cardScale, {
          toValue: 1,
          duration: 280,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }),
      ]).start();
    }
  }, [visible, overlayOpacity, cardOpacity, cardScale]);

  const handleDismiss = () => {
    if (isDismissingRef.current) return;
    isDismissingRef.current = true;

    Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 0,
        duration: 200,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.timing(cardOpacity, {
        toValue: 0,
        duration: 200,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.timing(cardScale, {
        toValue: 0.94,
        duration: 200,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }),
    ]).start(() => {
      onDismiss();
    });
  };

  const backgroundColor = isDark ? "#221C16" : "#FFFDF8";
  const borderColor = isDark ? "#3E3024" : "#F0E4D2";
  const sacredAccent = colors.brandPrimary || "#C45A04";

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="none"
      statusBarTranslucent={true}
      onRequestClose={handleDismiss}
      testID={`${testID}-modal`}
    >
      <View style={styles.modalRoot}>
        {/* Full-screen darkened translucent overlay */}
        <TouchableWithoutFeedback onPress={handleDismiss} testID="floating-card-backdrop">
          <Animated.View
            style={[
              styles.modalOverlay,
              {
                opacity: overlayOpacity,
              },
            ]}
          />
        </TouchableWithoutFeedback>

        {/* Centered card container respecting safe-area insets */}
        <View
          style={[
            styles.centeredContainer,
            {
              paddingTop: Math.max(insets.top, 20),
              paddingBottom: Math.max(insets.bottom, 20),
            },
          ]}
          pointerEvents="box-none"
        >
          <Animated.View
            style={[
              styles.cardWrapper,
              {
                opacity: cardOpacity,
                transform: [{ scale: cardScale }],
              },
              style,
            ]}
            testID={testID}
            accessibilityRole="summary"
            accessibilityLabel={
              isHi
                ? `पूजा पूर्ण • पंडित ${panditName} की पूजा ${pujaName} को रेटिंग दें`
                : `Puja Completed • Rate experience for ${pujaName} with Pandit ${panditName}`
            }
          >
            <VCard
              elevation={3}
              variant="default"
              style={[
                styles.card,
                {
                  backgroundColor,
                  borderColor,
                  borderRadius: radii.lg || 16,
                },
              ]}
            >
              {/* Header Row: Sacred Badge & Dismiss Button */}
              <View style={styles.headerRow}>
                <View style={styles.badgeContainer}>
                  <Ionicons name="sparkles" size={13} color={sacredAccent} style={styles.badgeIcon} />
                  <VText
                    variant="labelMedium"
                    weight="700"
                    style={[styles.headerTitle, { color: sacredAccent }]}
                  >
                    {isHi ? "पूजा संपन्न • अनुभव साझा करें" : "Puja Completed • Rate Experience"}
                  </VText>
                </View>

                {/* Dismiss button with guaranteed min 44x44 touch target */}
                <TouchableOpacity
                  onPress={handleDismiss}
                  activeOpacity={0.7}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  style={styles.dismissButton}
                  accessibilityRole="button"
                  accessibilityLabel={isHi ? "रेटिंग कार्ड बंद करें" : "Dismiss rating card"}
                  testID="floating-card-dismiss-btn"
                >
                  <Ionicons
                    name="close"
                    size={18}
                    color={isDark ? colors.textMuted : "#78350F"}
                  />
                </TouchableOpacity>
              </View>

              {/* Content Section: Puja Name & Pandit Attribution */}
              <View style={styles.contentSection}>
                <VText
                  variant="headlineSmall"
                  weight="700"
                  color="textPrimary"
                  numberOfLines={2}
                  style={styles.pujaNameText}
                >
                  {pujaName}
                </VText>

                <VText
                  variant="bodyMedium"
                  color="textSecondary"
                  numberOfLines={1}
                  style={styles.panditAttributionText}
                >
                  {isHi ? `पंडित ${panditName} जी द्वारा संपन्न` : `Conducted by Pandit ${panditName}`}
                </VText>
              </View>

              {/* Action Row: Star Rating Preview & "Rate Pandit Ji" CTA */}
              <View style={styles.actionRow}>
                <View style={styles.starsWrap}>
                  <RatingStars rating={5} size={18} isInteractive={false} />
                </View>

                <VButton
                  title={isHi ? "पंडित जी को रेटिंग दें" : "Rate Pandit Ji"}
                  label={isHi ? "पंडित जी को रेटिंग दें" : "Rate Pandit Ji"}
                  variant="primary"
                  size="sm"
                  onPress={onRatePress}
                  style={styles.rateButton}
                  testID="floating-card-rate-btn"
                />
              </View>
            </VCard>
          </Animated.View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    position: "relative",
  },
  modalOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0, 0, 0, 0.5)", // Darkened backdrop matching SubmitReviewModal
  },
  centeredContainer: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 20,
  },
  cardWrapper: {
    width: "100%",
    maxWidth: 390,
  },
  card: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 16,
    borderWidth: 1,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 16,
    elevation: 8,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  badgeContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(196, 90, 4, 0.08)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
  },
  badgeIcon: {
    marginRight: 5,
  },
  headerTitle: {
    fontSize: 11,
    letterSpacing: 0.2,
    textTransform: "uppercase",
  },
  dismissButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    marginRight: -10,
    marginTop: -8,
  },
  contentSection: {
    marginBottom: 12,
  },
  pujaNameText: {
    fontSize: 16,
    lineHeight: 22,
    marginBottom: 3,
  },
  panditAttributionText: {
    fontSize: 13,
    lineHeight: 18,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 2,
  },
  starsWrap: {
    flexDirection: "row",
    alignItems: "center",
  },
  rateButton: {
    minHeight: 38,
    paddingHorizontal: 16,
    borderRadius: 20,
  },
});
