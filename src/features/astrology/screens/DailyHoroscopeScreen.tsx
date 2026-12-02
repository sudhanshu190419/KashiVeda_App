// src/features/astrology/screens/DailyHoroscopeScreen.tsx
import React, { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  LayoutAnimation,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  UIManager,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { RouteProp, useFocusEffect, useNavigation, useRoute } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Text } from "../../../shared/components/ui/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { formatIndianDisplayDate, getIndianCalendarDate } from "../../../shared/utils/date.ts";
import { useDailyRashiInsight } from "../hooks/useDailyRashiInsight.ts";
import { useAstrologyPlans } from "../hooks/useAstrologyPlans.ts";
import {
  CANONICAL_RASHIS,
  getRashiById,
  RashiDefinition,
} from "../types/rashi.types.ts";

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

type DailyHoroscopeNavProp = NativeStackNavigationProp<CustomerStackParamList, "DailyHoroscope">;
type DailyHoroscopeRouteProp = RouteProp<CustomerStackParamList, "DailyHoroscope">;

const MAROON = "#6B1319";
const MAROON_DARK = "#520D12";
const GOLD = "#B45309";
const GOLD_LIGHT = "#FEF3C7";
const CREAM_BG = "#FFFBF6";
const CARD_BG = "#FFF9F2";
const CARD_BORDER = "#EEDCC8";
const TEXT_DARK = "#2E241F";
const TEXT_MUTED = "#78716C";

const RASHI_DISPLAY_NAMES: Record<number, { hindi: string; english: string; western: string }> = {
  1: { hindi: "मेष", english: "Mesh", western: "Aries" },
  2: { hindi: "वृषभ", english: "Vrishabh", western: "Taurus" },
  3: { hindi: "मिथुन", english: "Mithun", western: "Gemini" },
  4: { hindi: "कर्क", english: "Kark", western: "Cancer" },
  5: { hindi: "सिंह", english: "Singh", western: "Leo" },
  6: { hindi: "कन्या", english: "Kanya", western: "Virgo" },
  7: { hindi: "तुला", english: "Tula", western: "Libra" },
  8: { hindi: "वृश्चिक", english: "Vrishchik", western: "Scorpio" },
  9: { hindi: "धनु", english: "Dhanu", western: "Sagittarius" },
  10: { hindi: "मकर", english: "Makar", western: "Capricorn" },
  11: { hindi: "कुम्भ", english: "Kumbh", western: "Aquarius" },
  12: { hindi: "मीन", english: "Meen", western: "Pisces" },
};

function getElementIcon(_element: string): string {
  return "✨";
}

function isSubscriptionNotice(err?: string | null): boolean {
  if (!err) return false;
  const lower = err.toLowerCase();
  return (
    lower.includes("subscription is required") ||
    lower.includes("active vedic astrology subscription")
  );
}

export const DailyHoroscopeScreen: React.FC = () => {
  const navigation = useNavigation<DailyHoroscopeNavProp>();
  const route = useRoute<DailyHoroscopeRouteProp>();
  const { language, toggleLanguage, pick } = useLanguage();
  const isHi = language === "hi";

  const initialRashiId = route.params?.initialRashiId;

  const {
    selectedRashiId,
    selectedRashi,
    insight,
    isEntitled,
    isUnverifiedOffline,
    loading,
    error,
    selectRashi,
    refresh,
  } = useDailyRashiInsight(initialRashiId);

  const { plans } = useAstrologyPlans();

  // Revalidate on screen focus
  const isFirstFocusRef = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (isFirstFocusRef.current) {
        isFirstFocusRef.current = false;
        return;
      }
      refresh({ force: false, revalidate: true });
    }, [refresh])
  );

  // Accordion state: Career, Finance, Love, Health
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    career: false,
    finance: false,
    love: false,
    health: false,
  });

  const toggleSection = (sectionKey: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpandedSections((prev) => ({
      ...prev,
      [sectionKey]: !prev[sectionKey],
    }));
  };

  const handleUnlockPress = () => {
    if (plans.length > 0) {
      const eligiblePlan = plans.find((p) => p.daily_in_app_enabled) || plans[0];
      navigation.navigate("AstrologyPlanDetail" as any, {
        planId: eligiblePlan.id,
        returnTo: "DailyHoroscope",
      });
    } else {
      navigation.navigate("Astrology");
    }
  };

  const rashi: RashiDefinition = selectedRashi || getRashiById(selectedRashiId || 1);
  const displayNames = RASHI_DISPLAY_NAMES[rashi.id] || {
    hindi: rashi.sanskritName,
    english: rashi.vedicName,
    western: rashi.westernName,
  };

  const currentDateIST = insight?.insight_date || getIndianCalendarDate();
  const formattedDisplayDate = formatIndianDisplayDate(currentDateIST);

  const rashiTitle = isHi ? displayNames.hindi : displayNames.english;

  const guidances = [
    {
      key: "career",
      title: pick("व्यवसाय एवं आजीविका", "Career & Business"),
      icon: "💼",
      content: insight?.career_business,
    },
    {
      key: "finance",
      title: pick("धन एवं समृद्धि", "Finance & Wealth"),
      icon: "🪙",
      content: insight?.finance_wealth,
    },
    {
      key: "love",
      title: pick("प्रेम एवं संबंध", "Love & Relationships"),
      icon: "🤍",
      content: insight?.love_relationships,
    },
    {
      key: "health",
      title: pick("स्वास्थ्य एवं कल्याण", "Health & Wellbeing"),
      icon: "🪷",
      content: insight?.health_wellbeing,
    },
  ];

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* 1. Header Bar */}
      <View style={styles.headerBar}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <Text style={styles.backArrow}>←</Text>
        </TouchableOpacity>

        <View style={styles.headerCenter}>
          <View style={styles.headerTitleRow}>
            <Text style={styles.headerSparkle}>✦</Text>
            <Text style={styles.headerTitleText}>
              {pick("दैनिक राशिफल", "Daily Horoscope")}
            </Text>
          </View>
          <View style={styles.headerSubtitleRow}>
            <Text style={styles.headerLotus}>🪷</Text>
            <Text style={styles.headerSubtitleText}>
              {pick("वैदिक ज्योतिष", "Vedic Astrology")}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          style={styles.langTogglePill}
          onPress={toggleLanguage}
          accessibilityRole="button"
          accessibilityLabel={isHi ? "Switch to English" : "Switch to Hindi"}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Text style={styles.langToggleText}>{isHi ? "English" : "हिंदी"}</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={loading && !insight}
            onRefresh={() => refresh({ force: true, revalidate: true })}
            tintColor={MAROON}
            colors={[MAROON, GOLD]}
          />
        }
      >
        {/* 2. Horizontal Rashi Selector */}
        <View style={styles.selectorWrapper}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.selectorScroll}
          >
            {CANONICAL_RASHIS.map((item) => {
              const isSelected = item.id === rashi.id;
              const names = RASHI_DISPLAY_NAMES[item.id] || {
                hindi: item.sanskritName,
                english: item.vedicName,
                western: item.westernName,
              };

              return (
                <TouchableOpacity
                  key={item.id}
                  style={[
                    styles.rashiPill,
                    isSelected ? styles.rashiPillSelected : styles.rashiPillUnselected,
                  ]}
                  onPress={() => selectRashi(item.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`${names.english} ${names.western}`}
                  accessibilityState={{ selected: isSelected }}
                >
                  <View
                    style={[
                      styles.pillSymbolBadge,
                      isSelected ? styles.pillSymbolSelected : styles.pillSymbolUnselected,
                    ]}
                  >
                    <Text
                      style={[
                        styles.pillSymbolText,
                        isSelected ? styles.textWhite : styles.textGold,
                      ]}
                    >
                      {item.symbol}
                    </Text>
                  </View>
                  <View style={styles.pillTextContainer}>
                    <Text
                      style={[
                        styles.pillVedicName,
                        isSelected ? styles.textWhite : styles.textMaroon,
                      ]}
                    >
                      {isHi ? names.hindi : names.english}
                    </Text>
                    <Text
                      style={[
                        styles.pillWesternName,
                        isSelected ? styles.pillWesternSelected : styles.pillWesternUnselected,
                      ]}
                    >
                      {names.western}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>

        {/* 3. Selected Rashi and Date Row */}
        <View style={styles.selectedRashiRow}>
          <View style={styles.selectedRashiLeft}>
            <View style={styles.selectedSymbolBadge}>
              <Text style={styles.selectedSymbolText}>{rashi.symbol}</Text>
            </View>
            <Text style={styles.selectedRashiTitle} numberOfLines={1}>
              {rashiTitle}
            </Text>
          </View>
          <View style={styles.selectedDateBadge}>
            <Text style={styles.dateIcon}>📅</Text>
            <Text style={styles.dateText}>{formattedDisplayDate}</Text>
          </View>
        </View>

        {/* Offline Banner notice if viewing unverified cached content */}
        {isUnverifiedOffline && (
          <View style={styles.offlineBanner}>
            <Text style={styles.offlineIcon}>📡</Text>
            <Text style={styles.offlineText}>
              {pick(
                "ऑफ़लाइन मोड — सदस्यता स्थिति असत्यापित है। कैश्ड अंतर्दृष्टि दिखाई जा रही है।",
                "Offline Mode — Subscription unverified. Showing cached guidance."
              )}
            </Text>
          </View>
        )}

        {/* Loading Spinner for Initial Insight */}
        {loading && !insight && (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={MAROON} />
            <Text style={styles.loadingText}>
              {pick(
                `${rashiTitle} के लिए ग्रह गोचर का विश्लेषण जारी है...`,
                `Reading cosmic planetary transits for ${rashiTitle}...`
              )}
            </Text>
          </View>
        )}

        {/* Retrieval Error State (Genuine network/database failure - NOT subscription notice) */}
        {error && !isSubscriptionNotice(error) && !loading && !insight && (
          <View style={styles.stateCard}>
            <Text style={styles.stateIcon}>⚠️</Text>
            <Text style={styles.stateTitle}>
              {pick("दैनिक मार्गदर्शन लोड करने में असमर्थ", "Unable to Load Daily Guidance")}
            </Text>
            <Text style={styles.stateDescription}>{error}</Text>
            <TouchableOpacity
              style={styles.retryButton}
              onPress={() => refresh({ force: true, revalidate: true })}
              accessibilityRole="button"
              accessibilityLabel="Retry Connection"
            >
              <Text style={styles.retryButtonText}>{pick("पुनः प्रयास करें 🔄", "Retry Connection 🔄")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Locked State Paywall Card (When customer is not subscribed) */}
        {!isEntitled && !loading && (
          <View style={styles.paywallCard}>
            <View style={styles.paywallHeader}>
              <Text style={styles.paywallLockIcon}>🔒</Text>
              <View style={styles.paywallBadge}>
                <Text style={styles.paywallBadgeText}>
                  {pick("सशुल्क वैदिक मार्गदर्शन", "Paid Vedic Guidance")}
                </Text>
              </View>
            </View>

            <Text style={styles.paywallTitle}>
              {pick(
                `${rashiTitle} के लिए संपूर्ण राशिफल अनलॉक करें`,
                `Unlock Complete Horoscope for ${rashiTitle}`
              )}
            </Text>
            <Text style={styles.paywallDesc}>
              {pick(
                "वाराणसी के विद्वानों द्वारा तैयार विस्तृत आजीविका, वित्त, प्रेम और स्वास्थ्य गोचर मार्गदर्शन प्राप्त करें।",
                "Receive certified daily Vedic transit guidance covering career, wealth, relationships, and wellbeing calculated daily."
              )}
            </Text>

            <View style={styles.paywallFeatureList}>
              <Text style={styles.paywallFeatureItem}>
                ✓ {pick("सभी 12 राशियों का दैनिक गोचर विश्लेषण", "Daily 12-Rashi Transit Analysis")}
              </Text>
              <Text style={styles.paywallFeatureItem}>
                ✓ {pick("आजीविका, धन, प्रेम और स्वास्थ्य मार्गदर्शन", "Career, Finance, Love & Health Guidance")}
              </Text>
              <Text style={styles.paywallFeatureItem}>
                ✓ {pick("दैनिक शुभ रंग एवं भाग्यशाली अंक", "Daily Auspicious Colors & Lucky Numbers")}
              </Text>
            </View>

            <TouchableOpacity
              style={styles.paywallCtaBtn}
              onPress={handleUnlockPress}
              accessibilityRole="button"
              accessibilityLabel="Unlock daily horoscope subscription"
            >
              <Text style={styles.paywallCtaText}>
                {pick("दैनिक राशिफल अनलॉक करें ✨", "Unlock Daily Horoscope ✨")}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* 4. General Outlook Card */}
        {insight?.general_outlook ? (
          <View style={styles.generalOutlookCard}>
            <View style={styles.outlookHeaderRow}>
              <View style={styles.outlookIconBadge}>
                <Text style={styles.sunIcon}>🔆</Text>
              </View>
              <Text style={styles.outlookTitle}>
                {pick("आज का सामान्य दृष्टिकोण", "Today's General Outlook")}
              </Text>
            </View>
            <Text style={styles.outlookBodyText}>
              {insight.general_outlook}
            </Text>
          </View>
        ) : !loading && isEntitled && !insight ? (
          // Content not published yet by scholars
          <View style={styles.stateCard}>
            <Text style={styles.stateIcon}>🪷</Text>
            <Text style={styles.stateTitle}>
              {pick(`आज ${rashiTitle} के लिए कोई अंतर्दृष्टि नहीं`, `No Insight for ${rashiTitle} Today`)}
            </Text>
            <Text style={styles.stateDescription}>
              {pick(
                `वाराणसी के वैदिक विद्वानों द्वारा ${rashiTitle} के लिए आज का मार्गदर्शन तैयार किया जा रहा है। कृपया कुछ समय बाद पुनः देखें।`,
                `Today's astrological guidance for ${rashiTitle} is currently being prepared by Vedic scholars in Varanasi. Please check back shortly.`
              )}
            </Text>
            <TouchableOpacity
              style={styles.checkAgainButton}
              onPress={() => refresh({ force: true, revalidate: true })}
              accessibilityRole="button"
              accessibilityLabel="Check Again"
            >
              <Text style={styles.checkAgainButtonText}>{pick("पुनः जांचें 🔄", "Check Again 🔄")}</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {/* 5. Your Daily Guidance Section Divider */}
        <View style={styles.sectionDividerRow}>
          <View style={styles.dividerLine} />
          <Text style={styles.sectionDividerText}>
            ✦  {pick("आपका दैनिक मार्गदर्शन", "Your Daily Guidance")}  ✦
          </Text>
          <View style={styles.dividerLine} />
        </View>

        {/* 5. Expandable Accordion Rows */}
        <View style={styles.accordionsWrapper}>
          {guidances.map((item) => {
            const isExpanded = !!expandedSections[item.key];
            const hasContent = Boolean(item.content);

            return (
              <View key={item.key} style={styles.accordionContainer}>
                <TouchableOpacity
                  style={styles.accordionHeader}
                  onPress={() => toggleSection(item.key)}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.title} section`}
                  accessibilityState={{ expanded: isExpanded }}
                >
                  <View style={styles.accordionHeaderLeft}>
                    <Text style={styles.accordionIcon}>{item.icon}</Text>
                    <Text style={styles.accordionTitle}>{item.title}</Text>
                  </View>
                  <View style={styles.accordionHeaderRight}>
                    {!isEntitled && <Text style={styles.lockIconBadge}>🔒</Text>}
                    <Text style={styles.chevronIcon}>
                      {isExpanded ? "⌃" : "⌄"}
                    </Text>
                  </View>
                </TouchableOpacity>

                {isExpanded && (
                  <View style={styles.accordionContent}>
                    {isEntitled ? (
                      hasContent ? (
                        <Text style={styles.accordionContentText}>{item.content}</Text>
                      ) : (
                        <Text style={styles.accordionMutedText}>
                          {pick(
                            "आज इस क्षेत्र में ग्रह स्थिति शांत एवं अनुकूल बनी हुई है।",
                            "Planetary transits for this aspect are peaceful and steady today."
                          )}
                        </Text>
                      )
                    ) : (
                      // Unentitled inside accordion
                      <View style={styles.inlineLockedContainer}>
                        <Text style={styles.inlineLockedText}>
                          {pick(
                            "यह विस्तृत वैदिक विश्लेषण केवल काशी वेदा सदस्यों के लिए उपलब्ध है।",
                            "This detailed Vedic transit guidance is available to KashiVeda members."
                          )}
                        </Text>
                        <TouchableOpacity
                          style={styles.inlineUnlockBtn}
                          onPress={handleUnlockPress}
                        >
                          <Text style={styles.inlineUnlockBtnText}>
                            {pick("अनलॉक करें ✨", "Unlock Guidance ✨")}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </View>

        {/* 6. Your Lucky Details Card */}
        <View style={styles.luckyCard}>
          <View style={styles.luckyHeaderRow}>
            <Text style={styles.luckySparkle}>✦</Text>
            <Text style={styles.luckyCardTitle}>
              {pick("आपके शुभ विवरण", "Your Lucky Details")}
            </Text>
          </View>

          <View style={styles.luckyColumnsRow}>
            {/* Column 1: Auspicious Colour */}
            <View style={styles.luckyColumn}>
              <View style={styles.luckyCircleBadge}>
                <View style={styles.colorDisc} />
              </View>
              <Text style={styles.luckyLabel}>
                {pick("शुभ रंग", "Auspicious Colour")}
              </Text>
              <Text style={styles.luckyValue} numberOfLines={1}>
                {insight?.auspicious_color || "—"}
              </Text>
            </View>

            <View style={styles.luckyColumnDivider} />

            {/* Column 2: Lucky Number */}
            <View style={styles.luckyColumn}>
              <View style={styles.luckyCircleBadge}>
                <Text style={styles.luckyNumberCircleText}>
                  {insight?.auspicious_number !== null && insight?.auspicious_number !== undefined
                    ? String(insight.auspicious_number)
                    : "7"}
                </Text>
              </View>
              <Text style={styles.luckyLabel}>
                {pick("शुभ अंक", "Lucky Number")}
              </Text>
              <Text style={styles.luckyValue}>
                {insight?.auspicious_number !== null && insight?.auspicious_number !== undefined
                  ? String(insight.auspicious_number)
                  : "—"}
              </Text>
            </View>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: CREAM_BG,
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F5EADF",
    backgroundColor: CREAM_BG,
  },
  backButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "#FFF9F2",
    borderWidth: 1,
    borderColor: CARD_BORDER,
    alignItems: "center",
    justifyContent: "center",
  },
  backArrow: {
    fontSize: 20,
    color: MAROON,
    fontWeight: "600",
  },
  headerCenter: {
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerSparkle: {
    fontSize: 16,
    color: GOLD,
    fontWeight: "700",
  },
  headerTitleText: {
    fontSize: 20,
    fontWeight: "700",
    color: MAROON,
    letterSpacing: 0.3,
  },
  headerSubtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 2,
  },
  headerLotus: {
    fontSize: 12,
  },
  headerSubtitleText: {
    fontSize: 12,
    color: GOLD,
    fontWeight: "600",
  },
  langTogglePill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: "#FFF9F2",
    borderWidth: 1,
    borderColor: CARD_BORDER,
    alignItems: "center",
    justifyContent: "center",
  },
  langToggleText: {
    fontSize: 13,
    color: MAROON,
    fontWeight: "700",
  },
  scrollContent: {
    paddingBottom: 40,
  },

  // 2. Horizontal Rashi Selector
  selectorWrapper: {
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F7ECE2",
  },
  selectorScroll: {
    paddingHorizontal: 16,
    gap: 10,
  },
  rashiPill: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 22,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1,
    minHeight: 46,
  },
  rashiPillSelected: {
    backgroundColor: MAROON,
    borderColor: MAROON,
    shadowColor: MAROON,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 3,
    elevation: 3,
  },
  rashiPillUnselected: {
    backgroundColor: CARD_BG,
    borderColor: CARD_BORDER,
  },
  pillSymbolBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 8,
  },
  pillSymbolSelected: {
    backgroundColor: "rgba(255, 255, 255, 0.22)",
  },
  pillSymbolUnselected: {
    backgroundColor: "transparent",
  },
  pillSymbolText: {
    fontSize: 16,
    fontWeight: "600",
  },
  pillTextContainer: {
    justifyContent: "center",
  },
  pillVedicName: {
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 16,
  },
  pillWesternName: {
    fontSize: 11,
    lineHeight: 14,
  },
  pillWesternSelected: {
    color: "rgba(255, 255, 255, 0.85)",
  },
  pillWesternUnselected: {
    color: TEXT_MUTED,
  },
  textWhite: {
    color: "#FFFFFF",
  },
  textGold: {
    color: GOLD,
  },
  textMaroon: {
    color: MAROON,
  },

  // 3. Selected Rashi and Date Row
  selectedRashiRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 12,
  },
  selectedRashiLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  selectedSymbolBadge: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: MAROON,
    alignItems: "center",
    justifyContent: "center",
  },
  selectedSymbolText: {
    fontSize: 20,
    color: "#FFFFFF",
  },
  selectedRashiTitle: {
    fontSize: 19,
    fontWeight: "800",
    color: MAROON,
    letterSpacing: 0.2,
    flexShrink: 1,
  },
  selectedDateBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingLeft: 8,
  },
  dateIcon: {
    fontSize: 14,
  },
  dateText: {
    fontSize: 12.5,
    color: TEXT_DARK,
    fontWeight: "500",
  },

  // 4. General Outlook Card
  generalOutlookCard: {
    marginHorizontal: 16,
    marginTop: 6,
    marginBottom: 16,
    padding: 16,
    borderRadius: 14,
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: CARD_BORDER,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 2,
    elevation: 1,
  },
  outlookHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 10,
  },
  outlookIconBadge: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: "#FFEED4",
    alignItems: "center",
    justifyContent: "center",
  },
  sunIcon: {
    fontSize: 18,
    color: "#C27318",
  },
  outlookTitle: {
    fontSize: 16.5,
    fontWeight: "700",
    color: MAROON,
  },
  outlookBodyText: {
    fontSize: 14,
    lineHeight: 22,
    color: "#3A302A",
    fontStyle: "italic",
  },

  // 5. Section Divider
  sectionDividerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    marginVertical: 12,
    gap: 10,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: "#EBD8C3",
  },
  sectionDividerText: {
    fontSize: 15,
    fontWeight: "700",
    color: MAROON,
    letterSpacing: 0.2,
  },

  // 5. Expandable Accordions
  accordionsWrapper: {
    paddingHorizontal: 16,
    gap: 10,
    marginBottom: 16,
  },
  accordionContainer: {
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#EFE3D5",
    overflow: "hidden",
  },
  accordionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 52,
  },
  accordionHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  accordionIcon: {
    fontSize: 19,
  },
  accordionTitle: {
    fontSize: 15.5,
    fontWeight: "700",
    color: MAROON,
  },
  accordionHeaderRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  lockIconBadge: {
    fontSize: 14,
  },
  chevronIcon: {
    fontSize: 16,
    color: MAROON,
    fontWeight: "700",
  },
  accordionContent: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: "#F7ECE2",
    backgroundColor: "#FFFAF5",
  },
  accordionContentText: {
    fontSize: 13.5,
    lineHeight: 21,
    color: "#4A3E39",
  },
  accordionMutedText: {
    fontSize: 13,
    lineHeight: 19,
    color: TEXT_MUTED,
    fontStyle: "italic",
  },
  inlineLockedContainer: {
    paddingVertical: 6,
  },
  inlineLockedText: {
    fontSize: 12.5,
    lineHeight: 18,
    color: TEXT_MUTED,
    marginBottom: 8,
  },
  inlineUnlockBtn: {
    alignSelf: "flex-start",
    backgroundColor: MAROON,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  inlineUnlockBtnText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },

  // Paywall Locked State
  paywallCard: {
    marginHorizontal: 16,
    marginBottom: 16,
    padding: 16,
    borderRadius: 14,
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: CARD_BORDER,
  },
  paywallHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  paywallLockIcon: {
    fontSize: 18,
  },
  paywallBadge: {
    backgroundColor: GOLD_LIGHT,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  paywallBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    color: GOLD,
  },
  paywallTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: MAROON,
    marginBottom: 4,
  },
  paywallDesc: {
    fontSize: 13,
    lineHeight: 19,
    color: TEXT_MUTED,
    marginBottom: 12,
  },
  paywallFeatureList: {
    gap: 4,
    marginBottom: 14,
  },
  paywallFeatureItem: {
    fontSize: 12.5,
    color: TEXT_DARK,
    fontWeight: "500",
  },
  paywallCtaBtn: {
    backgroundColor: MAROON,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: MAROON,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 3,
    elevation: 2,
  },
  paywallCtaText: {
    color: "#FFFFFF",
    fontSize: 14.5,
    fontWeight: "700",
  },

  // 6. Your Lucky Details Card
  luckyCard: {
    marginHorizontal: 16,
    padding: 16,
    borderRadius: 14,
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: CARD_BORDER,
  },
  luckyHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginBottom: 16,
  },
  luckySparkle: {
    fontSize: 14,
    color: GOLD,
    fontWeight: "700",
  },
  luckyCardTitle: {
    fontSize: 15.5,
    fontWeight: "700",
    color: MAROON,
  },
  luckyColumnsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  luckyColumn: {
    flex: 1,
    alignItems: "center",
  },
  luckyColumnDivider: {
    width: 1,
    height: 48,
    backgroundColor: "#EBD8C3",
  },
  luckyCircleBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#FFEED4",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  colorDisc: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#DC2626",
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.1)",
  },
  luckyNumberCircleText: {
    fontSize: 16,
    fontWeight: "800",
    color: MAROON,
  },
  luckyLabel: {
    fontSize: 11,
    color: TEXT_MUTED,
    marginBottom: 2,
    textAlign: "center",
  },
  luckyValue: {
    fontSize: 14.5,
    fontWeight: "700",
    color: MAROON,
    textAlign: "center",
  },

  // General States
  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FEF3C7",
    marginHorizontal: 16,
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  offlineIcon: {
    fontSize: 14,
  },
  offlineText: {
    flex: 1,
    fontSize: 12,
    color: "#92400E",
    fontWeight: "500",
  },
  loadingContainer: {
    paddingVertical: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  loadingText: {
    marginTop: 10,
    fontSize: 13,
    color: TEXT_MUTED,
  },
  stateCard: {
    marginHorizontal: 16,
    padding: 20,
    borderRadius: 14,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: CARD_BORDER,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 10,
  },
  stateIcon: {
    fontSize: 28,
    marginBottom: 8,
  },
  stateTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: MAROON,
    textAlign: "center",
    marginBottom: 6,
  },
  stateDescription: {
    fontSize: 13,
    lineHeight: 19,
    color: TEXT_MUTED,
    textAlign: "center",
    marginBottom: 14,
  },
  checkAgainButton: {
    backgroundColor: MAROON,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
  },
  checkAgainButtonText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
  },
  retryButton: {
    backgroundColor: MAROON,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
  },
  retryButtonText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
  },
});
