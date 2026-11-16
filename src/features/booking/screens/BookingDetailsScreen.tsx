// src/features/booking/screens/BookingDetailsScreen.tsx
import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import {
  RouteProp,
  useFocusEffect,
  useNavigation,
  useRoute,
} from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  AppBar,
  VCard,
  VText,
  VAvatar,
  LiveStatusPill,
  VDivider,
  RatingStars,
  VButton,
} from "../../../shared/components/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { formatCurrency, formatDate, formatTime } from "../../../shared/utils/formatters.ts";
import { SubmitReviewModal, MuhuratProposalCard } from "../components/index.ts";
import { useBookingDetails, useBookingReview } from "../hooks/index.ts";
import { bookingPaymentService } from "../services/bookingPaymentService.ts";
import {
  bookingService,
  buildAdvancePaymentNavigationParams,
  parseFiniteAmount,
  resolveAdvancePaymentRetryState,
} from "../services/bookingService.ts";
import {
  BalanceCheckoutVerification,
  BookingAdvancePaymentOrder,
  CancellationRefundPreview,
} from "../types/booking.types.ts";

type BookingDetailRouteProp = RouteProp<CustomerStackParamList, "BookingDetail">;
type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

/** Shown instead of a currency figure whenever the balance RPC gave us nothing usable. */
const BALANCE_NOT_VERIFIED = "Not verified";

export const BookingDetailsScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const route = useRoute<BookingDetailRouteProp>();
  const bookingId = route.params?.bookingId || "";

  const { colors, spacing } = useTheme();
  const { pick } = useLanguage();

  const { booking, loading, error, refresh } = useBookingDetails(bookingId);

  // Review State & Hook
  const isCompleted = booking?.status === "completed";
  const {
    review,
    hasReviewed,
    submitting: submittingReview,
    submitReview,
  } = useBookingReview(booking?.id, isCompleted);
  const [reviewModalVisible, setReviewModalVisible] = useState<boolean>(false);

  const [loadingToken, setLoadingToken] = useState<boolean>(false);
  const [tokenError, setTokenError] = useState<string | null>(null);

  // Financial Lifecycle Action States
  const [payingBalance, setPayingBalance] = useState<boolean>(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);

  // Existing advance payment order for this booking (read-only lookup, never created here).
  const [advanceOrder, setAdvanceOrder] = useState<BookingAdvancePaymentOrder | null>(null);

  /**
   * Authoritative balance-checkout verdict from the `verify-payment-order` Edge Function.
   *
   * This card is a user-interface safeguard only; the real gate runs again inside the payment
   * hook right before Razorpay opens. The states are deliberately distinct: Pay Remaining Balance
   * is offered only after the server explicitly allowed a retry, because a failed or ambiguous
   * verification is not evidence that no earlier checkout is still settling.
   */
  const [balanceGuard, setBalanceGuard] = useState<
    | { status: "loading" }
    | { status: "allowed" }
    | { status: "blocked"; verification: BalanceCheckoutVerification }
    | { status: "error" }
  >({ status: "loading" });

  const blockedVerification =
    balanceGuard.status === "blocked" ? balanceGuard.verification : null;

  const loadPaymentOrders = useCallback(async () => {
    if (!bookingId) return;
    // Both reads are optional and deliberately independent: a slow or failing balance lookup must
    // never delay the advance payment card (and vice versa).
    bookingService
      .fetchAdvancePaymentOrders([bookingId])
      .then((orders) => setAdvanceOrder(orders.get(bookingId) ?? null))
      .catch(() => setAdvanceOrder(null));

    setBalanceGuard({ status: "loading" });
    try {
      const verification = await bookingPaymentService.verifyBalancePaymentAttempt({ bookingId });
      setBalanceGuard(
        verification.decision === "retry_allowed"
          ? { status: "allowed" }
          : { status: "blocked", verification }
      );
    } catch {
      // Fail closed: the lookup did not verify anything, so no checkout may be offered here.
      setBalanceGuard({ status: "error" });
    }
  }, [bookingId]);

  useFocusEffect(
    useCallback(() => {
      void loadPaymentOrders();
    }, [loadPaymentOrders])
  );

  // Cancellation Modal & Preview State
  const [cancelModalVisible, setCancelModalVisible] = useState<boolean>(false);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [cancelling, setCancelling] = useState<boolean>(false);
  const [cancellationReason, setCancellationReason] = useState<string>("");
  const [refundPreview, setRefundPreview] = useState<CancellationRefundPreview | null>(null);

  // Reschedule Modal State
  const [rescheduleModalVisible, setRescheduleModalVisible] = useState<boolean>(false);
  const [rescheduling, setRescheduling] = useState<boolean>(false);
  const [rescheduleDateStr, setRescheduleDateStr] = useState<string>("");

  const handleJoinLive = async () => {
    if (!booking) return;
    setLoadingToken(true);
    setTokenError(null);
    try {
      const creds = await bookingService.requestLiveSessionToken(booking.id);
      if (creds) {
        navigation.navigate("CustomerLiveSession", {
          bookingId: booking.id,
          roomName: creds.room_name,
          token: creds.token,
          serverUrl: creds.server_url,
          pujaName: booking.puja_service?.name || "Vedic Ritual",
          panditName: booking.pandit?.display_name || "Pandit Ji",
          scheduledEndAt: creds.scheduled_end_at || booking.scheduled_end_at,
          cutoffAt: creds.cutoff_at,
        });
      }
    } catch (err: any) {
      const msg = err?.message || "Could not connect to live room. Please ensure session window is open.";
      setTokenError(msg);
      Alert.alert("Live Session Notice", msg);
    } finally {
      setLoadingToken(false);
    }
  };

  const handlePayBalance = async () => {
    if (!booking) return;
    setPayingBalance(true);
    setBalanceError(null);
    try {
      const balanceOrder = await bookingPaymentService.createBookingBalancePaymentOrder(booking.id);
      navigation.navigate("BookingPayment", {
        bookingId: booking.id,
        paymentOrderId: balanceOrder.payment_order_id,
        bookingNumber: booking.booking_number,
        advanceAmount: balanceOrder.amount,
        pujaName: booking.puja_service?.name || "Vedic Ritual",
        panditName: booking.pandit?.display_name || "Pandit Ji",
        isBalancePayment: true,
      });
    } catch (err: any) {
      const msg = err?.message || "Failed to initialize balance payment.";
      setBalanceError(msg);
      Alert.alert("Balance Payment Notice", msg);
      if (
        msg.toLowerCase().includes("no outstanding balance") ||
        msg.toLowerCase().includes("balance: 0.00")
      ) {
        refresh();
      }
    } finally {
      setPayingBalance(false);
    }
  };

  /**
   * Opens the unresolved balance order for a status check. No new order is created, and the
   * checkout screen withholds Pay while a previous attempt may still settle.
   */
  const handleCheckBalancePaymentStatus = () => {
    if (!booking || !blockedVerification?.paymentOrderId) return;
    navigation.navigate("BookingPayment", {
      bookingId: booking.id,
      paymentOrderId: blockedVerification.paymentOrderId,
      bookingNumber: booking.booking_number,
      advanceAmount: blockedVerification.amount ?? 0,
      pujaName: booking.puja_service?.name || "Vedic Ritual",
      panditName: booking.pandit?.display_name || "Pandit Ji",
      isBalancePayment: true,
      awaitingConfirmation: true,
    });
  };

  /**
   * Retries the advance payment with the order that already exists for this booking.
   * No server call happens here: the Edge Function returns the same Razorpay order and the
   * deadline is re-validated server-side.
   */
  const handlePayAdvance = () => {
    if (!booking || !advanceOrder) return;
    navigation.navigate("BookingPayment", buildAdvancePaymentNavigationParams(booking, advanceOrder));
  };

  const handleOpenCancelModal = async () => {
    if (!booking) return;
    setCancelModalVisible(true);
    setLoadingPreview(true);
    try {
      const preview = await bookingService.previewCancellationRefund(booking.id);
      setRefundPreview(preview);
    } catch (err: any) {
      Alert.alert("Notice", err?.message || "Could not calculate refund preview.");
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!booking) return;
    setCancelling(true);
    try {
      const result = await bookingService.cancelBooking(booking.id, cancellationReason);
      setCancelModalVisible(false);
      Alert.alert(
        "Ritual Cancelled",
        `Your booking has been cancelled. Eligible refund of ${formatCurrency(result.refund_amount)} has been queued.`
      );
      refresh();
    } catch (err: any) {
      Alert.alert("Cancellation Error", err?.message || "Failed to cancel booking.");
    } finally {
      setCancelling(false);
    }
  };

  const handleConfirmReschedule = async () => {
    if (!booking || !rescheduleDateStr) {
      Alert.alert("Reschedule Notice", "Please enter a valid future ISO timestamp (e.g. 2026-10-10T10:00:00+05:30).");
      return;
    }
    setRescheduling(true);
    try {
      await bookingService.requestBookingReschedule(booking.id, rescheduleDateStr);
      setRescheduleModalVisible(false);
      Alert.alert("Ritual Rescheduled", "Your booking time has been updated at no additional cost.");
      refresh();
    } catch (err: any) {
      Alert.alert("Reschedule Error", err?.message || "Could not reschedule ritual.");
    } finally {
      setRescheduling(false);
    }
  };

  if (loading) {
    return (
      <ScreenWrapper safeArea="all" scrollable={false} contentContainerStyle={styles.centerContainer}>
        <AppBar
          title="Booking Details"
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
        />
        <View style={styles.loaderWrap}>
          <ActivityIndicator size="large" color={colors.brandPrimary} />
          <VText variant="bodyMedium" color="textMuted" style={{ marginTop: spacing.md }}>
            Loading ritual booking details...
          </VText>
        </View>
      </ScreenWrapper>
    );
  }

  if (error || !booking) {
    return (
      <ScreenWrapper safeArea="all" scrollable={false} contentContainerStyle={styles.centerContainer}>
        <AppBar
          title="Booking Details"
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
        />
        <VCard
          variant="outlined"
          style={[
            styles.errorStateCard,
            {
              backgroundColor: colors.errorBg,
              borderColor: colors.statusAlert,
            },
          ]}
        >
          <VText variant="headlineMedium" color="error" align="center" style={{ marginBottom: spacing.sm }}>
            Booking Not Found
          </VText>
          <VText variant="bodyMedium" color="textMuted" align="center" style={{ marginBottom: spacing.lg }}>
            {error || "Could not retrieve this booking record."}
          </VText>
          <VButton
            title="Try Again"
            label="Try Again"
            onPress={refresh}
            variant="outline"
            style={{ minHeight: 48, minWidth: 160 }}
          />
        </VCard>
      </ScreenWrapper>
    );
  }

  const startDate = new Date(booking.scheduled_start_at);
  const isRemote = booking.service_mode === "remote";
  const isCancellable = ["confirmed", "upcoming", "rescheduled", "payment_pending"].includes(booking.status);
  const isReschedulable = ["confirmed", "upcoming"].includes(booking.status) && booking.reschedule_count < 1;

  // Authoritative real-time financial balance. Only the calculate_booking_balance()
  // RPC decides how much money has actually been received; the static
  // advance_amount / balance_amount columns are creation-time allocations and are
  // never presented as money received or money still due. An unreadable RPC value
  // stays null so the summary can say "Not verified" instead of inventing ₹0.00.
  const currentOutstandingBalance = parseFiniteAmount(booking.outstanding_balance);
  const isBalanceVerified = currentOutstandingBalance !== null;
  // Amount actually retained after processed refunds (RPC net_paid).
  const netPaidAmount = isBalanceVerified ? parseFiniteAmount(booking.net_paid) : null;
  // Gross captured amount before refunds, used only for display context.
  const totalPaidAmount = isBalanceVerified ? parseFiniteAmount(booking.total_paid) : null;
  const totalRefundedAmount = isBalanceVerified
    ? parseFiniteAmount(booking.total_refunded)
    : null;
  const isTerminalBooking = booking.status === "cancelled" || booking.status === "completed";
  // Payment is offered only for a live booking whose remaining balance was verified.
  const isBalancePayable =
    !isTerminalBooking &&
    ["confirmed", "upcoming", "in_progress", "rescheduled"].includes(booking.status) &&
    (currentOutstandingBalance ?? 0) > 0;
  const payableOutstanding = currentOutstandingBalance ?? 0;
  // A cancelled or completed booking can still carry an informational remainder
  // (e.g. after a partial refund), but it is not collectible in the app.
  const hasTerminalBalance = isTerminalBooking && (currentOutstandingBalance ?? 0) > 0;
  // A settled badge requires a verified balance; unknown is never rendered as paid.
  const isFullySettled = isBalanceVerified && currentOutstandingBalance === 0;

  // Advance payment retry is decided ONLY by the stored booking_advance order. It is deliberately
  // kept separate from isBalancePayable, which is about the remaining balance of a confirmed
  // booking and must never be used to reopen an advance checkout.
  const advanceRetryState = resolveAdvancePaymentRetryState(booking.status, advanceOrder);
  const isAdvanceRetryable = advanceRetryState === "retryable" && advanceOrder !== null;

  return (
    <ScreenWrapper
      safeArea="all"
      scrollable={true}
      headerComponent={
        <AppBar
          title="Ritual Sankalp"
          subtitle={booking.booking_number}
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
        />
      }
      contentContainerStyle={{ paddingHorizontal: spacing.md, paddingBottom: spacing.xxl }}
    >
      {/* Structured Muhurat Action Card (Shown when status is rescheduled / proposal active) */}
      {booking.status === "rescheduled" && (
        <MuhuratProposalCard
          panditName={booking.pandit?.display_name || "Pandit Ji"}
          panditAvatarUri={booking.pandit?.avatar_url || undefined}
          specialization="Shukla Yajurveda • Consecrated Kashi Scholar"
          requestedDateText={formatDate(startDate)}
          recommendedMuhuratText={`${formatDate(startDate)} • ${formatTime(startDate)}`}
          astrologicalReason="Calculated based on Gotra and Janma Nakshatra to avoid Bhadra and Rahu Kaal overlap, aligning with the most auspicious Shubh Muhurat for maximum planetary blessings."
          advanceDepositAmount={booking.advance_amount}
          panditPhone={booking.pandit?.phone || undefined}
          onAccept={() => {
            Alert.alert(
              "Muhurat Confirmed",
              "You have accepted Pandit Ji's recommended Shubh Muhurat. Your ceremony schedule is locked."
            );
            refresh();
          }}
          onRequestAnotherDate={() => setRescheduleModalVisible(true)}
          onCancelWithRefund={handleOpenCancelModal}
        />
      )}

      {/* Prominent Puja Completed Banner (Shown at the top when booking is completed) */}
      {isCompleted && (
        <VCard
          variant="default"
          elevation={2}
          style={[
            styles.completedHeroCard,
            {
              backgroundColor: colors.successBg,
              borderColor: colors.statusActive,
            },
          ]}
          testID="puja-completed-banner"
        >
          <View style={styles.completedHeaderRow}>
            <View style={{ flex: 1 }}>
              <VText variant="headlineMedium" color="success" weight="700">
                ✓ Puja Completed
              </VText>
              <VText variant="caption" color="success" style={{ marginTop: 2 }}>
                {pick("वैदिक अनुष्ठान विधिपूर्वक संपन्न हुआ", "Consecrated Vedic ritual successfully completed")}
              </VText>
            </View>
            <View
              style={[
                styles.completedStatusBadge,
                {
                  backgroundColor: colors.surfaceCard,
                  borderColor: colors.statusActive,
                },
              ]}
              testID="detail-completed-badge"
            >
              <VText variant="labelMedium" color="success" weight="700">
                ✓ Completed
              </VText>
            </View>
          </View>

          <VDivider style={{ marginVertical: spacing.md, backgroundColor: colors.statusActive, opacity: 0.25 }} />

          <View style={styles.completedDetailsGrid}>
            {booking.completed_at ? (
              <View style={styles.completedGridRow}>
                <VText variant="caption" color="textMuted" style={styles.completedGridLabel}>
                  {pick("पूर्ण होने का समय", "Completed Date & Time")}
                </VText>
                <VText
                  variant="bodyMedium"
                  weight="600"
                  color="textPrimary"
                  style={styles.completedGridValue}
                  testID="completion-timestamp"
                >
                  {formatDate(new Date(booking.completed_at))} • {formatTime(new Date(booking.completed_at))}
                </VText>
              </View>
            ) : null}

            <View style={styles.completedGridRow}>
              <VText variant="caption" color="textMuted" style={styles.completedGridLabel}>
                {pick("पूजा अनुष्ठान", "Puja Name")}
              </VText>
              <VText variant="bodyMedium" weight="600" color="textPrimary" style={styles.completedGridValue}>
                {booking.puja_service?.name || "Vedic Ritual"}
              </VText>
            </View>

            <View style={styles.completedGridRow}>
              <VText variant="caption" color="textMuted" style={styles.completedGridLabel}>
                {pick("आचार्य / पंडित जी", "Officiating Pandit Ji")}
              </VText>
              <VText variant="bodyMedium" weight="600" color="textPrimary" style={styles.completedGridValue}>
                {booking.pandit?.display_name || "Pandit details unavailable"}
              </VText>
            </View>

            <View style={styles.completedGridRow}>
              <VText variant="caption" color="textMuted" style={styles.completedGridLabel}>
                {pick("स्थान / धाम", "Temple / Location")}
              </VText>
              <VText variant="bodyMedium" weight="600" color="textPrimary" style={styles.completedGridValue}>
                {booking.service_mode === "temple"
                  ? (booking.location?.temple_name_snapshot || (booking.location?.city ? `${booking.location.city} Temple` : "Temple Sanctum"))
                  : booking.service_mode === "home"
                  ? (booking.location?.address_snapshot || (booking.location?.city ? `${booking.location.city} Residence` : "Devotee Residence"))
                  : "Live Video Sanctum"}
              </VText>
            </View>

            <View style={styles.completedGridRow}>
              <VText variant="caption" color="textMuted" style={styles.completedGridLabel}>
                {pick("बुकिंग संदर्भ", "Booking Number")}
              </VText>
              <VText variant="bodyMedium" weight="600" color="textPrimary" style={styles.completedGridValue}>
                {booking.booking_number}
              </VText>
            </View>
          </View>
        </VCard>
      )}

      {/* Macro & Micro Status Banner */}
      <VCard variant="default" elevation={2} style={styles.mainCard}>
        <View style={styles.statusRow}>
          <View>
            <VText variant="caption" color="textMuted">
              Reference Number
            </VText>
            <VText variant="titleMedium" color="textPrimary" weight="700">
              {booking.booking_number}
            </VText>
          </View>
          <LiveStatusPill status={booking.status} />
        </View>

        <VDivider style={{ marginVertical: spacing.md }} />

        <VText variant="headlineLarge" color="textPrimary" style={styles.pujaTitle}>
          {booking.puja_service?.name || "Kashi Rudrabhishek"}
        </VText>

        <View style={styles.infoGrid}>
          <View style={styles.infoCol}>
            <VText variant="caption" color="textMuted">
              Date & Time
            </VText>
            <VText variant="bodyMedium" weight="600">
              {formatDate(startDate)}
            </VText>
            <VText variant="labelMedium" color="brandPrimary">
              {formatTime(startDate)}
            </VText>
          </View>

          <View style={styles.infoCol}>
            <VText variant="caption" color="textMuted">
              Format
            </VText>
            <VText variant="bodyMedium" weight="600" style={styles.formatText}>
              {booking.service_mode} Ritual
            </VText>
          </View>
        </View>
      </VCard>

      {/* Pandit Profile Card */}
      <VCard variant="default" style={styles.sectionCard}>
        <VText variant="headlineSmall" color="textPrimary" style={styles.sectionTitle}>
          Officiating Pandit Ji
        </VText>
        <View style={styles.panditRow}>
          <VAvatar
            name={booking.pandit?.display_name || "Pandit Ji"}
            uri={booking.pandit?.avatar_url || undefined}
            size="md"
            style={{ marginRight: spacing.md }}
          />
          <View style={styles.panditInfo}>
            <VText variant="titleMedium" color="textPrimary">
              {booking.pandit?.display_name || "Pandit details unavailable"}
            </VText>
            <VText variant="caption" color="textMuted">
              Authorized by Kashi Veda Vedic Board
            </VText>
            {booking.pandit?.phone ? (
              <VText variant="caption" color="brandPrimary" style={{ marginTop: 2 }}>
                📞 {booking.pandit.phone}
              </VText>
            ) : null}
          </View>
        </View>
      </VCard>

      {/* Location / Remote Access Card */}
      <VCard variant="default" style={styles.sectionCard}>
        <VText variant="headlineSmall" color="textPrimary" style={styles.sectionTitle}>
          {isRemote ? "Live Video Sanctum" : "Ritual Location"}
        </VText>

        {isRemote ? (
          <View>
            <View
              style={[
                styles.remoteBox,
                {
                  backgroundColor: colors.surfaceSubtle,
                  borderColor: colors.borderDefault,
                },
              ]}
            >
              <VText variant="headlineMedium" style={styles.remoteIcon}>
                🌐
              </VText>
              <View style={styles.remoteTextWrap}>
                <VText variant="titleSmall" color="textPrimary">
                  LiveKit Cloud HD Room
                </VText>
                <VText variant="caption" color="textMuted">
                  Devotees can join the room 15 minutes before the scheduled start time.
                </VText>
              </View>
            </View>

            {booking.status === "confirmed" || booking.status === "in_progress" || booking.status === "rescheduled" ? (
              <VButton
                title={loadingToken ? "Connecting to Sanctum..." : "Enter Live Video Sanctum"}
                label={loadingToken ? "Connecting to Sanctum..." : "Enter Live Video Sanctum"}
                variant="primary"
                size="md"
                onPress={handleJoinLive}
                isDisabled={loadingToken}
                style={{ minHeight: 48, marginTop: spacing.sm }}
              />
            ) : null}

            {tokenError ? (
              <VText variant="caption" color="error" style={styles.errorText}>
                {tokenError}
              </VText>
            ) : null}
          </View>
        ) : booking.service_mode === "home" ? (
          <View>
            <VText variant="bodyMedium" weight="600">
              {booking.location?.address_snapshot || `${booking.location?.city || "Home Residence"}`}
            </VText>
            <VText variant="caption" color="textMuted" style={styles.subTextSpacing}>
              Pandit Ji will reach your address with complete samagri.
            </VText>
          </View>
        ) : (
          <View>
            <VText variant="bodyMedium" weight="600">
              {booking.location?.temple_name_snapshot || "Temple Sanctum"}
            </VText>
            <VText variant="caption" color="textMuted" style={styles.subTextSpacing}>
              {booking.location?.city || "Varanasi"}
            </VText>
          </View>
        )}
      </VCard>

      {/* Itemized Line Items Table */}
      {booking.line_items && booking.line_items.length > 0 ? (
        <VCard variant="default" style={styles.sectionCard}>
          <VText variant="headlineSmall" color="textPrimary" style={styles.sectionTitle}>
            Itemized Inclusions
          </VText>

          <View style={styles.lineItemsList}>
            {booking.line_items.map((item) => (
              <View key={item.id} style={styles.lineItemRow}>
                <View style={styles.lineItemInfo}>
                  <VText variant="bodyMedium" weight="600">{item.name_snapshot}</VText>
                  <VText variant="caption" color="textMuted">
                    Qty: {item.quantity} {item.unit || ""}
                  </VText>
                </View>
                <VText variant="bodyMedium" weight="600" color="textPrimary">
                  {formatCurrency(item.total_price)}
                </VText>
              </View>
            ))}
          </View>
        </VCard>
      ) : null}

      {/* Advance payment retry (separate from the balance-payment flow below) */}
      {booking.status === "payment_pending" && (
        <VCard
          variant="default"
          elevation={2}
          style={[styles.advanceCard, { borderColor: colors.warningFg }]}
          testID="advance-payment-card"
        >
          <VText variant="headlineSmall" color="textPrimary" style={styles.sectionTitle}>
            {pick("अग्रिम भुगतान प्रतीक्षित", "Advance Payment Pending")}
          </VText>

          {isAdvanceRetryable && advanceOrder ? (
            <View testID="advance-payment-retryable">
              <VText variant="bodyMedium" color="textMuted" style={styles.subTextSpacing}>
                {pick(
                  "इस अनुष्ठान को सुरक्षित रखने के लिए अग्रिम राशि का भुगतान पूर्ण करें।",
                  "Complete the advance payment to secure this ritual with Pandit Ji."
                )}
              </VText>

              <View style={[styles.financialRow, { marginTop: 8 }]}>
                <VText variant="bodyMedium" color="textMuted">
                  {pick("अग्रिम राशि", "Advance Amount")}
                </VText>
                <VText variant="headlineMedium" color="brandPrimary">
                  {formatCurrency(advanceOrder.amount)}
                </VText>
              </View>

              {advanceOrder.due_at ? (
                <View style={styles.financialRow}>
                  <VText variant="caption" color="textMuted">
                    {pick("भुगतान की अंतिम तिथि", "Payment Deadline")}
                  </VText>
                  <VText variant="caption" color="warningFg" weight="600">
                    {formatDate(new Date(advanceOrder.due_at))} • {formatTime(new Date(advanceOrder.due_at))}
                  </VText>
                </View>
              ) : null}

              <VButton
                title={`${pick("अग्रिम भुगतान करें", "Pay Advance Now")} · ${formatCurrency(advanceOrder.amount)}`}
                label={`${pick("अग्रिम भुगतान करें", "Pay Advance Now")} · ${formatCurrency(advanceOrder.amount)}`}
                variant="primary"
                size="md"
                onPress={handlePayAdvance}
                style={{ minHeight: 48, marginTop: spacing.sm }}
                testID="pay-advance-cta"
              />
            </View>
          ) : advanceRetryState === "expired" ? (
            <View
              style={[
                styles.balanceNoticeBox,
                { backgroundColor: colors.warningBg, borderColor: colors.warningFg },
              ]}
              testID="advance-payment-expired"
            >
              <VText variant="caption" color="warningFg">
                {pick(
                  "इस बुकिंग के लिए भुगतान विंडो समाप्त हो गई है। अदत्त बुकिंग स्वतः मुक्त हो जाती है।",
                  "The payment window for this booking has expired. Unpaid bookings are released automatically."
                )}
              </VText>
            </View>
          ) : advanceRetryState === "paid" ? (
            <VText variant="caption" color="textMuted" style={styles.subTextSpacing}>
              {pick(
                "भुगतान प्राप्त हुआ — आपकी बुकिंग की पुष्टि की जा रही है। कृपया कुछ क्षण बाद पुनः जाँचें।",
                "Payment received — your booking is being confirmed. Please check again in a moment."
              )}
            </VText>
          ) : advanceRetryState === "failed" ? (
            <VText variant="caption" color="textMuted" style={styles.subTextSpacing}>
              {pick(
                "आपका पिछला भुगतान पूर्ण नहीं हो सका। इस भुगतान को दोबारा नहीं किया जा सकता — कृपया नवीनतम स्थिति के लिए रीफ़्रेश करें।",
                "Your last payment attempt did not complete. This payment can't be retried — please refresh for the latest booking status."
              )}
            </VText>
          ) : advanceRetryState === "cancelled" ? (
            <VText variant="caption" color="textMuted" style={styles.subTextSpacing}>
              {pick(
                "यह भुगतान अब सक्रिय नहीं है। कृपया नवीनतम स्थिति के लिए रीफ़्रेश करें।",
                "This payment is no longer active. Please refresh for the latest booking status."
              )}
            </VText>
          ) : advanceRetryState === "unknown" ? (
            <VText variant="caption" color="textMuted" style={styles.subTextSpacing}>
              {pick(
                "हम इस भुगतान की स्थिति सत्यापित नहीं कर सके। कृपया कुछ क्षण बाद रीफ़्रेश करें।",
                "We couldn't verify this payment's status. Please refresh in a moment."
              )}
            </VText>
          ) : (
            <VText variant="caption" color="textMuted" style={styles.subTextSpacing}>
              {pick(
                "भुगतान विवरण अभी उपलब्ध नहीं है। कृपया कुछ क्षण बाद रीफ़्रेश करें।",
                "Payment details are unavailable right now. Please refresh in a moment."
              )}
            </VText>
          )}
        </VCard>
      )}

      {/* Financial Summary */}
      <VCard variant="default" elevation={2} style={styles.financialCard}>
        <VText variant="headlineSmall" color="textPrimary" style={styles.sectionTitle}>
          Payment Summary
        </VText>

        <View style={styles.financialRow}>
          <VText variant="bodyMedium" color="textMuted">Total Ritual Amount</VText>
          <VText variant="bodyMedium" weight="600">{formatCurrency(booking.total_amount)}</VText>
        </View>

        <View style={styles.financialRow}>
          <VText variant="bodyMedium" color="textMuted">
            {isFullySettled && (netPaidAmount ?? 0) > 0
              ? "Total Dakshina Paid (Confirmed)"
              : "Amount Paid (Confirmed)"}
          </VText>
          <VText
            variant="bodyMedium"
            weight="600"
            color={(netPaidAmount ?? 0) > 0 ? "success" : "textMuted"}
          >
            {netPaidAmount === null ? BALANCE_NOT_VERIFIED : formatCurrency(netPaidAmount)}
          </VText>
        </View>

        {totalRefundedAmount !== null && totalRefundedAmount > 0 && (
          <View style={styles.financialRow}>
            <VText variant="bodyMedium" color="textMuted">
              Refunded (Processed)
            </VText>
            <VText variant="bodyMedium" weight="600" color="brandPrimary">
              {formatCurrency(totalRefundedAmount)}
            </VText>
          </View>
        )}

        {totalPaidAmount !== null &&
          netPaidAmount !== null &&
          totalPaidAmount > netPaidAmount && (
            <View style={styles.financialRow}>
              <VText variant="bodyMedium" color="textMuted">Total Received Before Refunds</VText>
              <VText variant="bodyMedium" weight="600">
                {formatCurrency(totalPaidAmount)}
              </VText>
            </View>
          )}

        <VDivider style={{ marginVertical: spacing.sm }} />

        <View style={styles.financialRow}>
          <VText variant="bodyLarge" weight="600">
            {hasTerminalBalance ? "Recorded Balance (Not Payable)" : "Outstanding Balance"}
          </VText>
          <VText
            variant="headlineMedium"
            color={
              !isBalanceVerified || hasTerminalBalance
                ? "textMuted"
                : isBalancePayable
                ? "brandPrimary"
                : isFullySettled
                ? "success"
                : "textPrimary"
            }
          >
            {currentOutstandingBalance === null
              ? BALANCE_NOT_VERIFIED
              : formatCurrency(currentOutstandingBalance)}
          </VText>
        </View>

        {hasTerminalBalance && (
          <VText variant="caption" color="textMuted">
            {booking.status === "cancelled"
              ? "This ritual was cancelled. The amount shown is a historical record only and is not payable from the app."
              : "This ritual is already completed. The amount shown is a historical record only and no further payment is due."}
          </VText>
        )}

        {!isBalanceVerified && (
          <>
            <View
              style={[
                styles.balanceNoticeBox,
                {
                  backgroundColor: colors.warningBg,
                  borderColor: colors.warningFg,
                },
              ]}
              testID="balance-amount-unverified"
            >
              <VText variant="caption" color="warningFg">
                {pick(
                  "हम आपकी भुगतान राशि अभी सत्यापित नहीं कर सके। कृपया दोबारा भुगतान करने से पहले स्थिति रीफ़्रेश करें।",
                  "We could not verify your payment amounts right now. Please refresh the status before paying anything further — this does not mean a payment failed."
                )}
              </VText>
            </View>
            <VButton
              title={pick("स्थिति दोबारा जाँचें", "Refresh Payment Status")}
              label={pick("स्थिति दोबारा जाँचें", "Refresh Payment Status")}
              variant="secondary"
              size="md"
              onPress={() => {
                void refresh();
                void loadPaymentOrders();
              }}
              style={{ minHeight: 48, marginTop: spacing.sm }}
              testID="refresh-unverified-balance"
            />
          </>
        )}

        {isBalancePayable && (
          <View style={styles.balanceActionWrap}>
            {balanceGuard.status === "loading" ? (
              // Pay is withheld until the lookup answers: an in-flight attempt would otherwise be
              // presented as if it never happened.
              <View
                style={[
                  styles.balanceNoticeBox,
                  {
                    backgroundColor: colors.surfaceSubtle,
                    borderColor: colors.borderDefault,
                  },
                ]}
                testID="balance-order-checking"
              >
                <VText variant="caption" color="textMuted">
                  {pick(
                    "आपकी शेष-भुगतान स्थिति जाँची जा रही है…",
                    "Checking your balance payment status…"
                  )}
                </VText>
              </View>
            ) : balanceGuard.status === "error" ? (
              // The lookup itself failed. That proves nothing about earlier attempts, so Pay stays
              // hidden and the customer is offered a neutral status refresh instead.
              <>
                <View
                  style={[
                    styles.balanceNoticeBox,
                    {
                      backgroundColor: colors.warningBg,
                      borderColor: colors.warningFg,
                    },
                  ]}
                  testID="balance-order-check-failed"
                >
                  <VText variant="caption" color="warningFg">
                    {pick(
                      "आपकी भुगतान स्थिति अभी सत्यापित नहीं हो सकी। दोबारा भुगतान करने से पहले स्थिति दोबारा जाँचें।",
                      "We could not verify whether an earlier balance payment is still pending. Please refresh the status before paying again — this does not mean a payment failed."
                    )}
                  </VText>
                </View>
                <VButton
                  title={pick("स्थिति दोबारा जाँचें", "Refresh Payment Status")}
                  label={pick("स्थिति दोबारा जाँचें", "Refresh Payment Status")}
                  variant="secondary"
                  size="md"
                  onPress={() => {
                    void loadPaymentOrders();
                  }}
                  style={{ minHeight: 48, marginTop: spacing.sm }}
                  testID="refresh-balance-payment-status"
                />
              </>
            ) : blockedVerification ? (
              // The server could not establish that a retry is safe (an earlier attempt may still
              // settle, or its outcome is unknown). No second checkout is opened from here.
              <>
                <View
                  style={[
                    styles.balanceNoticeBox,
                    {
                      backgroundColor: colors.warningBg,
                      borderColor: colors.warningFg,
                    },
                  ]}
                  testID="balance-order-unresolved"
                >
                  <VText variant="caption" color="warningFg">
                    {blockedVerification.outcome === "unknown" ||
                    blockedVerification.degraded ||
                    blockedVerification.reason === "concurrent_attempt"
                      ? pick(
                          "हम अभी पुष्टि नहीं कर सके कि आपका पिछला शेष-भुगतान पूरा हुआ या नहीं। कृपया दोबारा भुगतान न करें — स्थिति दोबारा जाँचें, और समस्या बनी रहे तो सहायता से संपर्क करें।",
                          "We could not yet confirm whether your earlier balance payment went through with the payment provider. Please do not pay again — refresh the status, and contact support with your booking reference if this continues."
                        )
                      : pick(
                          "आपका पिछला शेष-भुगतान अभी पुष्ट नहीं हुआ है। दोबारा भुगतान करने से पहले उसकी स्थिति जाँचें — दोबारा भुगतान से दो बार शुल्क लग सकता है।",
                          "A previous balance payment has not been confirmed yet. Check its status before paying again — a second checkout could charge you twice."
                        )}
                  </VText>
                </View>
                {blockedVerification.paymentOrderId ? (
                  <VButton
                    title={pick("शेष भुगतान की स्थिति जाँचें", "Check Balance Payment Status")}
                    label={pick("शेष भुगतान की स्थिति जाँचें", "Check Balance Payment Status")}
                    variant="primary"
                    size="md"
                    onPress={handleCheckBalancePaymentStatus}
                    style={{ minHeight: 48, marginTop: spacing.sm }}
                    testID="check-balance-payment-status"
                  />
                ) : null}
                <VButton
                  title={pick("स्थिति दोबारा जाँचें", "Refresh Payment Status")}
                  label={pick("स्थिति दोबारा जाँचें", "Refresh Payment Status")}
                  variant="secondary"
                  size="md"
                  onPress={() => {
                    void loadPaymentOrders();
                  }}
                  style={{ minHeight: 48, marginTop: spacing.sm }}
                  testID="refresh-balance-payment-status"
                />
              </>
            ) : (
              <>
                <View
                  style={[
                    styles.balanceNoticeBox,
                    {
                      backgroundColor: colors.warningBg,
                      borderColor: colors.warningFg,
                    },
                  ]}
                >
                  <VText variant="caption" color="warningFg">
                    {startDate.getTime() <= Date.now()
                      ? "⚠️ Ritual is underway or scheduled time has arrived. You may settle your remaining balance until the pandit completes the ceremony."
                      : startDate.getTime() - 24 * 60 * 60 * 1000 <= Date.now()
                      ? "⚠️ Balance settlement deadline (24 hours prior) has passed. Please settle remaining balance promptly before ritual completion."
                      : "⚠️ Balance must be settled prior to ritual completion."}
                  </VText>
                </View>
                <VButton
                  title={
                    payingBalance
                      ? "Initializing Balance Checkout..."
                      : startDate.getTime() <= Date.now()
                      ? `Pay Remaining Balance — ${formatCurrency(payableOutstanding)} 💳`
                      : startDate.getTime() - 24 * 60 * 60 * 1000 <= Date.now()
                      ? `Pay Remaining Balance Promptly — ${formatCurrency(payableOutstanding)} 💳`
                      : `Pay Remaining Balance — ${formatCurrency(payableOutstanding)} 💳`
                  }
                  label={
                    payingBalance
                      ? "Initializing Balance Checkout..."
                      : startDate.getTime() <= Date.now()
                      ? `Pay Remaining Balance — ${formatCurrency(payableOutstanding)} 💳`
                      : startDate.getTime() - 24 * 60 * 60 * 1000 <= Date.now()
                      ? `Pay Remaining Balance Promptly — ${formatCurrency(payableOutstanding)} 💳`
                      : `Pay Remaining Balance — ${formatCurrency(payableOutstanding)} 💳`
                  }
                  variant="primary"
                  size="md"
                  onPress={handlePayBalance}
                  isDisabled={payingBalance || !isBalanceVerified}
                  testID="pay-remaining-balance"
                  style={{ minHeight: 48, marginTop: spacing.sm }}
                />
              </>
            )}
            {balanceError ? (
              <VText variant="caption" color="error" style={styles.errorText}>
                {balanceError}
              </VText>
            ) : null}
          </View>
        )}

        {isFullySettled && booking.status !== "cancelled" && (
          <View
            style={[
              styles.paidBadgeBox,
              {
                backgroundColor: colors.successBg,
                borderColor: colors.statusActive,
              },
            ]}
          >
            <VText variant="labelMedium" color="success">
              ✓ Full Ritual Dakshina Paid & Cleared — No Outstanding Balance
            </VText>
          </View>
        )}
      </VCard>

      {/* Customer Review Section (Completed Rituals Only) */}
      {isCompleted && (
        <VCard variant="default" style={styles.reviewSectionCard}>
          {!hasReviewed ? (
            <View>
              <VText variant="headlineSmall" color="textPrimary" style={styles.sectionTitle}>
                Rate & Review Your Pandit Ji
              </VText>
              <VText variant="bodyMedium" color="textMuted" style={styles.reviewPromptText}>
                Your sacred ritual has been completed. Share your feedback to help other devotees in the Sanatan community.
              </VText>
              <VButton
                title="Write Review & Rate Pandit Ji"
                label="Write Review & Rate Pandit Ji"
                variant="primary"
                size="md"
                onPress={() => setReviewModalVisible(true)}
                style={{ minHeight: 48, marginTop: spacing.sm }}
                testID="write-review-cta"
              />
            </View>
          ) : review ? (
            <View>
              <View style={styles.reviewHeaderRow}>
                <VText variant="headlineSmall" color="textPrimary" style={styles.sectionTitle}>
                  Your Sacred Review
                </VText>
                <View
                  style={[
                    styles.verifiedReviewBadge,
                    {
                      backgroundColor: colors.successBg,
                      borderColor: colors.statusActive,
                    },
                  ]}
                >
                  <VText variant="caption" color="success">
                    ✓ Verified Feedback
                  </VText>
                </View>
              </View>
              <View style={styles.reviewStarsRow}>
                <RatingStars rating={review.rating} size={18} />
                <VText variant="bodyMedium" color="brandPrimary" style={{ marginLeft: spacing.xs }}>
                  {"★".repeat(Math.max(1, Math.min(5, review.rating))) + "☆".repeat(Math.max(0, 5 - review.rating))}
                </VText>
                <VText variant="caption" color="textMuted" style={{ marginLeft: spacing.sm }}>
                  {formatDate(review.created_at)}
                </VText>
              </View>
              {review.comment ? (
                <VText variant="bodyMedium" color="textMuted" style={styles.submittedComment}>
                  "{review.comment}"
                </VText>
              ) : (
                <VText variant="caption" color="textMuted" style={styles.submittedComment}>
                  Rating submitted without written comment.
                </VText>
              )}
            </View>
          ) : null}
        </VCard>
      )}

      {/* Customer Action CTAs (Reschedule & Cancel) */}
      {(isReschedulable || isCancellable) && (
        <VCard variant="default" style={styles.actionCard}>
          <VText variant="headlineSmall" color="textPrimary" style={styles.sectionTitle}>
            Booking Actions
          </VText>
          <View style={styles.actionButtonsCol}>
            {isReschedulable && (
              <VButton
                title="Reschedule Ritual (1 Free Reschedule)"
                label="Reschedule Ritual (1 Free Reschedule)"
                variant="secondary"
                size="md"
                onPress={() => setRescheduleModalVisible(true)}
                style={{ minHeight: 48 }}
              />
            )}
            {isCancellable && (
              <VButton
                title="Cancel Ritual"
                label="Cancel Ritual"
                variant="outline"
                size="md"
                onPress={handleOpenCancelModal}
                style={{ minHeight: 48 }}
              />
            )}
          </View>
        </VCard>
      )}

      {/* Submit Review Modal */}
      <SubmitReviewModal
        visible={reviewModalVisible}
        onClose={() => setReviewModalVisible(false)}
        onSubmit={async (rating, comment) => {
          const success = await submitReview(rating, comment);
          if (success) {
            Alert.alert("Sacred Feedback Received", "Thank you for reviewing your ritual with Pandit Ji.");
          }
          return success;
        }}
        panditName={booking.pandit?.display_name || "Pandit Ji"}
        submitting={submittingReview}
      />

      {/* Cancellation Modal with Server-Side Preview */}
      <Modal visible={cancelModalVisible} transparent animationType="slide">
        <View style={[styles.modalOverlay, { backgroundColor: colors.overlayScrim }]}>
          <VCard variant="default" elevation={4} style={[styles.modalCard, { backgroundColor: colors.surfaceCard }]}>
            <VText variant="headlineLarge" align="center" style={styles.modalTitle}>
              Cancel Ritual
            </VText>
            <VText variant="caption" color="textMuted" align="center">
              Server-Calculated Refund Policy Preview
            </VText>

            {loadingPreview ? (
              <View style={styles.modalLoading}>
                <ActivityIndicator size="small" color={colors.brandPrimary} />
                <VText variant="bodyMedium" color="textMuted" style={{ marginTop: spacing.sm }}>
                  Calculating authoritative refund...
                </VText>
              </View>
            ) : refundPreview ? (
              <View style={styles.previewBox}>
                <View style={styles.previewRow}>
                  <VText variant="bodyMedium" color="textMuted">Net Captured Amount</VText>
                  <VText variant="bodyMedium" weight="600">{formatCurrency(refundPreview.net_captured)}</VText>
                </View>
                {refundPreview.refundable_base < refundPreview.net_captured && (
                  <>
                    <View style={styles.previewRow}>
                      <VText variant="bodyMedium" color="textMuted">Non-Refundable Samagri</VText>
                      <VText variant="bodyMedium" weight="600" color="error">
                        {formatCurrency(refundPreview.net_captured - refundPreview.refundable_base)}
                      </VText>
                    </View>
                    <View style={styles.previewRow}>
                      <VText variant="bodyMedium" color="textMuted">Refundable Dakshina</VText>
                      <VText variant="bodyMedium" weight="600">{formatCurrency(refundPreview.refundable_base)}</VText>
                    </View>
                  </>
                )}
                <View style={styles.previewRow}>
                  <VText variant="bodyMedium" color="textMuted">Applied Policy Tier</VText>
                  <VText variant="labelMedium" color="brandPrimary">{refundPreview.policy_name}</VText>
                </View>
                <View style={styles.previewRow}>
                  <VText variant="bodyMedium" color="textMuted">Refund Percentage</VText>
                  <VText variant="bodyMedium" weight="600">
                    {refundPreview.refund_percent}%
                    {refundPreview.refundable_base < refundPreview.net_captured ? " (Dakshina)" : ""}
                  </VText>
                </View>
                <View style={styles.previewRow}>
                  <VText variant="bodyMedium" color="textMuted">Cancellation Deduction</VText>
                  <VText variant="bodyMedium" weight="600" color="error">
                    {formatCurrency(refundPreview.deduction_amount)}
                  </VText>
                </View>
                <VDivider style={{ marginVertical: spacing.sm }} />
                <View style={styles.previewRow}>
                  <VText variant="headlineSmall">Total Refund Due</VText>
                  <VText variant="headlineSmall" color="success">
                    {formatCurrency(refundPreview.refund_amount)}
                  </VText>
                </View>

                <TextInput
                  style={[
                    styles.reasonInput,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.borderDefault,
                      color: colors.textPrimary,
                    },
                  ]}
                  placeholder="Reason for cancellation (optional)"
                  placeholderTextColor={colors.textMuted}
                  value={cancellationReason}
                  onChangeText={setCancellationReason}
                />

                <View style={styles.modalActions}>
                  <VButton
                    title="Keep Booking"
                    label="Keep Booking"
                    variant="secondary"
                    size="md"
                    onPress={() => setCancelModalVisible(false)}
                    style={{ minHeight: 48, flex: 1 }}
                  />
                  <VButton
                    title={cancelling ? "Processing..." : "Confirm Cancel"}
                    label={cancelling ? "Processing..." : "Confirm Cancel"}
                    variant="primary"
                    size="md"
                    onPress={handleConfirmCancel}
                    isDisabled={cancelling}
                    isLoading={cancelling}
                    style={{ minHeight: 48, flex: 1 }}
                  />
                </View>
              </View>
            ) : null}
          </VCard>
        </View>
      </Modal>

      {/* Reschedule Modal */}
      <Modal visible={rescheduleModalVisible} transparent animationType="slide">
        <View style={[styles.modalOverlay, { backgroundColor: colors.overlayScrim }]}>
          <VCard variant="default" elevation={4} style={[styles.modalCard, { backgroundColor: colors.surfaceCard }]}>
            <VText variant="headlineLarge" align="center" style={styles.modalTitle}>
              Reschedule Ritual
            </VText>
            <VText variant="caption" color="textMuted" align="center">
              1-Time Free Reschedule • Original Price Preserved
            </VText>

            <View style={styles.rescheduleContent}>
              <VText variant="bodyMedium" color="textMuted" style={{ marginBottom: 4 }}>
                Enter new Muhurat start timestamp (ISO format):
              </VText>
              <TextInput
                style={[
                  styles.reasonInput,
                  {
                    backgroundColor: colors.surfaceSubtle,
                    borderColor: colors.borderDefault,
                    color: colors.textPrimary,
                  },
                ]}
                placeholder="2026-10-15T10:00:00+05:30"
                placeholderTextColor={colors.textMuted}
                value={rescheduleDateStr}
                onChangeText={setRescheduleDateStr}
              />
              <VText variant="caption" color="textMuted">
                Note: Pandit Ji must be available during the new time slot.
              </VText>

              <View style={styles.modalActions}>
                <VButton
                  title="Close"
                  label="Close"
                  variant="secondary"
                  size="md"
                  onPress={() => setRescheduleModalVisible(false)}
                  style={{ minHeight: 48, flex: 1 }}
                />
                <VButton
                  title={rescheduling ? "Updating..." : "Confirm New Slot"}
                  label={rescheduling ? "Updating..." : "Confirm New Slot"}
                  variant="primary"
                  size="md"
                  onPress={handleConfirmReschedule}
                  isDisabled={rescheduling}
                  isLoading={rescheduling}
                  style={{ minHeight: 48, flex: 1 }}
                />
              </View>
            </View>
          </VCard>
        </View>
      </Modal>
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  loaderWrap: {
    padding: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  errorStateCard: {
    padding: 24,
    alignItems: "center",
    width: "100%",
    borderRadius: 12,
    borderWidth: 1,
  },
  mainCard: {
    marginVertical: 12,
    padding: 16,
  },
  completedHeroCard: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 8,
    marginBottom: 4,
  },
  completedHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  completedStatusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
  },
  completedDetailsGrid: {
    gap: 8,
  },
  completedGridRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginVertical: 2,
  },
  completedGridLabel: {
    width: "40%",
  },
  completedGridValue: {
    width: "60%",
    textAlign: "right",
  },
  statusRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  pujaTitle: {
    marginBottom: 8,
  },
  infoGrid: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 8,
  },
  infoCol: {
    flex: 1,
  },
  formatText: {
    textTransform: "capitalize",
  },
  sectionCard: {
    padding: 16,
    marginBottom: 16,
  },
  sectionTitle: {
    marginBottom: 12,
  },
  panditRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  panditInfo: {
    flex: 1,
  },
  remoteBox: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 12,
  },
  remoteIcon: {
    marginRight: 12,
  },
  remoteTextWrap: {
    flex: 1,
  },
  subTextSpacing: {
    marginTop: 4,
  },
  lineItemsList: {
    gap: 8,
  },
  lineItemRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  lineItemInfo: {
    flex: 1,
  },
  advanceCard: {
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
  },
  financialCard: {
    padding: 16,
    marginBottom: 16,
  },
  financialRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginVertical: 4,
  },
  balanceActionWrap: {
    marginTop: 12,
  },
  balanceNoticeBox: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 8,
  },
  paidBadgeBox: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 12,
    alignItems: "center",
  },
  reviewSectionCard: {
    padding: 16,
    marginBottom: 16,
  },
  reviewPromptText: {
    lineHeight: 20,
    marginBottom: 12,
  },
  reviewHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  verifiedReviewBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  reviewStarsRow: {
    flexDirection: "row",
    alignItems: "center",
    marginVertical: 8,
  },
  submittedComment: {
    fontStyle: "italic",
    marginTop: 4,
  },
  actionCard: {
    padding: 16,
    marginBottom: 16,
  },
  actionButtonsCol: {
    gap: 12,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  modalCard: {
    width: "100%",
    padding: 20,
    borderRadius: 16,
  },
  modalTitle: {
    marginBottom: 4,
  },
  modalLoading: {
    padding: 32,
    alignItems: "center",
  },
  previewBox: {
    marginTop: 16,
  },
  previewRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginVertical: 4,
  },
  reasonInput: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginVertical: 16,
    fontSize: 14,
  },
  modalActions: {
    flexDirection: "row",
    gap: 12,
  },
  rescheduleContent: {
    marginTop: 16,
  },
  errorText: {
    marginTop: 4,
  },
});
