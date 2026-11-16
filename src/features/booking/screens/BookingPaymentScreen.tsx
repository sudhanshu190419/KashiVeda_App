// src/features/booking/screens/BookingPaymentScreen.tsx
import React, { useEffect } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { RouteProp, useNavigation, useRoute } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  AppBar,
  VCard,
  VText,
  VButton,
  EscrowBadge,
} from "../../../shared/components/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { formatCurrency } from "../../../shared/utils/formatters.ts";
import { useBookingPayment } from "../hooks/useBookingPayment.ts";

type BookingPaymentRouteProp = RouteProp<CustomerStackParamList, "BookingPayment">;
type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

export const BookingPaymentScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const route = useRoute<BookingPaymentRouteProp>();
  const { colors, spacing } = useTheme();
  const { pick } = useLanguage();

  const {
    bookingId = "",
    paymentOrderId = "",
    bookingNumber = "",
    advanceAmount = 0,
    pujaName = "Ritual",
    panditName = "Pandit Ji",
    isBalancePayment = false,
    isFullPayment = false,
    awaitingConfirmation = false,
  } = route.params || {};

  const {
    status,
    error,
    amountChanged,
    payableAmount,
    inProgress,
    expired,
    notApplied,
    capturedAmount,
    startPayment,
    checkConfirmationManually,
  } = useBookingPayment({
    bookingId,
    paymentOrderId,
    bookingNumber,
    advanceAmount,
    isBalancePayment,
    awaitingConfirmation,
  });

  // The Edge Function answers 409 payment_order_amount_changed when the stored obligation no
  // longer equals the figure this screen was opened with. Show the refreshed obligation instead of
  // the stale navigation parameter, and keep the Pay button as an explicit customer action.
  const displayAmount = payableAmount ?? advanceAmount;

  // Navigate to success only after the server confirmed this payment. A settled Razorpay
  // checkout by itself is never enough, and a balance payment keeps the booking `confirmed`
  // either way, so the flag is carried over for the correct success copy.
  useEffect(() => {
    if (status === "confirmed") {
      navigation.replace("BookingSuccess", {
        bookingId,
        isBalancePayment,
        amountPaid: displayAmount,
      });
    }
  }, [status, bookingId, isBalancePayment, displayAmount, navigation]);

  return (
    <ScreenWrapper
      safeArea="all"
      scrollable={true}
      headerComponent={
        <AppBar
          title="Secure Payment"
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
        />
      }
      contentContainerStyle={{ paddingHorizontal: spacing.md, paddingBottom: spacing.xxl }}
    >
      <VCard variant="default" elevation={2} style={styles.mainCard}>
        
        <VText variant="headlineLarge" align="center" style={styles.pujaTitle}>
          {pujaName}
        </VText>
        <VText variant="bodyMedium" color="textMuted" align="center" style={styles.panditSubtitle}>
          Pandit Ji: {panditName}
        </VText>
        <VText variant="caption" color="textMuted" align="center" style={styles.bookingNumber}>
          Booking Ref: {bookingNumber}
        </VText>

        <View
          style={[
            styles.amountBox,
            {
              backgroundColor: colors.surfaceSubtle,
              borderColor: colors.borderDefault,
            },
          ]}
        >
          <VText variant="labelMedium" color="textMuted" align="center">
            {isBalancePayment
              ? "Balance Amount Payable"
              : isFullPayment
              ? "Full Booking Amount Payable"
              : "Advance Amount Payable"}
          </VText>
          <VText variant="displayHero" color="brandPrimary" align="center" style={styles.amountText}>
            {formatCurrency(displayAmount)}
          </VText>
          {amountChanged && (
            <VText variant="caption" color="statusAlert" align="center">
              {pick(
                "राशि बदल गई है — कृपया अद्यतन राशि देखें और पुनः भुगतान करें।",
                "Amount updated — please review and pay again."
              )}
            </VText>
          )}
          <VText variant="caption" color="textMuted" align="center">
            {pick("पंडित जी के साथ आपका पावन अनुष्ठान सुरक्षित करता है", "Secures your sacred ritual with Pandit Ji")}
          </VText>
        </View>

        {/* 50% RBI Escrow Model Guarantee Badge */}
        <View style={{ width: "100%", marginBottom: spacing.md }}>
          <EscrowBadge
            status="payment_pending"
            amountInr={displayAmount}
            message={pick(
              "50% एस्क्रो सुरक्षा: पूर्णाहूति के उपरांत ही दक्षिणा पंडित जी को अंतरित होगी।",
              "50% RBI Escrow Model: Funds held safely until Vedic Purnahuti verification."
            )}
          />
        </View>

        {/* Cancellation & Refund Policy Guarantee Notice */}
        <VCard
          variant="subtle"
          style={[
            styles.policyCard,
            {
              backgroundColor: colors.surfaceSubtle,
              borderColor: colors.borderDefault,
            },
          ]}
        >
          <VText variant="caption" color="textMuted">
            {pick(
              "100% धनवापसी गारंटी: अनुष्ठान से 48 घंटे पूर्व निःशुल्क रद्दीकरण। पंडित जी की आकस्मिक अनुपस्थिति पर 100% वापसी।",
              "100% Refund Policy: Full refund if cancelled > 48h prior. 100% customer refund on Pandit emergency."
            )}
          </VText>
        </VCard>

        {/* Status Indicator */}
        <View style={styles.statusSection}>
          {status === "idle" && (
            <VText variant="bodyMedium" color="textMuted" align="center">
              Tap below to pay securely via Razorpay (UPI, Netbanking, Cards).
            </VText>
          )}

          {status === "creating_order" && (
            <View style={styles.statusRow}>
              <ActivityIndicator size="small" color={colors.brandPrimary} />
              <VText variant="bodyMedium" color="textMuted">
                Generating secure gateway order...
              </VText>
            </View>
          )}

          {status === "processing_payment" && (
            <View style={styles.statusRow}>
              <ActivityIndicator size="small" color={colors.brandPrimary} />
              <VText variant="bodyMedium" color="textMuted">
                Completing checkout...
              </VText>
            </View>
          )}

          {status === "polling_confirmation" && (
            <View style={styles.pollingBox}>
              <ActivityIndicator size="small" color={colors.brandPrimary} />
              <VText variant="titleMedium" align="center" style={styles.pollingTitle}>
                Waiting for Banking Webhook Confirmation...
              </VText>
              <VText variant="caption" color="textMuted" align="center">
                {isBalancePayment
                  ? pick(
                      "बैंक भुगतान की पुष्टि कर रहा है। इसमें कुछ सेकंड लग सकते हैं — कृपया यह स्क्रीन खुली रखें।",
                      "The bank is confirming your payment. This usually takes a few seconds — please keep this screen open."
                    )
                  : "The bank is confirming your payment. Your booking will update automatically once it does."}
              </VText>
            </View>
          )}

          {status === "confirmation_unverified" && (
            <View style={styles.pollingBox}>
              <VText variant="titleMedium" align="center" style={styles.pollingTitle} testID="payment-unverified-title">
                {pick("भुगतान की पुष्टि अभी नहीं हुई", "Payment Not Confirmed Yet")}
              </VText>
              <VText variant="caption" color="textMuted" align="center">
                {isBalancePayment
                  ? pick(
                      "हम अभी इस भुगतान की पुष्टि नहीं कर सके। कृपया दोबारा भुगतान न करें — पहले अपनी बुकिंग में स्थिति जाँचें, और शेष राशि दिखने पर ही पुनः प्रयास करें।",
                      "We could not verify this payment's status yet. Please do not pay again — open your booking and check the balance payment status first."
                    )
                  : pick(
                      "बैंक ने अभी पुष्टि नहीं की है। पुष्टि होते ही बुकिंग स्वतः अद्यतन हो जाएगी।",
                      "The bank has not confirmed this payment yet. Your booking will update automatically once it does."
                    )}
              </VText>
              {isBalancePayment && error ? (
                <VText
                  variant="caption"
                  color="textMuted"
                  align="center"
                  style={styles.errorText}
                  testID="payment-unverified-detail"
                >
                  {error}
                </VText>
              ) : null}
              {isBalancePayment ? (
                <VText variant="caption" color="textMuted" align="center" style={styles.errorText}>
                  {pick(
                    "यदि आपको लगता है कि राशि कट गई है, तो कृपया बुकिंग संदर्भ के साथ सहायता से संपर्क करें।",
                    "If you believe money was taken, please contact support with your booking reference — we will verify it against the payment provider."
                  )}
                </VText>
              ) : null}
            </View>
          )}

          {status === "refund_pending" && (
            <VCard
              variant="outlined"
              style={[
                styles.errorBox,
                {
                  backgroundColor: colors.warningBg,
                  borderColor: colors.warningFg,
                },
              ]}
            >
              <VText variant="titleSmall" color="warningFg" align="center" testID="payment-refund-pending-title">
                {pick("भुगतान प्राप्त, राशि लौटाई जा रही है", "Payment Received — Refund In Progress")}
              </VText>
              <VText variant="caption" color="textMuted" align="center" style={styles.errorText}>
                {pick(
                  "यह भुगतान प्राप्त हुआ परंतु इस बुकिंग में लागू नहीं हो सका। राशि वापस करने की प्रक्रिया चल रही है — कृपया दोबारा भुगतान न करें।",
                  `This payment${
                    capturedAmount != null ? ` of ${formatCurrency(capturedAmount)}` : ""
                  } was received but could not be applied to this booking. A refund is being processed — please do not pay again. Check your booking for the updated balance.`
                )}
              </VText>
            </VCard>
          )}

          {status === "refunded" && (
            <VCard
              variant="outlined"
              style={[
                styles.errorBox,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.borderDefault,
                },
              ]}
            >
              <VText variant="titleSmall" color="textPrimary" align="center" testID="payment-refunded-title">
                {pick("भुगतान प्राप्त, राशि लौटा दी गई", "Payment Received — Refund Completed")}
              </VText>
              <VText variant="caption" color="textMuted" align="center" style={styles.errorText}>
                {pick(
                  "यह भुगतान प्राप्त हुआ परंतु इस बुकिंग में लागू नहीं हो सका और पूरी राशि वापस कर दी गई है। कृपया अपनी बुकिंग में अद्यतन शेष राशि देखें।",
                  `This payment${
                    capturedAmount != null ? ` of ${formatCurrency(capturedAmount)}` : ""
                  } was received but could not be applied to this booking, and it has been refunded. Please check your booking for the updated balance.`
                )}
              </VText>
            </VCard>
          )}

          {status === "failed" && error && (
            <VCard
              variant="outlined"
              style={[
                styles.errorBox,
                {
                  backgroundColor: colors.errorBg,
                  borderColor: colors.statusAlert,
                },
              ]}
            >
              <VText variant="titleSmall" color="error" align="center" testID="payment-error-title">
                {notApplied
                  ? // Neutral: no captured charge is recorded for this closed order yet, but a late
                    // bank confirmation (and its automatic refund) can still arrive.
                    "No Payment Recorded Yet"
                  : expired
                  ? "Payment Window Expired"
                  : amountChanged
                  ? "Payable Amount Changed"
                  : inProgress
                  ? "Payment Order Being Prepared"
                  : "Payment Notice"}
              </VText>
              <VText variant="caption" color="textMuted" align="center" style={styles.errorText}>
                {error}
              </VText>
              {amountChanged && (
                <VText variant="bodyMedium" color="textPrimary" align="center" style={styles.errorText}>
                  {payableAmount != null
                    ? `Updated payable amount: ${formatCurrency(payableAmount)}`
                    : "Please reopen this booking to refresh the payable amount."}
                </VText>
              )}
              {(amountChanged || inProgress) && (
                <VText variant="caption" color="textMuted" align="center" style={styles.errorText}>
                  {amountChanged
                    ? pick(
                        "कोई राशि स्वतः नहीं कटी है। कृपया जाँच करें और पुनः भुगतान करें।",
                        "Nothing has been charged. Review the amount and tap Pay again to continue."
                      )
                    : pick(
                        "कृपया कुछ क्षण प्रतीक्षा करें और पुनः भुगतान करें।",
                        "Please wait a moment, then tap Pay again."
                      )}
                </VText>
              )}
            </VCard>
          )}
        </View>

        {/* Action Buttons */}
        <View style={styles.actions}>
          {(status === "idle" || status === "failed") && !expired && !notApplied ? (
            <VButton
              title={`Pay ${formatCurrency(displayAmount)} with Razorpay`}
              label={`Pay ${formatCurrency(displayAmount)} with Razorpay`}
              variant="primary"
              size="lg"
              onPress={() => startPayment()}
              fullWidth
              style={{ minHeight: 48 }}
            />
          ) : null}

          {expired || (notApplied && status === "failed") ? (
            <VButton
              title="Go Back"
              label="Go Back"
              variant="secondary"
              size="md"
              onPress={() => navigation.goBack()}
              fullWidth
              style={{ minHeight: 48 }}
              testID="payment-expired-go-back"
            />
          ) : null}

          {status === "confirmation_unverified" ||
          status === "refund_pending" ||
          status === "refunded" ? (
            <VButton
              title="View Booking Details"
              label="View Booking Details"
              variant="primary"
              size="md"
              onPress={() => navigation.replace("BookingDetail", { bookingId })}
              fullWidth
              style={{ minHeight: 48 }}
              testID="payment-unverified-view-booking"
            />
          ) : null}

          {status === "polling_confirmation" ||
          status === "confirmation_unverified" ||
          status === "refund_pending" ? (
            <VButton
              title="Check Confirmation Status"
              label="Check Confirmation Status"
              variant="secondary"
              size="md"
              onPress={() => checkConfirmationManually()}
              fullWidth
              style={{ minHeight: 48 }}
            />
          ) : null}
        </View>
      </VCard>
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  mainCard: {
    marginVertical: 16,
    padding: 20,
    alignItems: "center",
  },
  omIcon: {
    marginBottom: 8,
  },
  pujaTitle: {
    marginBottom: 4,
  },
  panditSubtitle: {
    marginBottom: 4,
  },
  bookingNumber: {
    marginBottom: 20,
  },
  amountBox: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    width: "100%",
    marginBottom: 16,
  },
  amountText: {
    marginVertical: 8,
  },
  policyCard: {
    width: "100%",
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 16,
  },
  statusSection: {
    width: "100%",
    minHeight: 60,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 20,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  pollingBox: {
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
  },
  pollingTitle: {
    marginTop: 8,
  },
  errorBox: {
    borderRadius: 8,
    padding: 16,
    width: "100%",
    alignItems: "center",
    borderWidth: 1,
  },
  errorText: {
    marginTop: 4,
  },
  actions: {
    width: "100%",
    gap: 12,
  },
});
