// src/features/astrology/components/DailyHoroscopeHomeCard.tsx
import React, { useMemo } from "react";
import {
  Image,
  Platform,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewStyle,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Ionicons, MaterialCommunityIcons } from "../../../shared/components/icons/index.ts";
import { useDailyRashiInsight } from "../hooks/useDailyRashiInsight.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { getRashiById } from "../types/rashi.types.ts";

const HOROSCOPE_BG = require("../../../shared/assets/images/horoscope.png");

const SERIF_FONT = Platform.select({
  ios: "Georgia",
  android: "serif",
  default: "serif",
});

// Original template artwork dimensions: 1740 x 904 (aspect ratio ~1.9248)
const CARD_ASPECT_RATIO = 1740 / 904;

export interface DailyHoroscopeHomeCardProps {
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

export const DailyHoroscopeHomeCard: React.FC<DailyHoroscopeHomeCardProps> = ({
  onPress,
  style,
}) => {
  const navigation = useNavigation<any>();
  const { language } = useLanguage();
  const isHi = language === "hi";

  const {
    selectedRashi,
    insight,
    isEntitled,
    isUnverifiedOffline,
    loading,
    error,
  } = useDailyRashiInsight();

  const handlePress = () => {
    if (onPress) {
      onPress();
    } else {
      navigation.navigate("DailyHoroscope" as any);
    }
  };

  const rashi = selectedRashi || getRashiById(1);

  // Preview text for horoscope:
  // - Subscribed users: real published insight.general_outlook
  // - Unsubscribed users: subscription-unlock state without exposing premium content
  // - Not published: informative preparation message from scholars
  const previewText = useMemo(() => {
    if (loading) {
      return isHi
        ? "आज का दैनिक गोचर एवं वैदिक अंतर्दृष्टि लोड हो रही है..."
        : "Loading today's Vedic insights and cosmic transits...";
    }

    if (!isEntitled) {
      if (isUnverifiedOffline) {
        return isHi
          ? "ऑफ़लाइन मोड: आज का राशिफल देखने के लिए इंटरनेट से कनेक्ट करें।"
          : "Offline mode: Connect to the internet to load today's Vedic horoscope.";
      }
      return isHi
        ? "दैनिक वैदिक राशिफल, गोचर फल एवं शुभ मुहूर्त जानने के लिए अपनी सदस्यता अनलॉक करें।"
        : "Subscribe to Kashi Veda Astrology to unlock personalized daily Jyotish guidance.";
    }

    if (insight?.general_outlook && insight.general_outlook.trim().length > 0) {
      return insight.general_outlook.trim();
    }

    if (error && !insight) {
      return isHi
        ? "आज का दैनिक गोचर एवं मार्गदर्शन पढ़ने के लिए टैप करें।"
        : "Tap to explore today's cosmic transits and Vedic Jyotish guidance.";
    }

    const rashiName = isHi
      ? rashi.sanskritName || rashi.vedicName || "मेष"
      : rashi.vedicName || "Mesha";
    return isHi
      ? `${rashiName} राशि के लिए आज का वैदिक मार्गदर्शन विद्वानों द्वारा तैयार किया जा रहा है।`
      : `Today's Vedic guidance for ${rashiName} is being prepared by Varanasi scholars. Check back shortly.`;
  }, [loading, isEntitled, isUnverifiedOffline, insight?.general_outlook, error, isHi, rashi]);

  return (
    <TouchableOpacity
      activeOpacity={0.93}
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={
        isHi
          ? "दैनिक राशिफल, आज का अंतर्दृष्टि पढ़ें"
          : "Daily Horoscope, Read Today's Insight"
      }
      style={[styles.container, style]}
    >
      <View style={styles.cardFrame}>
        {/* Background artwork: Ram and Varanasi temples on the left with cloud fade */}
        <Image
          source={HOROSCOPE_BG}
          style={styles.backgroundImage}
          resizeMode="cover"
        />

        {/* Dynamic Content Container: occupies the right side (~64% width), clear of the Ram artwork */}
        <View style={styles.contentContainer}>
          {/* 1. Header: Golden Sparkle + "Daily Horoscope" */}
          <View style={styles.titleRow}>
            <Text style={styles.sparkleIcon}>✦</Text>
            <Text style={[styles.titleText, { fontFamily: SERIF_FONT }]}>
              {isHi ? "दैनिक राशिफल" : "Daily Horoscope"}
            </Text>
          </View>

          {/* 2. Prediction / Subscription Preview Text */}
          <Text
            style={[
              styles.previewText,
              !isEntitled && styles.lockedPreviewText,
            ]}
            numberOfLines={3}
            ellipsizeMode="tail"
          >
            {previewText}
          </Text>

          {/* 3. Category Indicators: Career | Finance | Health */}
          <View style={styles.categoriesRow}>
            <View style={styles.catItem}>
              <MaterialCommunityIcons
                name="briefcase-outline"
                size={14}
                color="#68341A"
              />
              <Text style={styles.catLabel}>{isHi ? "करियर" : "Career"}</Text>
            </View>

            <View style={styles.catDivider} />

            <View style={styles.catItem}>
              <MaterialCommunityIcons
                name="cash-multiple"
                size={14}
                color="#68341A"
              />
              <Text style={styles.catLabel}>{isHi ? "वित्त" : "Finance"}</Text>
            </View>

            <View style={styles.catDivider} />

            <View style={styles.catItem}>
              <MaterialCommunityIcons
                name="heart-pulse"
                size={14}
                color="#68341A"
              />
              <Text style={styles.catLabel}>{isHi ? "स्वास्थ्य" : "Health"}</Text>
            </View>
          </View>

          {/* 4. CTA Button: "Read Today's Insight ->" */}
          <TouchableOpacity
            activeOpacity={0.82}
            onPress={handlePress}
            style={styles.ctaButton}
            accessibilityRole="button"
            accessibilityLabel={isHi ? "आज का राशिफल पढ़ें" : "Read Today's Insight"}
          >
            <Text style={styles.ctaText}>
              {isHi ? "आज का राशिफल पढ़ें" : "Read Today's Insight"}
            </Text>
            <Ionicons
              name="arrow-forward"
              size={13}
              color="#FFFFFF"
              style={styles.ctaArrow}
            />
          </TouchableOpacity>
        </View>
      </View>
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  container: {
    width: "100%",
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#FDF5EE",
    shadowColor: "#281E14",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 2,
    marginVertical: 4,
  },
  cardFrame: {
    width: "100%",
    aspectRatio: CARD_ASPECT_RATIO,
    position: "relative",
    borderRadius: 16,
    overflow: "hidden",
  },
  backgroundImage: {
    ...StyleSheet.absoluteFill,
    width: "100%",
    height: "100%",
  },
  // Content container: occupies the right side (~64% of width),
  // leaving the left ~34% clear for the Ram and temples artwork
  contentContainer: {
    position: "absolute",
    top: "8%",
    bottom: "8%",
    left: "35%",
    right: "4.5%",
    justifyContent: "space-between",
  },
  // 1. Header title row
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  sparkleIcon: {
    fontSize: 18,
    color: "#E28B12",
    marginRight: 6,
    fontWeight: "bold",
    lineHeight: 20,
  },
  titleText: {
    fontSize: 18.5,
    fontWeight: "700",
    color: "#6B1322",
    letterSpacing: 0.2,
  },
  // 2. Prediction preview text
  previewText: {
    fontSize: 12.5,
    lineHeight: 18,
    fontStyle: "italic",
    color: "#2A1813",
    marginVertical: 2,
  },
  lockedPreviewText: {
    color: "#5C3120",
    fontWeight: "500",
  },
  // 3. Categories row: Career | Finance | Health
  categoriesRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 2,
  },
  catItem: {
    flexDirection: "row",
    alignItems: "center",
  },
  catLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: "#4E2C1B",
    marginLeft: 4,
  },
  catDivider: {
    width: 1,
    height: 12,
    backgroundColor: "#DDC8BE",
    marginHorizontal: 8,
  },
  // 4. CTA Button
  ctaButton: {
    backgroundColor: "#6B1322",
    borderRadius: 18,
    height: 33,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.12,
    shadowRadius: 2,
    elevation: 1,
  },
  ctaText: {
    color: "#FFFFFF",
    fontSize: 12.5,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  ctaArrow: {
    marginLeft: 6,
  },
});
