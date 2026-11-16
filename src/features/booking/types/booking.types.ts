// src/features/booking/types/booking.types.ts
import { ServiceMode } from "../../discovery/types/discovery.ts";

export type BookingStatus =
  | "payment_pending"
  | "confirmed"
  | "upcoming"
  | "in_progress"
  | "completed"
  | "cancelled"
  | "rescheduled"
  | "disputed";

export type PaymentOrderStatus =
  | "created"
  | "pending"
  | "paid"
  | "failed"
  | "cancelled"
  | "expired";

export type PaymentOrderPurpose =
  | "booking_advance"
  | "booking_balance"
  | "samagri"
  | "kundli"
  | "subscription"
  | "prepone_fee"
  | "live_service"
  | "other";

export type LineItemType =
  | "puja"
  | "samagri_package"
  | "samagri_item"
  | "prasad"
  | "custom_fee"
  | "other";

export interface CustomerAddress {
  id: string;
  customer_id: string;
  label: string;
  address_line1: string;
  address_line2?: string | null;
  city: string;
  state?: string | null;
  pincode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  is_default: boolean;
  created_at?: string;
}

export interface Temple {
  id: string;
  name: string;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  is_active: boolean;
  created_at?: string;
}

export interface PrasadItem {
  id: string;
  name: string;
  description?: string | null;
  unit_price: number;
  is_active: boolean;
}

export interface AvailabilityRule {
  id: string;
  pandit_id: string;
  day_of_week: number; // 0 = Sunday, 6 = Saturday
  start_time: string;  // "08:00:00"
  end_time: string;    // "18:00:00"
  timezone: string;
  is_active: boolean;
}

export interface UnavailabilityBlock {
  id: string;
  pandit_id: string;
  starts_at: string;
  ends_at: string;
  reason?: string | null;
}

export interface BookingLineItem {
  id: string;
  booking_id: string;
  item_type: LineItemType;
  samagri_package_id?: string | null;
  samagri_item_id?: string | null;
  prasad_item_id?: string | null;
  name_snapshot: string;
  unit?: string | null;
  quantity: number;
  unit_price: number;
  total_price: number;
  is_refundable: boolean;
}

export interface BookingServiceLocation {
  booking_id: string;
  location_type: ServiceMode;
  address_id?: string | null;
  address_snapshot?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  temple_id?: string | null;
  temple_name_snapshot?: string | null;
}

export interface Booking {
  id: string;
  booking_number: string;
  customer_id: string;
  pandit_id: string;
  puja_service_id: string;
  service_mode: ServiceMode;
  status: BookingStatus;
  scheduled_start_at: string;
  scheduled_end_at: string;
  price_snapshot: number;
  currency: string;
  advance_percent: number;
  advance_amount: number;
  balance_amount: number;
  total_amount: number;
  reschedule_count: number;
  confirmed_at?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BookingDetail extends Booking {
  puja_service?: {
    id: string;
    name: string;
    description?: string | null;
    default_duration_minutes?: number | null;
  } | null;
  pandit?: {
    id: string;
    /** Null when the customer cannot resolve the assigned Pandit's profile. */
    display_name: string | null;
    avatar_url?: string | null;
    phone?: string | null;
  } | null;
  location?: BookingServiceLocation | null;
  line_items?: BookingLineItem[];
  live_session?: {
    id: string;
    status: string;
    actual_started_at?: string | null;
    actual_ended_at?: string | null;
  } | null;
  /**
   * Authoritative balances from calculate_booking_balance(). `null` means the amount
   * could not be verified and must never be rendered as ₹0.00 or as fully paid.
   */
  outstanding_balance?: number | null;
  total_paid?: number | null;
  net_paid?: number | null;
  total_refunded?: number | null;
  /** True only when outstanding_balance was read as a finite number from the RPC. */
  balance_verified?: boolean;
  /** Diagnostic reason when balance_verified is false. */
  balance_error?: string | null;
}

export interface CreateBookingParams {
  pandit_id: string;
  puja_service_id: string;
  service_mode: ServiceMode;
  scheduled_start_at: string; // ISO 8601 string
  address_id?: string | null;
  temple_id?: string | null;
  samagri_package_id?: string | null;
  custom_samagri_item_ids?: string[] | null;
  custom_samagri_quantities?: number[] | null;
  prasad_item_ids?: string[] | null;
  prasad_quantities?: number[] | null;
}

export interface CreateBookingResponse {
  booking_id: string;
  booking_number: string;
  status: BookingStatus;
  scheduled_start_at: string;
  scheduled_end_at: string;
  total_amount: number;
  advance_amount: number;
  balance_amount: number;
  puja_price: number;
  samagri_total: number;
  prasad_total: number;
  payment_order_id: string;
}

export interface RazorpayOrderResponse {
  success: boolean;
  razorpay_order_id: string;
  amount: number; // in paise
  currency: string;
  key_id: string;
}

export interface LiveSessionCredentials {
  token: string;
  server_url: string;
  session_id?: string;
  room_name: string;
  expires_at?: string;
  scheduled_end_at?: string;
  cutoff_at?: string;
}

export interface BalancePaymentOrderResponse {
  payment_order_id: string;
  booking_id: string;
  booking_number: string;
  purpose: "booking_balance";
  amount: number;
  currency: string;
  due_at: string;
  status: string;
}

export interface PaymentOrderObligation {
  payment_order_id: string;
  booking_id: string | null;
  purpose: PaymentOrderPurpose;
  amount: number;
  currency: string;
  status: PaymentOrderStatus;
}

/**
 * Customer-visible snapshot of a booking's advance payment order.
 * Used only to decide whether an existing (already created) order can still be paid; it never
 * creates or mutates an order.
 */
export interface BookingAdvancePaymentOrder {
  id: string;
  booking_id: string | null;
  purpose: PaymentOrderPurpose;
  /** Authoritative payable amount stored on the order (not bookings.advance_amount). */
  amount: number;
  currency: string;
  status: PaymentOrderStatus;
  provider_order_id: string | null;
  due_at: string | null;
}

/**
/**
 * Authoritative verdict of the `verify-payment-order` Edge Function.
 *
 * This is the ONLY evidence that may permit another balance checkout. It is produced server-side
 * from the real Razorpay order and its payment attempts, combined with the database refund state
 * for any captured charge. A local device marker never produces `retry_allowed`.
 */
export type BalanceCheckoutOutcome =
  | "no_payment"
  | "pending"
  | "authorized"
  | "captured"
  | "refund_pending"
  | "refunded"
  | "unknown";

export type BalanceCheckoutRefundState =
  | "requested"
  | "processing"
  | "processed"
  | "failed"
  | null;

/** Why a retry was refused. Mirrors the server's machine-readable reason codes. */
export type BalanceCheckoutBlockReason =
  | "payment_pending"
  | "payment_authorized"
  | "payment_captured"
  | "refund_pending"
  | "refund_failed"
  | "provider_unknown"
  | "provider_mismatch"
  | "provider_unavailable"
  | "booking_not_payable"
  | "no_outstanding_balance"
  | "concurrent_attempt"
  | "verification_failed";

export interface BalanceCheckoutVerification {
  /** `retry_allowed` is the only value that permits opening Razorpay. */
  decision: "retry_allowed" | "blocked";
  reason: BalanceCheckoutBlockReason | "allowed";
  outcome: BalanceCheckoutOutcome;
  /** The payment order the next checkout must use, when one already exists. */
  paymentOrderId: string | null;
  amount: number | null;
  currency: string | null;
  orderStatus: PaymentOrderStatus | null;
  providerOrderId: string | null;
  providerOrderStatus: string | null;
  capturedAmount: number | null;
  refundState: BalanceCheckoutRefundState;
  /** The provider order is unpaid and still usable: reuse it instead of creating a new one. */
  reuseExistingCheckout: boolean;
  /** A database/provider read failed, so the verdict is conservative. */
  degraded: boolean;
  checkedAt: string;
  message: string;
}

export interface BookingBalanceCalculation {
  booking_id: string;
  total_amount: number;
  total_paid: number;
  total_refunded: number;
  net_paid: number;
  outstanding_balance: number;
}

export interface CancellationRefundPreview {
  booking_id: string;
  is_cancellable: boolean;
  hours_before: number | null;
  total_captured: number;
  already_refunded: number;
  net_captured: number;
  refundable_base: number;
  refund_base_amount?: number;
  refund_percent: number;
  refund_amount: number;
  deduction_amount: number;
  policy_name: string;
}

export interface CancellationResult {
  status: "cancelled";
  cancellation_id: string;
  total_captured: number;
  already_refunded: number;
  net_captured: number;
  refundable_base?: number;
  refund_base_amount: number;
  refund_percent: number;
  refund_amount: number;
  deduction_amount: number;
}

export interface PanditCancellationResult {
  status: "cancelled" | "already_cancelled";
  cancellation_id?: string;
  booking_id: string;
  total_captured?: number;
  already_refunded?: number;
  net_captured?: number;
  refund_amount?: number;
  deduction_amount?: number;
  message: string;
}

export interface RescheduleResult {
  status: "rescheduled" | "requested";
  reschedule_request_id: string;
  booking_id: string;
  old_start_at: string;
  new_start_at: string;
  new_end_at: string;
  fee_amount: number;
  reschedule_count?: number;
  balance_due_at?: string;
  payment_order_id?: string;
  message?: string;
}


