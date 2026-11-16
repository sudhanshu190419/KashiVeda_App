// src/shared/components/spiritual/OnlinePujaUpcomingCard.tsx
import React, { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  StyleProp,
  StyleSheet,
  TouchableOpacity,
  View,
  ViewStyle,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { VCard } from "../layout/VCard.tsx";
import { VText } from "../foundations/VText.tsx";
import { VButton } from "../foundations/VButton.tsx";
import { LiveStatusPill } from "./LiveStatusPill.tsx";
import { useTheme } from "../../theme/index.ts";
import { useLanguage } from "../../i18n/index.ts";
import { Ionicons, MaterialCommunityIcons } from "../icons/index.ts";
import { BookingDetail } from "../../../features/booking/types/booking.types.ts";
import { OnlinePujaLifecycleState } from "../../../features/booking/hooks/useUpcomingOnlinePuja.ts";
import { bookingService } from "../../../features/booking/services/bookingService.ts";
import { bookingPaymentService } from "../../../features/booking/services/bookingPaymentService.ts";
import { CustomerStackParamList } from "../../types/navigation.ts";

export interface OnlinePujaUpcomingCardProps {
  booking: BookingDetail;
  additionalCount?: number;
  lifecycleState?: OnlinePujaLifecycleState;
  timeRemainingMs?: number;
  now?: number;
  onRefresh?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const SERIF_FONT = Platform.select({
  ios: "Georgia",
  android: "serif",
  default: "serif",
});

function formatCountdown(ms: number, isHi: boolean): string {
  if (ms <= 0) {
    return isHi ? "सत्र शुरू हो चुका है" : "Ritual in progress";
  }

  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 24) {
    const days = Math.floor(hours / 24);
    return isHi ? `${days} दिन में शुरू` : `Starts in ${days} days`;
  }

  if (hours > 0) {
    return isHi
      ? `${hours} घंटे ${minutes} मिनट में शुरू`
      : `Starts in ${hours}h ${minutes}m`;
  }

  if (minutes > 0) {
    const padSec = seconds.toString().padStart(2, "0");
    return isHi
      ? `${minutes} मिनट ${padSec} सेकंड में शुरू`
      : `Starts in ${minutes}m ${padSec}s`;
  }

  return isHi ? `${seconds} सेकंड में शुरू` : `Starts in ${seconds}s`;
}

function formatSessionDateTime(isoString: string, isHi: boolean): string {
  try {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return "";

    const dateOptions: Intl.DateTimeFormatOptions = {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "Asia/Kolkata",
    };
    const timeOptions: Intl.DateTimeFormatOptions = {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
      timeZone: "Asia/Kolkata",
    };

    const formattedDate = date.toLocaleDateString(isHi ? "hi-IN" : "en-IN", dateOptions);
    const formattedTime = date.toLocaleTimeString(isHi ? "hi-IN" : "en-IN", timeOptions);

    return `${formattedDate} • ${formattedTime}`;
  } catch {
    return isoString;
  }
}

export const OnlinePujaUpcomingCard: React.FC<OnlinePujaUpcomingCardProps> = ({
  booking,
  additionalCount = 0,
  lifecycleState: externalLifecycleState,
  timeRemainingMs: externalTimeRemainingMs,
  now: externalNow,
  onRefresh,
  style,
  testID = "online-puja-upcoming-card",
}) => {
  const navigation = useNavigation<NativeStackNavigationProp<CustomerStackParamList>>();
  const { colors } = useTheme();
  const { language, pick } = useLanguage();
  const isHi = language === "hi";

  const [loadingToken, setLoadingToken] = useState<boolean>(false);
  const [payingBalance, setPayingBalance] = useState<boolean>(false);

  const now = externalNow ?? Date.now();
  const startMs = new Date(booking.scheduled_start_at).getTime();
  const parsedEndMs = new Date(booking.scheduled_end_at).getTime();
  const durationMins = booking.puja_service?.default_duration_minutes || 45;
  const endMs = !isNaN(parsedEndMs) ? parsedEndMs : startMs + durationMins * 60 * 1000;

  const windowStartMs = startMs - 15 * 60 * 1000;
  const windowEndMs = endMs + 30 * 60 * 1000;

  const timeRemainingMs = externalTimeRemainingMs ?? Math.max(0, startMs - now);

  // Derive lifecycle state if not supplied externally
  const lifecycleState: OnlinePujaLifecycleState =
    externalLifecycleState ??
    (now > windowEndMs || booking.status === "completed" || booking.status === "cancelled"
      ? "expired"
      : booking.live_session?.status === "live" || (now >= startMs && now <= windowEndMs)
      ? "live"
      : now >= windowStartMs && now < startMs
      ? "starting_soon"
      : "upcoming");

  // If expired, cancelled, or none, do not render
  if (lifecycleState === "expired" || lifecycleState === "none") {
    return null;
  }

  const hasOutstandingBalance =
    typeof booking.outstanding_balance === "number" && booking.outstanding_balance > 0;

  const pujaName = booking.puja_service?.name || pick("वैदिक पूजा", "Vedic Ritual");
  const panditName = booking.pandit?.display_name || null;
  const formattedSchedule = formatSessionDateTime(booking.scheduled_start_at, isHi);

  const handlePayBalance = async () => {
    if (payingBalance) return;
    setPayingBalance(true);
    try {
      const balanceOrder = await bookingPaymentService.createBookingBalancePaymentOrder(booking.id);
      navigation.navigate("BookingPayment", {
        bookingId: booking.id,
        paymentOrderId: balanceOrder.payment_order_id,
        bookingNumber: booking.booking_number,
        advanceAmount: balanceOrder.amount,
        pujaName,
        panditName: panditName || "Pandit Ji",
        isBalancePayment: true,
      });
    } catch (err: any) {
      const msg = err?.message || pick("शेष भुगतान आरंभ करने में विफल।", "Failed to initialize balance payment.");
      Alert.alert(pick("शेष भुगतान सूचना", "Balance Payment Notice"), msg);
      onRefresh?.();
    } finally {
      setPayingBalance(false);
    }
  };

  const handleJoinLive = async () => {
    if (loadingToken) return;

    if (hasOutstandingBalance) {
      Alert.alert(
        pick("शेष भुगतान आवश्यक", "Balance Payment Required"),
        pick(
          `लाइव गर्भगृह में जुड़ने से पहले ₹${booking.outstanding_balance?.toFixed(2)} का शेष भुगतान आवश्यक है।`,
          `An outstanding balance of ₹${booking.outstanding_balance?.toFixed(2)} must be settled before joining the live session.`
        ),
        [
          { text: pick("रद्द करें", "Cancel"), style: "cancel" },
          { text: pick("भुगतान करें", "Pay Now"), onPress: handlePayBalance },
        ]
      );
      return;
    }

    setLoadingToken(true);
    try {
      const creds = await bookingService.requestLiveSessionToken(booking.id);
      if (creds && creds.token) {
        const navParams: any = {
          bookingId: booking.id,
          roomName: creds.room_name,
          token: creds.token,
          serverUrl: creds.server_url,
          pujaName,
          panditName: panditName || pick("पंडित जी", "Pandit Ji"),
        };
        if (creds.scheduled_end_at) {
          navParams.scheduledEndAt = creds.scheduled_end_at;
        }
        if (creds.cutoff_at) {
          navParams.cutoffAt = creds.cutoff_at;
        }
        navigation.navigate("CustomerLiveSession", navParams);
      }
    } catch (err: any) {
      const msg =
        err?.message ||
        pick(
          "लाइव गर्भगृह से संपर्क स्थापित नहीं हो सका। कृपया जांचें कि सत्र विंडो खुली है।",
          "Could not connect to live room. Please ensure session window is open."
        );
      Alert.alert(pick("लाइव सत्र सूचना", "Live Session Notice"), msg);
    } finally {
      setLoadingToken(false);
    }
  };

  const handleViewDetails = () => {
    navigation.navigate("BookingDetail", { bookingId: booking.id });
  };

  const handleViewAllOnlinePujas = () => {
    navigation.navigate("Bookings");
  };

  // Determine LiveStatusPill configuration
  const statusConfig = {
    live: {
      status: "live",
      label: pick("लाइव दर्शन", "LIVE NOW"),
      showRadar: true,
    },
    starting_soon: {
      status: "in_progress",
      label: pick("शीघ्र शुरू", "Starting Soon"),
      showRadar: true,
    },
    upcoming: {
      status: "confirmed",
      label: pick("पुष्टीकृत", "Upcoming"),
      showRadar: false,
    },
    expired: {
      status: "completed",
      label: pick("समाप्त", "Ended"),
      showRadar: false,
    },
    none: {
      status: "upcoming",
      label: pick("पुष्टीकृत", "Upcoming"),
      showRadar: false,
    },
  }[lifecycleState];

  return (
    <VCard
      variant="default"
      elevation={2}
      style={[
        styles.container,
        {
          borderColor:
            lifecycleState === "live"
              ? colors.statusAlert
              : lifecycleState === "starting_soon"
              ? colors.brandPrimary
              : colors.borderDefault,
        },
        style,
      ]}
      testID={testID}
      onPress={handleViewDetails}
    >
      {/* Top Meta Row: Service Mode & Live Status */}
      <View style={styles.topRow}>
        <View style={styles.badgeGroup}>
          <MaterialCommunityIcons
            name="video-outline"
            size={16}
            color={colors.brandPrimary}
            style={styles.modeIcon}
          />
          <VText variant="caption" color="brandPrimary" weight="600">
            {pick("ऑनलाइन पूजा", "ONLINE PUJA")}
          </VText>
        </View>

        <LiveStatusPill
          status={statusConfig.status}
          customLabel={statusConfig.label}
          customLabelHi={statusConfig.label}
          showRadarPulse={statusConfig.showRadar}
          testID={`${testID}-status-pill`}
        />
      </View>

      {/* Puja Name */}
      <VText
        variant="headlineSmall"
        color="textPrimary"
        weight="700"
        style={[styles.title, { fontFamily: SERIF_FONT }]}
        testID={`${testID}-puja-name`}
      >
        {pujaName}
      </VText>

      {/* Schedule & Pandit Meta */}
      <View style={styles.metaContainer}>
        {formattedSchedule ? (
          <View style={styles.metaRow}>
            <Ionicons name="calendar-outline" size={14} color={colors.textMuted} style={styles.metaIcon} />
            <VText variant="caption" color="textMuted" testID={`${testID}-schedule-time`}>
              {formattedSchedule}
            </VText>
          </View>
        ) : null}

        {panditName ? (
          <View style={[styles.metaRow, { marginTop: 4 }]}>
            <Ionicons name="person-outline" size={14} color={colors.textMuted} style={styles.metaIcon} />
            <VText variant="caption" color="textMuted" testID={`${testID}-pandit-name`}>
              {pick("पंडित जी:", "Priest:")}{" "}
              <VText variant="caption" color="textPrimary" weight="600">
                {panditName}
              </VText>
            </VText>
          </View>
        ) : null}
      </View>

      {/* Countdown / Live Notice Banner */}
      <View
        style={[
          styles.countdownBanner,
          {
            backgroundColor:
              lifecycleState === "live"
                ? colors.errorBg
                : lifecycleState === "starting_soon"
                ? colors.warningBg
                : colors.surfaceSubtle,
            borderColor:
              lifecycleState === "live"
                ? colors.statusAlert
                : lifecycleState === "starting_soon"
                ? colors.brandPrimary
                : colors.borderDefault,
          },
        ]}
      >
        <Ionicons
          name={lifecycleState === "live" ? "radio-outline" : "time-outline"}
          size={16}
          color={
            lifecycleState === "live"
              ? colors.statusAlert
              : lifecycleState === "starting_soon"
              ? colors.brandPrimary
              : colors.textMuted
          }
          style={{ marginRight: 6 }}
        />
        <VText
          variant="labelMedium"
          weight="600"
          color={
            lifecycleState === "live"
              ? "statusAlert"
              : lifecycleState === "starting_soon"
              ? "brandPrimary"
              : "textPrimary"
          }
          testID={`${testID}-countdown-text`}
        >
          {lifecycleState === "live"
            ? pick("सत्र जारी है • लाइव दर्शन उपलब्ध", "Ritual in progress • Live Darshan active")
            : formatCountdown(timeRemainingMs, isHi)}
        </VText>
      </View>

      {/* Primary Action Button */}
      <View style={styles.actionContainer}>
        {hasOutstandingBalance ? (
          <VButton
            label={
              payingBalance
                ? pick("प्रक्रिया जारी...", "Processing...")
                : pick(
                    `शेष राशि का भुगतान करें · ₹${booking.outstanding_balance?.toFixed(2)}`,
                    `Pay Remaining Balance · ₹${booking.outstanding_balance?.toFixed(2)}`
                  )
            }
            variant="primary"
            size="md"
            fullWidth
            loading={payingBalance}
            onPress={handlePayBalance}
            testID={`${testID}-pay-balance-action`}
          />
        ) : lifecycleState === "starting_soon" || lifecycleState === "live" ? (
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={handleJoinLive}
            disabled={loadingToken}
            style={[
              styles.joinButton,
              {
                backgroundColor:
                  lifecycleState === "live" ? colors.statusAlert : colors.brandPrimary,
              },
            ]}
            accessibilityRole="button"
            accessibilityLabel={
              lifecycleState === "live" ? "Join Live Stream" : "Join Online Puja"
            }
            testID={`${testID}-join-action`}
          >
            {loadingToken ? (
              <ActivityIndicator size="small" color="#FFFFFF" style={{ marginRight: 8 }} />
            ) : (
              <Ionicons
                name={lifecycleState === "live" ? "play-circle" : "videocam"}
                size={20}
                color="#FFFFFF"
                style={{ marginRight: 8 }}
              />
            )}
            <VText variant="labelLarge" weight="700" style={styles.joinButtonText}>
              {loadingToken
                ? pick("गर्भगृह से जुड़ रहे हैं...", "Connecting to Sanctum...")
                : lifecycleState === "live"
                ? pick("लाइव पूजा से जुड़ें", "JOIN LIVE PUJA")
                : pick("पूजा में शामिल हों", "JOIN PUJA")}
            </VText>
          </TouchableOpacity>
        ) : (
          <VButton
            label={pick("बुकिंग विवरण देखें", "View Booking Details")}
            variant="outline"
            size="md"
            fullWidth
            onPress={handleViewDetails}
            testID={`${testID}-view-details-action`}
          />
        )}
      </View>

      {/* Pre-Join Room Notice */}
      {lifecycleState === "upcoming" && !hasOutstandingBalance ? (
        <VText variant="caption" color="textMuted" style={styles.noticeText}>
          {pick(
            "लाइव वीडियो कक्ष निर्धारित समय से 15 मिनट पहले खुलता है।",
            "Live video room opens 15 minutes before scheduled start time."
          )}
        </VText>
      ) : null}

      {/* Multiple Bookings Footer */}
      {additionalCount > 0 ? (
        <TouchableOpacity
          activeOpacity={0.7}
          onPress={handleViewAllOnlinePujas}
          style={styles.multipleFooterRow}
          accessibilityRole="button"
          accessibilityLabel="View all upcoming online pujas"
          testID={`${testID}-view-all-online-pujas`}
        >
          <Ionicons name="layers-outline" size={14} color={colors.brandPrimary} style={{ marginRight: 5 }} />
          <VText variant="caption" color="brandPrimary" weight="600">
            {isHi
              ? `+${additionalCount} अन्य ऑनलाइन पूजा • सभी देखें`
              : `+${additionalCount} more online ritual scheduled • View All`}
          </VText>
          <Ionicons name="chevron-forward" size={13} color={colors.brandPrimary} style={{ marginLeft: 3 }} />
        </TouchableOpacity>
      ) : null}
    </VCard>
  );
};

const styles = StyleSheet.create({
  container: {
    borderWidth: 1.5,
    borderRadius: 16,
    padding: 16,
  },
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  badgeGroup: {
    flexDirection: "row",
    alignItems: "center",
  },
  modeIcon: {
    marginRight: 5,
  },
  title: {
    fontSize: 19,
    lineHeight: 25,
    marginBottom: 8,
  },
  metaContainer: {
    marginBottom: 12,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  metaIcon: {
    marginRight: 6,
  },
  countdownBanner: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 14,
  },
  actionContainer: {
    width: "100%",
  },
  joinButton: {
    height: 48,
    borderRadius: 10,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 3,
  },
  joinButtonText: {
    color: "#FFFFFF",
    letterSpacing: 0.5,
  },
  noticeText: {
    textAlign: "center",
    marginTop: 8,
    fontSize: 11,
  },
  multipleFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 12,
    marginTop: 10,
    borderTopWidth: 1,
    borderTopColor: "rgba(0,0,0,0.06)",
  },
});
