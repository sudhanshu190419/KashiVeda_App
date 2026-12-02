// src/features/astrology/screens/AstrologyPlanDetailScreen.tsx
import React, { useEffect, useState } from "react";
import {
  Image,
  Platform,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { useNavigation, useRoute } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  Button,
  Card,
  ErrorState,
  LoadingState,
  ScreenContainer,
  Text,
} from "../../../shared/components/ui/index.ts";
import { colors, spacing } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { astrologyService } from "../services/astrologyService.ts";
import { AstrologySubscriptionPlan } from "../types/astrology.types.ts";
import { RashiPersonalizationModal } from "../components/RashiPersonalizationModal.tsx";
import { dailyRashiService } from "../services/dailyRashiService.ts";

const VEDIC_PLAN_IMG = require("../../../shared/assets/images/vedic_plan.png");

const SERIF_FONT = Platform.select({
  ios: "Georgia",
  android: "serif",
  default: "serif",
});

const MAROON = "#6B1319";
const MAROON_DARK = "#520D12";
const GOLD = "#B45309";
const GOLD_LIGHT = "#FEF3C7";
const CREAM_BG = "#FFFBF6";
const CARD_BG = "#FFF9F2";
const CARD_BORDER = "#EEDCC8";
const TEXT_DARK = "#2E241F";
const TEXT_MUTED = "#78716C";

type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

export const AstrologyPlanDetailScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const route = useRoute<any>();
  const planId = route.params?.planId;
  const { pick } = useLanguage();

  const [plan, setPlan] = useState<AstrologySubscriptionPlan | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState<boolean>(false);
  const [subscribeError, setSubscribeError] = useState<string | null>(null);
  const [showRashiModal, setShowRashiModal] = useState<boolean>(false);
  const [preferredRashiId, setPreferredRashiId] = useState<number | null>(null);

  useEffect(() => {
    let isMounted = true;

    async function loadPlan() {
      if (!planId) {
        setError("Plan identifier is missing.");
        setLoading(false);
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const [planData, rashiData] = await Promise.all([
          astrologyService.getPlanById(planId),
          dailyRashiService.getPreferredRashi(),
        ]);
        if (isMounted) {
          if (!planData) {
            setError("The requested astrology plan was not found.");
          } else {
            setPlan(planData);
          }
          setPreferredRashiId(rashiData);
        }
      } catch (err: any) {
        if (isMounted) {
          setError(err?.message || "Failed to load plan details.");
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    }

    loadPlan();
    return () => {
      isMounted = false;
    };
  }, [planId]);

  const isPurchasable = Boolean(
    plan && plan.is_active && typeof plan.price === "number" && plan.price > 0
  );

  const handleSubscribeClick = () => {
    if (!plan || subscribing || !isPurchasable) return;

    if (plan.daily_in_app_enabled) {
      setShowRashiModal(true);
    } else {
      proceedWithSubscription();
    }
  };

  const handleRashiConfirm = async (selectedRashiId: number | null) => {
    setShowRashiModal(false);
    if (selectedRashiId) {
      try {
        await dailyRashiService.savePreferredRashi(selectedRashiId);
      } catch {
        // Non-blocking preference error
      }
    }
    await proceedWithSubscription();
  };

  const handleRashiSkip = async () => {
    setShowRashiModal(false);
    await proceedWithSubscription();
  };

  const proceedWithSubscription = async () => {
    if (!plan || subscribing) return;

    setSubscribing(true);
    setSubscribeError(null);

    try {
      // Authoritative backend order creation — only plan ID is passed
      const orderResult = await astrologyService.createSubscriptionOrder(plan.id);

      navigation.navigate("AstrologyPayment", {
        subscriptionId: orderResult.subscription_id,
        paymentOrderId: orderResult.payment_order_id,
        planId: plan.id,
        planName: plan.name,
        amount: orderResult.amount,
        currency: orderResult.currency,
        durationDays: orderResult.duration_days,
        returnTo: route.params?.returnTo,
      });
    } catch (err: any) {
      const msg = err?.message || "Failed to initiate subscription order.";
      if (
        msg.toLowerCase().includes("already has an active") ||
        msg.toLowerCase().includes("active astrology subscription") ||
        msg.toLowerCase().includes("conflict")
      ) {
        setSubscribeError(
          "You already have an active astrology subscription. Please check your subscription page to view active benefits."
        );
      } else {
        setSubscribeError(msg);
      }
    } finally {
      setSubscribing(false);
    }
  };

  if (loading) {
    return (
      <ScreenContainer padded backgroundColor={CREAM_BG}>
        <View style={styles.headerBar}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={styles.backArrow}>←</Text>
          </TouchableOpacity>
          <View style={styles.headerTitleContainer}>
            <Text style={styles.headerTitle}>
              {pick("योजना चुनें", "Choose Your Plan")}
            </Text>
            <View style={styles.headerSubtitleRow}>
              <Text style={styles.lotusIcon}>🪷</Text>
              <Text style={styles.headerSubtitle}>
                {pick("अपना दैनिक वैदिक मार्गदर्शन अनलॉक करें", "Unlock your daily Vedic guidance")}
              </Text>
            </View>
          </View>
        </View>
        <LoadingState message="Loading plan details..." />
      </ScreenContainer>
    );
  }

  if (error || !plan) {
    return (
      <ScreenContainer padded backgroundColor={CREAM_BG}>
        <View style={styles.headerBar}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={styles.backArrow}>←</Text>
          </TouchableOpacity>
          <View style={styles.headerTitleContainer}>
            <Text style={styles.headerTitle}>
              {pick("योजना चुनें", "Choose Your Plan")}
            </Text>
            <View style={styles.headerSubtitleRow}>
              <Text style={styles.lotusIcon}>🪷</Text>
              <Text style={styles.headerSubtitle}>
                {pick("अपना दैनिक वैदिक मार्गदर्शन अनलॉक करें", "Unlock your daily Vedic guidance")}
              </Text>
            </View>
          </View>
        </View>
        <ErrorState
          title="Unable to Load Plan"
          message={error || "Plan not found."}
          onRetry={() => {
            setLoading(true);
            setError(null);
            astrologyService
              .getPlanById(planId)
              .then((p) => {
                setPlan(p);
                setLoading(false);
              })
              .catch((e) => {
                setError(e?.message || "Failed to load plan");
                setLoading(false);
              });
          }}
        />
      </ScreenContainer>
    );
  }

  const formattedPrice = `${plan.currency === "INR" ? "₹" : plan.currency + " "}${plan.price.toFixed(2)}`;

  return (
    <ScreenContainer scrollable padded={false} backgroundColor={CREAM_BG}>
      {/* 1. Header Bar */}
      <View style={styles.headerBar}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Text style={styles.backArrow}>←</Text>
        </TouchableOpacity>

        <View style={styles.headerTitleContainer}>
          <Text style={styles.headerTitle}>
            {pick("योजना चुनें", "Choose Your Plan")}
          </Text>
          <View style={styles.headerSubtitleRow}>
            <Text style={styles.lotusIcon}>🪷</Text>
            <Text style={styles.headerSubtitle}>
              {pick("अपना दैनिक वैदिक मार्गदर्शन अनलॉक करें", "Unlock your daily Vedic guidance")}
            </Text>
          </View>
        </View>
      </View>

      {/* 2. Main Plan Card */}
      <View style={styles.planCard}>
        {/* Top right image artwork */}
        <View style={styles.planImageWrapper} pointerEvents="none">
          <Image
            source={VEDIC_PLAN_IMG}
            style={styles.planImage}
            resizeMode="contain"
          />
        </View>

        {/* Plan Details */}
        <View style={styles.planTextCol}>
          <Text style={styles.planSubheading}>
            {pick("वैदिक ज्योतिष योजना", "Vedic Astrology Plan")}
          </Text>
          <Text style={styles.planName} numberOfLines={2}>
            {plan.name}
          </Text>
          <View style={styles.durationRow}>
            <Text style={styles.calendarEmoji}>📅</Text>
            <Text style={styles.durationText}>
              {`${plan.duration_days} Days Full Coverage`}
            </Text>
          </View>
        </View>

        {/* Bottom row: Price pill on left, Term pill on right */}
        <View style={styles.priceRow}>
          <View style={styles.pricePill}>
            <Text style={styles.priceValue}>{formattedPrice}</Text>
          </View>

          <View style={styles.termPill}>
            <Text style={styles.termText}>
              One-time Term ({plan.currency})
            </Text>
          </View>
        </View>
      </View>

      {/* 3. Section Divider: What's Included */}
      <View style={styles.sectionDividerRow}>
        <View style={styles.dividerLine} />
        <Text style={styles.sectionDividerText}>
          ✦  {pick("योजना में क्या शामिल है", "What's Included")}  ✦
        </Text>
        <View style={styles.dividerLine} />
      </View>

      {/* 4. What's Included Deliverables Card */}
      <View style={styles.deliverablesCard}>
        {/* Item 1: Daily In-App Astrological Insights */}
        <View style={styles.deliverableItem}>
          <View style={styles.sunBadge}>
            <Text style={styles.sunIcon}>🔆</Text>
          </View>

          <View style={styles.deliverableTextContainer}>
            <Text style={styles.deliverableTitle}>
              Daily In-App Astrological Insights
            </Text>
            <Text style={styles.deliverableDesc}>
              {plan.daily_in_app_enabled
                ? "Daily planetary transits, auspicious timings, and Nakshatra guidance delivered directly inside the app."
                : "Not included in this plan tier."}
            </Text>
          </View>

          <View
            style={[
              styles.statusBadge,
              plan.daily_in_app_enabled ? styles.statusBadgeActive : styles.statusBadgeInactive,
            ]}
          >
            <Text
              style={[
                styles.statusBadgeText,
                plan.daily_in_app_enabled ? styles.statusTextActive : styles.statusTextInactive,
              ]}
            >
              {plan.daily_in_app_enabled ? "✓" : "✕"}
            </Text>
          </View>
        </View>

        <View style={styles.deliverableDivider} />

        {/* Item 2: Weekly Guidance Broadcast */}
        <View style={styles.deliverableItem}>
          <View style={styles.broadcastBadge}>
            <Text style={styles.broadcastIcon}>((•))</Text>
          </View>

          <View style={styles.deliverableTextContainer}>
            <Text style={styles.deliverableTitle}>
              Weekly Guidance Broadcast
            </Text>
            <Text style={styles.deliverableDesc}>
              {plan.weekly_whatsapp_enabled
                ? "Weekly planetary shifts and comprehensive horoscope overview (WhatsApp channel planned for future activation)."
                : "Not included in this plan tier."}
            </Text>
          </View>

          <View
            style={[
              styles.statusBadge,
              plan.weekly_whatsapp_enabled ? styles.statusBadgeActive : styles.statusBadgeInactive,
            ]}
          >
            <Text
              style={[
                styles.statusBadgeText,
                plan.weekly_whatsapp_enabled ? styles.statusTextActive : styles.statusTextInactive,
              ]}
            >
              {plan.weekly_whatsapp_enabled ? "✓" : "✕"}
            </Text>
          </View>
        </View>
      </View>

      {/* 5. Trust & Security Strip */}
      <View style={styles.trustCard}>
        {/* Column 1: Secure Payment */}
        <View style={styles.trustColumn}>
          <View style={styles.trustIconBadge}>
            <Text style={styles.shieldIcon}>🛡️</Text>
          </View>
          <View style={styles.trustTextContainer}>
            <Text style={styles.trustTitle}>
              {pick("सुरक्षित भुगतान", "Secure Payment")}
            </Text>
            <Text style={styles.trustDesc}>
              {pick("आपका भुगतान एन्क्रिप्टेड और १००% सुरक्षित है।", "Your payment is encrypted and 100% secure.")}
            </Text>
          </View>
        </View>

        <View style={styles.trustDivider} />

        {/* Column 2: Instant Access */}
        <View style={styles.trustColumn}>
          <View style={styles.trustIconBadge}>
            <Text style={styles.lightningIcon}>⚡</Text>
          </View>
          <View style={styles.trustTextContainer}>
            <Text style={styles.trustTitle}>
              {pick("तत्काल पहुंच", "Instant Access")}
            </Text>
            <Text style={styles.trustDesc}>
              {pick("भुगतान पुष्टिकरण के तुरंत बाद पूर्ण पहुंच प्राप्त करें।", "Get full access right after payment confirmation.")}
            </Text>
          </View>
        </View>
      </View>

      {/* Error / Conflict Notice */}
      {subscribeError && (
        <Card variant="outlined" style={styles.errorNoticeCard}>
          <Text variant="bodyMedium" color={colors.error} style={styles.errorNoticeText}>
            {subscribeError}
          </Text>
          {subscribeError.includes("active astrology subscription") && (
            <Button
              title="View My Subscription"
              variant="outline"
              size="sm"
              onPress={() => navigation.navigate("AstrologySubscription")}
              style={styles.viewSubBtn}
            />
          )}
        </Card>
      )}

      {/* Unpurchasable Notice if legacy nonpositive price or inactive */}
      {!isPurchasable && (
        <Card variant="outlined" style={styles.noticeCard}>
          <Text variant="bodyMedium" color={colors.textSecondary} style={styles.noticeText}>
            This astrology subscription plan is currently unavailable for purchase.
          </Text>
        </Card>
      )}

      {/* Subscribe CTA with Duplicate-Tap & Unpurchasable Protection */}
      <View style={styles.ctaContainer}>
        <Button
          title={
            !isPurchasable
              ? "Plan Currently Unavailable"
              : subscribing
              ? "Preparing Checkout..."
              : `Subscribe Now • ${formattedPrice} →`
          }
          variant="primary"
          size="lg"
          disabled={subscribing || !isPurchasable}
          onPress={handleSubscribeClick}
          style={styles.subscribeBtn}
        />
      </View>

      {/* Optional Rashi Personalization Modal */}
      <RashiPersonalizationModal
        visible={showRashiModal}
        initialRashiId={preferredRashiId}
        onConfirm={handleRashiConfirm}
        onSkip={handleRashiSkip}
        onClose={() => setShowRashiModal(false)}
      />
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  headerBar: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
    gap: 12,
  },
  backButton: {
    marginTop: 2,
    padding: 4,
  },
  backArrow: {
    fontSize: 24,
    color: MAROON,
    fontWeight: "600",
  },
  headerTitleContainer: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: "700",
    color: MAROON,
    fontFamily: SERIF_FONT,
    letterSpacing: -0.2,
  },
  headerSubtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
    gap: 6,
  },
  lotusIcon: {
    fontSize: 14,
  },
  headerSubtitle: {
    fontSize: 13.5,
    color: TEXT_MUTED,
    fontWeight: "500",
  },
  planCard: {
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: CARD_BORDER,
    borderRadius: 16,
    padding: 16,
    marginHorizontal: 16,
    marginBottom: 16,
    position: "relative",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 1,
  },
  planImageWrapper: {
    position: "absolute",
    top: 10,
    right: 12,
    width: 118,
    height: 88,
    alignItems: "center",
    justifyContent: "center",
  },
  planImage: {
    width: 118,
    height: 88,
  },
  planTextCol: {
    paddingRight: 110,
  },
  planSubheading: {
    fontSize: 13.5,
    fontWeight: "600",
    color: "#68341A",
    marginBottom: 4,
  },
  planName: {
    fontSize: 26,
    fontWeight: "800",
    color: MAROON_DARK,
    fontFamily: SERIF_FONT,
    marginBottom: 5,
  },
  durationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  calendarEmoji: {
    fontSize: 14,
  },
  durationText: {
    fontSize: 13.5,
    fontWeight: "600",
    color: "#4A3E39",
  },
  priceRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 8,
    gap: 10,
  },
  pricePill: {
    backgroundColor: "#FEF0CD",
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
  priceValue: {
    fontSize: 22,
    fontWeight: "800",
    color: MAROON_DARK,
  },
  termPill: {
    borderWidth: 1,
    borderColor: "#DEC9B5",
    backgroundColor: "rgba(255, 255, 255, 0.65)",
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  termText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: "#5A4A42",
  },
  sectionDividerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 16,
    marginVertical: 14,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: "#EBD8C3",
  },
  sectionDividerText: {
    fontSize: 18,
    fontWeight: "700",
    color: MAROON,
    fontFamily: SERIF_FONT,
    marginHorizontal: 12,
  },
  deliverablesCard: {
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: CARD_BORDER,
    borderRadius: 16,
    padding: 16,
    marginHorizontal: 16,
    marginBottom: 16,
  },
  deliverableItem: {
    flexDirection: "row",
    alignItems: "center",
  },
  sunBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#FEF3C7",
    alignItems: "center",
    justifyContent: "center",
  },
  sunIcon: {
    fontSize: 20,
  },
  broadcastBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#FEF3C7",
    alignItems: "center",
    justifyContent: "center",
  },
  broadcastIcon: {
    fontSize: 15,
    fontWeight: "700",
    color: "#B45309",
  },
  deliverableTextContainer: {
    flex: 1,
    marginHorizontal: 12,
  },
  deliverableTitle: {
    fontSize: 14.5,
    fontWeight: "700",
    color: MAROON_DARK,
    marginBottom: 3,
  },
  deliverableDesc: {
    fontSize: 12.5,
    color: "#6B6058",
    lineHeight: 17,
  },
  statusBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  statusBadgeActive: {
    backgroundColor: "#DCFCE7",
  },
  statusBadgeInactive: {
    backgroundColor: "#F3F4F6",
  },
  statusBadgeText: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  statusTextActive: {
    color: "#16A34A",
  },
  statusTextInactive: {
    color: "#6B7280",
  },
  deliverableDivider: {
    height: 1,
    backgroundColor: "#F1E3D3",
    marginVertical: 14,
  },
  trustCard: {
    backgroundColor: CARD_BG,
    borderWidth: 1,
    borderColor: CARD_BORDER,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 20,
  },
  trustColumn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  trustIconBadge: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "#FEF3C7",
    borderWidth: 1,
    borderColor: "#FDE68A",
    alignItems: "center",
    justifyContent: "center",
  },
  shieldIcon: {
    fontSize: 16,
  },
  lightningIcon: {
    fontSize: 16,
  },
  trustTextContainer: {
    flex: 1,
    marginLeft: 10,
  },
  trustTitle: {
    fontSize: 13.5,
    fontWeight: "700",
    color: MAROON_DARK,
    marginBottom: 2,
  },
  trustDesc: {
    fontSize: 11,
    color: "#6B6058",
    lineHeight: 15,
  },
  trustDivider: {
    width: 1,
    height: 44,
    backgroundColor: "#EEDCC8",
    marginHorizontal: 8,
  },
  errorNoticeCard: {
    padding: spacing.md,
    backgroundColor: colors.errorLight,
    borderColor: colors.error,
    borderWidth: 1,
    marginHorizontal: 16,
    marginBottom: 16,
    gap: spacing.sm,
  },
  errorNoticeText: {
    lineHeight: 18,
  },
  viewSubBtn: {
    marginTop: spacing.xs,
    alignSelf: "flex-start",
  },
  noticeCard: {
    padding: spacing.md,
    backgroundColor: colors.surfaceSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    marginHorizontal: 16,
    marginBottom: 16,
  },
  noticeText: {
    lineHeight: 20,
  },
  ctaContainer: {
    marginHorizontal: 16,
    marginBottom: 28,
    alignItems: "center",
  },
  subscribeBtn: {},
});
