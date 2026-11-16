// src/features/booking/screens/BookingSuccessScreen.tsx
import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { RouteProp, useNavigation, useRoute } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  VCard,
  VText,
  VButton,
  VDivider,
  LiveStatusPill,
  EscrowBadge,
} from "../../../shared/components/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { formatCurrency, formatDate, formatTime } from "../../../shared/utils/formatters.ts";
import { useBookingDetails } from "../hooks/useBookingDetails.ts";
import { parseFiniteAmount } from "../services/bookingService.ts";

type BookingSuccessRouteProp = RouteProp<CustomerStackParamList, "BookingSuccess">;
type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

/** Shown instead of a currency figure whenever the balance RPC gave us nothing usable. */
const BALANCE_NOT_VERIFIED = "Not verified";

/**
 * How the remaining balance is settled depends on the ritual format: a remote ritual is paid online
 * before the LiveKit session, while a home or temple dakshina is paid after the ritual in the
 * Pandit's presence. The note must never tell a home/temple devotee to pay online beforehand.
 */
function balanceSettlementNote(amount: number, serviceMode: string): string {
  if (serviceMode === "remote") {
    return `Remaining balance of ${formatCurrency(amount)} must be paid online before joining the live session.`;
  }
  return `Remaining balance of ${formatCurrency(amount)} is paid after the ritual, in Pandit Ji's presence.`;
}

export const BookingSuccessScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const route = useRoute<BookingSuccessRouteProp>();
  const bookingId = route.params?.bookingId || "";
  // Advance and balance share this route but must not share the copy: a balance payment does not
  // create or re-confirm the booking, it only settles what was still due on it.
  const isBalancePayment = route.params?.isBalancePayment === true;

  const { colors, spacing, radii } = useTheme();
  const { pick } = useLanguage();

  const { booking, loading, refreshing, error, refresh } = useBookingDetails(bookingId);

  if (loading || refreshing) {
    return (
      <ScreenWrapper safeArea="all" scrollable={false} contentContainerStyle={styles.centerContainer}>
        <ActivityIndicator size="large" color={colors.brandPrimary} />
        <VText variant="bodyMedium" color="textMuted" style={{ marginTop: spacing.md }}>
          {pick("संकल्प विवरण प्राप्त किया जा रहा है...", "Retrieving your confirmed sankalp...")}
        </VText>
      </ScreenWrapper>
    );
  }

  if (error || !booking) {
    return (
      <ScreenWrapper safeArea="all" scrollable={false} contentContainerStyle={styles.centerContainer}>
        <VCard
          variant="outlined"
          style={[
            styles.errorCard,
            {
              backgroundColor: colors.errorBg,
              borderColor: colors.statusAlert,
            },
          ]}
        >
          <VText variant="headlineMedium" color="error" align="center" style={{ marginBottom: spacing.sm }}>
            Sankalp Retrieval Notice
          </VText>
          <VText variant="bodyMedium" color="textMuted" align="center" style={{ marginBottom: spacing.lg }}>
            {error || "Your ritual is confirmed, but we could not load the details right now. Please try again."}
          </VText>
          <VButton
            title="Try Again"
            label="Try Again"
            variant="outline"
            size="md"
            onPress={refresh}
            style={{ minHeight: 48, minWidth: 160 }}
          />
        </VCard>
      </ScreenWrapper>
    );
  }

  const startDate = new Date(booking.scheduled_start_at);
  // Every figure comes from the calculate_booking_balance() RPC. `bookings.balance_amount` is the
  // creation-time allocation and is never decremented, so it is never presented as money still due;
  // `total_paid` is gross and includes refunded transactions, so it is never presented as money paid.
  const outstandingBalance = parseFiniteAmount(booking.outstanding_balance);
  const isBalanceVerified = booking.balance_verified !== false && outstandingBalance !== null;
  // Amount actually retained after processed refunds. Unknown stays null so the screen can say
  // "Not verified" instead of inventing a ₹0.00 or reporting an unconfirmed allocation.
  const netPaidAmount = isBalanceVerified ? parseFiniteAmount(booking.net_paid) : null;
  const paidAmount = netPaidAmount !== null && netPaidAmount > 0 ? netPaidAmount : null;
  // A 100% booking (the 24-hour window) settles the whole dakshina upfront; calling that an
  // "Advance Paid" understates what the devotee has already paid.
  const isFullPaymentBooking = booking.advance_percent >= 100 || booking.balance_amount === 0;
  const paidLabel = isBalancePayment
    ? "Total Paid"
    : isFullPaymentBooking
    ? "Full Amount Paid"
    : "Advance Paid";

  return (
    <ScreenWrapper
      safeArea="all"
      scrollable={true}
      contentContainerStyle={{ paddingHorizontal: spacing.md, paddingBottom: spacing.xxl }}
    >
      <View style={styles.container}>
        {/* Sacred Celebration Banner */}
        <View style={styles.celebrationHeader}>
          
          <VText variant="displayHero" color="brandPrimary" align="center" style={styles.mainTitle}>
            {isBalancePayment
              ? pick("शेष राशि प्राप्त हुई", "Balance Payment Received")
              : "Sankalp Confirmed!"}
          </VText>
          <VText variant="bodyLarge" color="textMuted" align="center" style={styles.subTitle}>
            {isBalancePayment
              ? pick(
                  "हर हर महादेव! आपका शेष भुगतान सफलतापूर्वक प्राप्त हुआ। आपका अनुष्ठान पूर्व निर्धारित कार्यक्रम के अनुसार जारी है।",
                  "Har Har Mahadev! Your balance payment has been received. Your ritual remains scheduled as planned."
                )
              : "Har Har Mahadev! Your sacred ritual has been successfully scheduled."}
          </VText>
        </View>

        {/* Confirmed Details Card */}
        <VCard variant="default" elevation={2} style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <View>
              <VText variant="caption" color="textMuted">
                Booking Reference
              </VText>
              <VText variant="titleMedium" color="textPrimary" weight="700">
                {booking.booking_number}
              </VText>
            </View>
            <LiveStatusPill status={booking.status} />
          </View>

          <VDivider style={{ marginVertical: spacing.md }} />

          <View style={styles.detailRow}>
            <VText variant="caption" color="textMuted">Sacred Ritual</VText>
            <VText variant="bodyMedium" weight="600">{booking.puja_service?.name || "Vedic Puja"}</VText>
          </View>

          <View style={styles.detailRow}>
            <VText variant="caption" color="textMuted">Pandit Ji</VText>
            <VText variant="bodyMedium" weight="600">{booking.pandit?.display_name || "Pandit details unavailable"}</VText>
          </View>

          <View style={styles.detailRow}>
            <VText variant="caption" color="textMuted">Format</VText>
            <VText variant="bodyMedium" style={styles.formatText}>
              {booking.service_mode} Ritual
            </VText>
          </View>

          <View style={styles.detailRow}>
            <VText variant="caption" color="textMuted">Date & Time</VText>
            <VText variant="bodyMedium">
              {formatDate(startDate)} at {formatTime(startDate)}
            </VText>
          </View>

          <View style={styles.detailRow}>
            <VText variant="caption" color="textMuted">Location</VText>
            <VText variant="bodyMedium" style={styles.locationText}>
              {booking.service_mode === "home"
                ? booking.location?.address_snapshot || `${booking.location?.city || "Home"}`
                : booking.service_mode === "temple"
                ? booking.location?.temple_name_snapshot || "Temple Sanctum"
                : "LiveKit Cloud HD Room (Opens 15m prior)"}
            </VText>
          </View>

          <VDivider style={{ marginVertical: spacing.md }} />

          <View style={styles.detailRow} testID="booking-success-paid-row">
            <VText variant="caption" color="textMuted">
              {paidLabel}
            </VText>
            <VText
              variant="headlineMedium"
              color={paidAmount === null ? "textMuted" : "brandPrimary"}
              testID="booking-success-paid-amount"
            >
              {paidAmount === null ? BALANCE_NOT_VERIFIED : formatCurrency(paidAmount)}
            </VText>
          </View>

          {outstandingBalance !== null && outstandingBalance > 0 && (
            <View
              style={[
                styles.balanceNote,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderRadius: radii.sm,
                  marginTop: spacing.sm,
                },
              ]}
              testID="booking-success-balance-note"
            >
              <VText variant="caption" color="textMuted">
                {balanceSettlementNote(outstandingBalance, booking.service_mode)}
              </VText>
            </View>
          )}

          {paidAmount === null && (
            <View
              style={[
                styles.unverifiedNote,
                {
                  backgroundColor: colors.warningBg,
                  borderColor: colors.warningFg,
                  borderRadius: radii.sm,
                  marginTop: spacing.sm,
                },
              ]}
              testID="booking-success-payment-unverified"
            >
              <VText variant="caption" color="warningFg">
                We could not verify your payment amounts right now. Open the full booking details for
                the latest confirmed figures — this does not mean a payment failed.
              </VText>
            </View>
          )}

          {/* 50% RBI Escrow Model Guarantee Badge */}
          <View style={{ marginTop: spacing.md, width: "100%" }}>
            <EscrowBadge
              status="confirmed"
              amountInr={paidAmount ?? undefined}
              message={pick(
                "50% एस्क्रो सुरक्षा: पूर्णाहूति के उपरांत ही दक्षिणा पंडित जी को अंतरित होगी।",
                "50% RBI Escrow Protection: Funds held securely until Vedic Purnahuti verification."
              )}
            />
          </View>
        </VCard>

        {/* Transit & Preparation Instructions */}
        <VCard
          variant="subtle"
          style={[
            styles.instructionsCard,
            {
              backgroundColor: colors.surfaceSubtle,
              borderRadius: radii.md,
              borderColor: colors.borderDefault,
            },
          ]}
        >
          <VText variant="labelMedium" color="brandPrimary" style={{ marginBottom: 4 }}>
            {pick("दर्शन व तैयारी निर्देश", "Ritual Instructions")}
          </VText>
          <VText variant="caption" color="textMuted">
            {booking.service_mode === "home"
              ? pick(
                  "पंडित जी संपूर्ण वैदिक सामग्री के साथ निर्धारित समय पर आपके निवास स्थान पहुंचेंगे।",
                  "Pandit Ji will arrive at your residence with complete consecrated samagri 15 minutes before the Muhurat."
                )
              : booking.service_mode === "temple"
              ? pick(
                  "कृपया अनुष्ठान समय से 15 मिनट पूर्व पवित्र मंदिर परिसर में उपस्थित रहें।",
                  "Please arrive at the consecrated temple sanctum 15 minutes prior to the Muhurat."
                )
              : pick(
                  "लाइव वीडियो गर्भगृह मुहूर्त समय से 15 मिनट पूर्व खुल जाएगा।",
                  "LiveKit Cloud HD Room will open 15 minutes prior to the Muhurat for audio/video check."
                )}
          </VText>
        </VCard>

        {/* Action Buttons */}
        <View style={styles.actions}>
          <VButton
            title="View Full Booking Details"
            label="View Full Booking Details"
            variant="primary"
            size="lg"
            onPress={() => navigation.replace("BookingDetail", { bookingId: booking.id })}
            fullWidth
            style={{ minHeight: 48, marginBottom: 12 }}
          />
          <VButton
            title="Back to Home"
            label="Back to Home"
            variant="outline"
            size="md"
            onPress={() => navigation.navigate("CustomerTabs")}
            fullWidth
            style={{ minHeight: 48 }}
          />
        </View>
      </View>
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  container: {
    marginVertical: 16,
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  celebrationHeader: {
    alignItems: "center",
    marginBottom: 24,
  },
  bellIcon: {
    marginBottom: 8,
  },
  mainTitle: {
    marginBottom: 8,
  },
  subTitle: {
    textAlign: "center",
    lineHeight: 22,
  },
  card: {
    padding: 20,
    marginBottom: 16,
  },
  cardHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginVertical: 4,
  },
  formatText: {
    textTransform: "capitalize",
  },
  locationText: {
    flex: 1,
    textAlign: "right",
    marginLeft: 16,
  },
  balanceNote: {
    padding: 12,
  },
  unverifiedNote: {
    padding: 12,
    borderWidth: 1,
  },
  instructionsCard: {
    padding: 16,
    marginBottom: 24,
    borderWidth: 1,
  },
  actions: {
    width: "100%",
  },
  errorCard: {
    padding: 24,
    alignItems: "center",
    width: "100%",
    borderRadius: 12,
    borderWidth: 1,
  },
});
