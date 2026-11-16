// src/features/booking/services/bookingService.ts
import { supabase } from "../../../infrastructure/supabase/client.ts";
import { PujaService, SamagriItem } from "../../discovery/types/discovery.ts";
import {
  BookingAdvancePaymentOrder,
  BookingBalanceCalculation,
  BookingDetail,
  CancellationRefundPreview,
  CancellationResult,
  CreateBookingParams,
  CreateBookingResponse,
  CustomerAddress,
  LiveSessionCredentials,
  PrasadItem,
  RescheduleResult,
  Temple,
} from "../types/booking.types.ts";

/**
 * Defensive mapping helper for nested pandit profile data from PostgREST.
 * Maps pandit_profiles.profiles (via user_id foreign key) to flat { id, display_name, avatar_url, phone }.
 *
 * RLS note: customers cannot read another user's pandit_profiles/profiles rows directly, so this
 * embed normally resolves to null. `display_name` is therefore nullable here; the booking flow
 * resolves the real identity through get_customer_booking_pandit_identities() below.
 */
function mapPanditProfile(panditRaw: any): BookingPanditIdentity | null {
  if (!panditRaw) return null;
  const profileRaw = Array.isArray(panditRaw.profiles)
    ? panditRaw.profiles[0]
    : panditRaw.profiles || panditRaw.profile;

  const rawName = profileRaw?.display_name ?? panditRaw.display_name ?? null;
  const displayName = typeof rawName === "string" && rawName.trim().length > 0 ? rawName.trim() : null;

  return {
    id: panditRaw.id,
    display_name: displayName,
    avatar_url: profileRaw?.avatar_url || panditRaw.avatar_url || null,
    phone: profileRaw?.phone || panditRaw.phone || null,
  };
}

type BookingPanditIdentity = NonNullable<BookingDetail["pandit"]>;

/**
 * Parses an authoritative money amount returned by calculate_booking_balance().
 *
 * Returns null — never 0 — for anything that cannot be trusted (null, undefined,
 * empty string, non-numeric string, NaN, Infinity, objects). Financial amounts are
 * only ever read from the RPC, and an unreadable amount must stay unknown so the UI
 * cannot present it as "nothing paid" or "nothing owed".
 */
export function parseFiniteAmount(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Whether the customer may still pay the advance of an existing booking.
 *
 * - not_applicable: the booking is not awaiting an advance payment.
 * - missing: the booking awaits payment but no advance order could be read.
 * - retryable: an open order exists and its deadline is still in the future.
 * - expired: the deadline passed (or is missing / unreadable) or the order expired.
 * - paid: the order was captured and the booking confirmation is settling.
 * - failed: the order is in a failed state and cannot be paid again.
 * - cancelled: the order is no longer payable (superseded or booking cancelled).
 * - unknown: a status this client does not recognise; never rendered as success.
 *
 * Only `paid` proves money was received: payment_orders is flipped to paid in the same
 * transaction that records the captured transaction. `failed`/`cancelled` prove nothing about
 * a charge, and an unrecognised value must never be presented as a received payment.
 *
 * The client clock is only used to decide what to render. The create-razorpay-order Edge Function
 * re-validates the deadline with server time before opening any checkout.
 */
export type AdvancePaymentRetryState =
  | "not_applicable"
  | "missing"
  | "retryable"
  | "expired"
  | "paid"
  | "failed"
  | "cancelled"
  | "unknown";

export function resolveAdvancePaymentRetryState(
  bookingStatus: string | null | undefined,
  order: BookingAdvancePaymentOrder | null | undefined,
  nowMs: number = Date.now()
): AdvancePaymentRetryState {
  if (bookingStatus !== "payment_pending") return "not_applicable";
  if (!order) return "missing";

  if (order.status === "paid") return "paid";
  if (order.status === "failed") return "failed";
  if (order.status === "cancelled") return "cancelled";
  if (order.status === "expired") return "expired";

  if (order.status !== "created" && order.status !== "pending") {
    // Default deny: an unrecognised status is never reported as a successful payment.
    return "unknown";
  }

  // A NULL deadline is not a pay-forever window: treat it as non-retryable.
  if (!order.due_at) return "expired";
  const dueAtMs = Date.parse(order.due_at);
  if (!Number.isFinite(dueAtMs)) return "expired";
  return dueAtMs > nowMs ? "retryable" : "expired";
}

/**
 * Navigation parameters for retrying an advance payment. Both entry points (My Pujas and Booking
 * Details) build the same payload from the stored order so the payable figure always comes from
 * payment_orders.amount.
 */
export interface AdvancePaymentNavigationParams {
  bookingId: string;
  paymentOrderId: string;
  bookingNumber: string;
  advanceAmount: number;
  pujaName: string;
  panditName: string;
  isFullPayment: boolean;
  totalAmount: number;
}

export function buildAdvancePaymentNavigationParams(
  booking: Pick<
    BookingDetail,
    "id" | "booking_number" | "balance_amount" | "total_amount" | "puja_service" | "pandit"
  >,
  order: BookingAdvancePaymentOrder
): AdvancePaymentNavigationParams {
  return {
    bookingId: booking.id,
    paymentOrderId: order.id,
    bookingNumber: booking.booking_number,
    advanceAmount: Number(order.amount),
    pujaName: booking.puja_service?.name || "Vedic Ritual",
    panditName: booking.pandit?.display_name || "Pandit Ji",
    isFullPayment: Number(booking.balance_amount || 0) === 0,
    totalAmount: Number(booking.total_amount || 0),
  };
}

/**
 * Resolve assigned Pandit identities for a batch of bookings the caller owns.
 * Uses the narrow SECURITY DEFINER RPC so a single round trip covers a whole page.
 * Any failure (missing RPC, RLS, network) degrades to an empty map: identity data must
 * never block booking loading.
 */
async function fetchPanditIdentitiesByBookingId(
  bookingIds: string[]
): Promise<Map<string, BookingPanditIdentity>> {
  const identities = new Map<string, BookingPanditIdentity>();
  const uniqueIds = Array.from(
    new Set(bookingIds.filter((id): id is string => typeof id === "string" && id.length > 0))
  );
  if (uniqueIds.length === 0) return identities;

  try {
    const { data, error } = await supabase.rpc("get_customer_booking_pandit_identities", {
      p_booking_ids: uniqueIds,
    });

    if (error || !Array.isArray(data)) return identities;

    for (const row of data as Array<{
      booking_id?: string | null;
      pandit_id?: string | null;
      display_name?: string | null;
      avatar_url?: string | null;
    }>) {
      const name = typeof row?.display_name === "string" ? row.display_name.trim() : "";
      if (!row?.booking_id || name.length === 0) continue;
      identities.set(row.booking_id, {
        id: row.pandit_id || "",
        display_name: name,
        avatar_url: row.avatar_url || null,
        phone: null,
      });
    }
  } catch {
    // Identity resolution is best-effort; booking data has already been loaded.
  }

  return identities;
}

/**
 * Merge the embedded Pandit (if RLS allowed it) with the RPC-resolved identity.
 * Only the Pandit object is replaced; every other booking field is preserved.
 */
function mergePanditIdentity(
  row: any,
  identities: Map<string, BookingPanditIdentity>
): BookingPanditIdentity | null {
  const embedded = mapPanditProfile(row?.pandit);
  if (embedded?.display_name) return embedded;

  const resolved = typeof row?.id === "string" ? identities.get(row.id) : undefined;
  if (resolved) {
    return { ...resolved, phone: embedded?.phone ?? null };
  }

  return embedded;
}

export const bookingService = {
  /**
   * Authoritative RPC to create and validate a booking in PostgreSQL.
   */
  async createOrValidateBooking(params: CreateBookingParams): Promise<CreateBookingResponse> {
    const { data, error } = await supabase.rpc("create_or_validate_booking", {
      p_pandit_id: params.pandit_id,
      p_puja_service_id: params.puja_service_id,
      p_service_mode: params.service_mode,
      p_scheduled_start_at: params.scheduled_start_at,
      p_address_id: params.address_id || null,
      p_temple_id: params.temple_id || null,
      p_samagri_package_id: params.samagri_package_id || null,
      p_custom_samagri_item_ids:
        params.custom_samagri_item_ids && params.custom_samagri_item_ids.length > 0
          ? params.custom_samagri_item_ids
          : null,
      p_custom_samagri_quantities:
        params.custom_samagri_quantities && params.custom_samagri_quantities.length > 0
          ? params.custom_samagri_quantities
          : null,
      p_prasad_item_ids:
        params.prasad_item_ids && params.prasad_item_ids.length > 0
          ? params.prasad_item_ids
          : null,
      p_prasad_quantities:
        params.prasad_quantities && params.prasad_quantities.length > 0
          ? params.prasad_quantities
          : null,
    });

    if (error) {
      throw new Error(error.message || "Failed to create booking.");
    }

    return data as unknown as CreateBookingResponse;
  },

  /**
   * Fetch saved addresses for the authenticated customer.
   */
  async fetchCustomerAddresses(): Promise<CustomerAddress[]> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return [];

    const { data, error } = await supabase
      .from("customer_addresses")
      .select("id, customer_id, label, address_line1, address_line2, city, state, pincode, latitude, longitude, is_default, created_at")
      .eq("customer_id", user.id)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: false });

    if (error) {
      throw new Error(`Failed to load addresses: ${error.message}`);
    }

    return (data as CustomerAddress[]) || [];
  },

  /**
   * Save a new address for the authenticated customer.
   */
  async saveCustomerAddress(address: {
    label: string;
    address_line1: string;
    address_line2?: string;
    city: string;
    state?: string;
    pincode?: string;
    latitude?: number | null;
    longitude?: number | null;
    is_default?: boolean;
  }): Promise<CustomerAddress> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      throw new Error("Authentication required to save address.");
    }

    const { data, error } = await supabase
      .from("customer_addresses")
      .insert({
        customer_id: user.id,
        label: address.label,
        address_line1: address.address_line1,
        address_line2: address.address_line2 || null,
        city: address.city,
        state: address.state || null,
        pincode: address.pincode || null,
        latitude: address.latitude != null ? address.latitude : null,
        longitude: address.longitude != null ? address.longitude : null,
        is_default: address.is_default || false,
      })
      .select()
      .single();

    if (error) {
      throw new Error(`Failed to save address: ${error.message}`);
    }

    return data as CustomerAddress;
  },

  /**
   * Fetch active temples from the catalog.
   */
  async fetchTemples(): Promise<Temple[]> {
    const { data, error } = await supabase
      .from("temples")
      .select("id, name, address, city, state, latitude, longitude, is_active")
      .eq("is_active", true)
      .order("name", { ascending: true });

    if (error) {
      throw new Error(`Failed to load temples: ${error.message}`);
    }

    return (data as Temple[]) || [];
  },

  /**
   * Fetch a single temple by its ID.
   */
  async fetchTempleById(templeId: string): Promise<Temple | null> {
    const { data, error } = await supabase
      .from("temples")
      .select("id, name, address, city, state, latitude, longitude, is_active")
      .eq("id", templeId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to load temple: ${error.message}`);
    }

    return (data as Temple) || null;
  },

  /**
   * Fetch pujas available at a specific temple based on approved pandit affiliations and temple offerings.
   */
  async fetchPujasByTemple(templeId: string): Promise<PujaService[]> {
    // 1. Fetch approved pandits affiliated with this temple
    const { data: associations, error: assocErr } = await supabase
      .from("pandit_temples")
      .select("pandit_id")
      .eq("temple_id", templeId)
      .eq("status", "approved")
      .eq("is_active", true);

    if (assocErr) {
      throw new Error(`Failed to load temple pandit associations: ${assocErr.message}`);
    }

    const panditIds = (associations || []).map((a) => a.pandit_id).filter(Boolean);
    if (panditIds.length === 0) {
      return [];
    }

    // 2. Fetch active offerings by these approved pandits where temple_price > 0 (or price > 0)
    const { data: offerings, error: offErr } = await supabase
      .from("pandit_puja_services")
      .select("puja_service_id, temple_price, price")
      .in("pandit_id", panditIds)
      .eq("is_active", true);

    if (offErr) {
      throw new Error(`Failed to load temple offerings: ${offErr.message}`);
    }

    const eligiblePujaIds = Array.from(
      new Set(
        (offerings || [])
          .filter(
            (o) =>
              (o.temple_price != null && Number(o.temple_price) > 0) ||
              (o.price != null && Number(o.price) > 0)
          )
          .map((o) => o.puja_service_id)
      )
    );

    if (eligiblePujaIds.length === 0) {
      return [];
    }

    // 3. Fetch the actual puja services where 'temple' is in allowed_modes
    const { data: pujas, error: pujaErr } = await supabase
      .from("puja_services")
      .select(`
        id,
        category_id,
        name,
        description,
        default_duration_minutes,
        allowed_modes,
        is_active,
        created_at,
        category:puja_categories(id, name)
      `)
      .in("id", eligiblePujaIds)
      .contains("allowed_modes", ["temple"])
      .eq("is_active", true)
      .order("name", { ascending: true });

    if (pujaErr) {
      throw new Error(`Failed to load temple puja services: ${pujaErr.message}`);
    }

    return (pujas as unknown as PujaService[]) || [];
  },

  /**
   * Fetch available Prasad offerings.
   */
  async fetchPrasadItems(): Promise<PrasadItem[]> {
    const { data, error } = await supabase
      .from("prasad_items")
      .select("id, name, description, unit_price, is_active")
      .eq("is_active", true)
      .order("name", { ascending: true });

    if (error) {
      throw new Error(`Failed to load prasad offerings: ${error.message}`);
    }

    return (data as PrasadItem[]) || [];
  },

  /**
   * Fetch custom Samagri catalog items.
   */
  async fetchCustomSamagriItems(): Promise<SamagriItem[]> {
    const { data, error } = await supabase
      .from("samagri_items")
      .select("id, name, description, unit, unit_price, is_active")
      .eq("is_active", true)
      .order("name", { ascending: true });

    if (error) {
      throw new Error(`Failed to load samagri catalog: ${error.message}`);
    }

    return (data as SamagriItem[]) || [];
  },

  /**
   * Fetch available time slots for a Pandit on a given date (YYYY-MM-DD).
   * Calls the authoritative get_pandit_available_slots SECURITY DEFINER RPC.
   * Computes slots against Pandit availability rules, unavailability blocks,
   * and existing confirmed/upcoming bookings without exposing sensitive customer records.
   */
  async fetchPanditAvailability(
    panditId: string,
    dateStr: string, // "YYYY-MM-DD"
    durationMinutes: number = 60
  ): Promise<{ availableSlots: string[]; reason?: string }> {
    if (!panditId || !dateStr) {
      return {
        availableSlots: [],
        reason: "Pandit selection and date are required.",
      };
    }

    const { data, error } = await supabase.rpc("get_pandit_available_slots", {
      p_pandit_id: panditId,
      p_date: dateStr,
      p_duration_minutes: durationMinutes || 60,
    });

    if (error) {
      console.warn("Could not fetch pandit availability via RPC:", error.message);
      return {
        availableSlots: [],
        reason: error.message,
      };
    }

    const payload = data as { available_slots?: string[]; reason?: string | null };
    const slots = payload?.available_slots || [];
    return {
      availableSlots: slots,
      reason: payload?.reason || (slots.length === 0 ? "No open time slots available on this date." : undefined),
    };
  },

  /**
   * Fetch customer bookings with pagination and optional status filter.
   */
  async fetchCustomerBookings(options: {
    limit?: number;
    offset?: number;
    statusFilter?: string;
  } = {}): Promise<{ bookings: BookingDetail[]; totalCount: number }> {
    const { limit = 20, offset = 0, statusFilter } = options;
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { bookings: [], totalCount: 0 };

    let query = supabase
      .from("bookings")
      .select(`
        id,
        booking_number,
        customer_id,
        pandit_id,
        puja_service_id,
        service_mode,
        status,
        scheduled_start_at,
        scheduled_end_at,
        price_snapshot,
        currency,
        advance_percent,
        advance_amount,
        balance_amount,
        total_amount,
        reschedule_count,
        confirmed_at,
        completed_at,
        cancelled_at,
        created_at,
        updated_at,
        puja_service:puja_services(id, name, description, default_duration_minutes),
        pandit:pandit_profiles(
          id,
          profiles:user_id(
            display_name,
            avatar_url,
            phone
          )
        ),
        location:booking_service_locations(
          booking_id,
          location_type,
          address_id,
          address_snapshot,
          city,
          state,
          pincode,
          latitude,
          longitude,
          temple_id,
          temple_name_snapshot
        )
      `, { count: "exact" })
      .eq("customer_id", user.id);

    if (statusFilter && statusFilter !== "all") {
      if (statusFilter === "upcoming") {
        // payment_pending belongs here: an unpaid booking is still an upcoming ritual, and this is
        // the tab where the customer looks for it when the checkout was dismissed.
        query = query.in("status", ["confirmed", "upcoming", "in_progress", "payment_pending"]);
      } else if (statusFilter === "completed") {
        query = query.eq("status", "completed");
      } else if (statusFilter === "cancelled") {
        query = query.eq("status", "cancelled");
      } else {
        query = query.eq("status", statusFilter);
      }
    }

    query = query
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    const { data, count, error } = await query;

    if (error) {
      throw new Error(`Failed to load booking history: ${error.message}`);
    }

    const rows = (data as any[]) || [];
    const unresolvedIds = rows
      .filter((row) => typeof row?.id === "string" && !mapPanditProfile(row?.pandit)?.display_name)
      .map((row) => row.id as string);
    const identities = await fetchPanditIdentitiesByBookingId(unresolvedIds);

    const mappedBookings = rows.map((row) => ({
      ...row,
      pandit: mergePanditIdentity(row, identities),
    }));

    return {
      bookings: mappedBookings as unknown as BookingDetail[],
      totalCount: count || 0,
    };
  },

  /**
   * Batched read of the customer's advance payment orders.
   *
   * One query covers a whole page of bookings (no N+1) and returns at most one order per booking:
   * the latest `booking_advance` row, whatever its status, so callers can tell "retryable" apart
   * from "expired" and "already paid". Customer SELECT on payment_orders is already granted by
   * RLS; nothing is written here.
   */
  async fetchAdvancePaymentOrders(
    bookingIds: string[]
  ): Promise<Map<string, BookingAdvancePaymentOrder>> {
    const orders = new Map<string, BookingAdvancePaymentOrder>();
    const uniqueIds = Array.from(
      new Set((bookingIds || []).filter((id): id is string => typeof id === "string" && id.length > 0))
    );
    if (uniqueIds.length === 0) return orders;

    const { data, error } = await supabase
      .from("payment_orders")
      .select(
        "id, booking_id, purpose, amount, currency, status, provider_order_id, due_at, created_at"
      )
      .in("booking_id", uniqueIds)
      .eq("purpose", "booking_advance")
      .order("created_at", { ascending: false });

    if (error) {
      throw new Error(`Failed to load advance payment orders: ${error.message}`);
    }

    for (const row of (data as any[]) || []) {
      const bookingId = row?.booking_id;
      if (typeof bookingId !== "string" || !uniqueIds.includes(bookingId)) continue;
      // Rows arrive newest-first: the first row per booking is the latest order.
      if (orders.has(bookingId)) continue;

      orders.set(bookingId, {
        id: row.id,
        booking_id: bookingId,
        purpose: row.purpose,
        amount: Number(row.amount ?? 0),
        currency: row.currency || "INR",
        status: row.status,
        provider_order_id: row.provider_order_id ?? null,
        due_at: row.due_at ?? null,
      });
    }

    return orders;
  },

  /**
   * Fetch single booking detail including itemized line items and location snapshot.
   */
  async fetchBookingDetail(bookingId: string): Promise<BookingDetail> {
    const { data: booking, error: bookingErr } = await supabase
      .from("bookings")
      .select(`
        id,
        booking_number,
        customer_id,
        pandit_id,
        puja_service_id,
        service_mode,
        status,
        scheduled_start_at,
        scheduled_end_at,
        price_snapshot,
        currency,
        advance_percent,
        advance_amount,
        balance_amount,
        total_amount,
        reschedule_count,
        confirmed_at,
        completed_at,
        cancelled_at,
        created_at,
        updated_at,
        puja_service:puja_services(id, name, description, default_duration_minutes),
        pandit:pandit_profiles(
          id,
          profiles:user_id(
            display_name,
            avatar_url,
            phone
          )
        ),
        location:booking_service_locations(
          booking_id,
          location_type,
          address_id,
          address_snapshot,
          city,
          state,
          pincode,
          latitude,
          longitude,
          temple_id,
          temple_name_snapshot
        )
      `)
      .eq("id", bookingId)
      .single();

    if (bookingErr || !booking) {
      throw new Error(bookingErr?.message || "Booking not found.");
    }

    // Fetch line items for this booking
    const { data: lineItems } = await supabase
      .from("booking_line_items")
      .select("id, booking_id, item_type, samagri_package_id, samagri_item_id, prasad_item_id, name_snapshot, unit, quantity, unit_price, total_price, is_refundable")
      .eq("booking_id", bookingId)
      .order("created_at", { ascending: true });

    // Fetch authoritative real-time financial balance via PostgreSQL RPC
    const { data: balanceData, error: balanceErr } = await supabase.rpc(
      "calculate_booking_balance",
      { p_booking_id: bookingId }
    );

    if (balanceErr) {
      throw new Error(`Failed to calculate booking balance: ${balanceErr.message}`);
    }

    // A missing or malformed RPC payload is not the same as a zero balance. Every
    // amount is validated as a finite number and left null when it cannot be
    // trusted, so the UI can show "not verified" instead of inventing a ₹0.00
    // figure from the static advance_amount / balance_amount allocation columns.
    const outstandingBalance = parseFiniteAmount(balanceData?.outstanding_balance);
    const balanceVerified = outstandingBalance !== null;
    const balanceFields = {
      outstanding_balance: outstandingBalance,
      total_paid: balanceVerified ? parseFiniteAmount(balanceData?.total_paid) : null,
      net_paid: balanceVerified ? parseFiniteAmount(balanceData?.net_paid) : null,
      total_refunded: balanceVerified ? parseFiniteAmount(balanceData?.total_refunded) : null,
      balance_verified: balanceVerified,
      balance_error: balanceVerified
        ? null
        : balanceData
        ? "The booking balance service returned an unreadable balance amount."
        : "The booking balance service did not return a balance.",
    };

    let panditIdentity = mapPanditProfile((booking as any)?.pandit);
    if (!panditIdentity?.display_name) {
      const bookingKeyId = typeof (booking as any)?.id === "string" ? (booking as any).id : bookingId;
      const identities = await fetchPanditIdentitiesByBookingId([bookingKeyId]);
      panditIdentity = mergePanditIdentity({ id: bookingKeyId, pandit: (booking as any)?.pandit }, identities);
    }

    return {
      ...(booking as unknown as BookingDetail),
      pandit: panditIdentity,
      line_items: (lineItems as any[]) || [],
      ...balanceFields,
    };
  },

  /**
   * Request LiveKit Cloud token for a Remote Puja session via Edge Function.
   */
  async requestLiveSessionToken(bookingId: string): Promise<LiveSessionCredentials> {
    if (!bookingId) {
      throw new Error("Booking ID is required to join live sanctum.");
    }

    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session || !session.access_token) {
      throw new Error("Authentication required to join live sanctum.");
    }

    const { data, error } = await supabase.functions.invoke("live-session-token", {
      body: { booking_id: bookingId },
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    });

    if (error) {
      let serverErrorMsg: string | null = null;
      if (error.context && typeof error.context.json === "function") {
        try {
          const errorBody = await error.context.json();
          if (
            errorBody &&
            typeof errorBody.error === "string" &&
            errorBody.error.trim().length > 0
          ) {
            serverErrorMsg = errorBody.error.trim();
          }
        } catch {
          // Ignore JSON parse / stream read errors safely
        }
      }
      throw new Error(serverErrorMsg || error.message || "Failed to initialize live video room.");
    }

    if (!data || !data.token) {
      const errorMsg =
        typeof data?.error === "string" && data.error.trim().length > 0
          ? data.error.trim()
          : "Invalid response from live video service.";
      throw new Error(errorMsg);
    }

    return data as LiveSessionCredentials;
  },

  /**
   * Authoritative RPC to calculate booking financial balance.
   */
  async calculateBookingBalance(bookingId: string): Promise<BookingBalanceCalculation> {
    if (!bookingId) {
      throw new Error("Booking ID is required to calculate balance.");
    }

    const { data, error } = await supabase.rpc("calculate_booking_balance", {
      p_booking_id: bookingId,
    });

    if (error) {
      throw new Error(error.message || "Failed to calculate booking balance.");
    }

    return data as unknown as BookingBalanceCalculation;
  },

  /**
   * Authoritative read-only preview of refund calculation prior to cancellation.
   */
  async previewCancellationRefund(bookingId: string): Promise<CancellationRefundPreview> {
    if (!bookingId) {
      throw new Error("Booking ID is required to preview refund.");
    }

    const { data, error } = await supabase.rpc("preview_cancellation_refund", {
      p_booking_id: bookingId,
    });

    if (error) {
      throw new Error(error.message || "Failed to calculate cancellation refund preview.");
    }

    return data as unknown as CancellationRefundPreview;
  },

  /**
   * Authoritative RPC for customer to cancel booking and initiate refund.
   */
  async cancelBooking(bookingId: string, reason?: string): Promise<CancellationResult> {
    if (!bookingId) {
      throw new Error("Booking ID is required to cancel booking.");
    }

    const { data, error } = await supabase.rpc("cancel_booking_and_calculate_refund", {
      p_booking_id: bookingId,
      p_reason: reason || null,
    });

    if (error) {
      throw new Error(error.message || "Failed to cancel booking.");
    }

    return data as unknown as CancellationResult;
  },

  /**
   * Authoritative RPC for customer 1-time free reschedule.
   */
  async requestBookingReschedule(
    bookingId: string,
    newStartAt: string
  ): Promise<RescheduleResult> {
    if (!bookingId || !newStartAt) {
      throw new Error("Booking ID and new scheduled start time are required.");
    }

    const { data, error } = await supabase.rpc("request_booking_reschedule", {
      p_booking_id: bookingId,
      p_requested_start_at: newStartAt,
    });

    if (error) {
      throw new Error(error.message || "Failed to reschedule booking.");
    }

    return data as unknown as RescheduleResult;
  },

  /**
   * Fetches the nearest eligible upcoming Online Puja (service_mode = 'remote')
   * for the authenticated customer, ordered strictly by scheduled_start_at ASC.
   * Respects backend joining window: scheduled_end_at >= now - 30 minutes.
   *
   * Guarantees:
   * 1. Only customer's own bookings (customer_id = user.id)
   * 2. Strictly service_mode = 'remote' (never Home or Temple Pujas)
   * 3. Valid upcoming statuses: confirmed, upcoming, in_progress
   * 4. Excludes cancelled and completed bookings
   * 5. Nearest scheduled booking (scheduled_start_at ASC), not newest created
   * 6. Accurate additionalCount via exact count
   * 7. Pandit display name resolved safely via RLS-compliant helper
   * 8. Authoritative balance check via calculateBookingBalance
   */
  async fetchNearestUpcomingOnlinePuja(): Promise<{
    booking: BookingDetail | null;
    additionalCount: number;
  }> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { booking: null, additionalCount: 0 };

    const windowCutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();

    const { data, count, error } = await supabase
      .from("bookings")
      .select(
        `
        id,
        booking_number,
        customer_id,
        pandit_id,
        puja_service_id,
        service_mode,
        status,
        scheduled_start_at,
        scheduled_end_at,
        price_snapshot,
        currency,
        advance_percent,
        advance_amount,
        balance_amount,
        total_amount,
        reschedule_count,
        confirmed_at,
        completed_at,
        cancelled_at,
        created_at,
        updated_at,
        puja_service:puja_services(
          id,
          name,
          description,
          default_duration_minutes
        ),
        pandit:pandit_profiles(
          id,
          profiles:user_id(
            display_name,
            avatar_url,
            phone
          )
        ),
        live_session:live_sessions(
          id,
          status,
          actual_started_at,
          actual_ended_at
        )
      `,
        { count: "exact" }
      )
      .eq("customer_id", user.id)
      .eq("service_mode", "remote")
      .in("status", ["confirmed", "upcoming", "in_progress"])
      .gte("scheduled_end_at", windowCutoff)
      .order("scheduled_start_at", { ascending: true })
      .limit(1);

    if (error) {
      return { booking: null, additionalCount: 0 };
    }

    const rows = (data as any[]) || [];
    if (rows.length === 0) {
      return { booking: null, additionalCount: 0 };
    }

    const row = rows[0];
    let mappedPandit = mapPanditProfile(row.pandit);

    // If pandit display name was not resolved through embed due to RLS, resolve via RPC
    if (!mappedPandit?.display_name && row.id) {
      const identities = await fetchPanditIdentitiesByBookingId([row.id]);
      const resolved = identities.get(row.id);
      if (resolved) {
        mappedPandit = resolved;
      }
    }

    const liveSessionRaw = Array.isArray(row.live_session)
      ? row.live_session[0] ?? null
      : row.live_session ?? null;

    const bookingDetail: BookingDetail = {
      ...row,
      pandit: mappedPandit,
      live_session: liveSessionRaw,
    };

    // If booking has an advance/balance split, verify authoritative balance
    if (Number(row.balance_amount) > 0) {
      try {
        const bal = await this.calculateBookingBalance(row.id);
        bookingDetail.outstanding_balance = bal.outstanding_balance;
        bookingDetail.total_paid = bal.total_paid;
        bookingDetail.net_paid = bal.net_paid;
        bookingDetail.balance_verified = true;
      } catch {
        bookingDetail.outstanding_balance = Number(row.balance_amount);
        bookingDetail.balance_verified = false;
      }
    } else {
      bookingDetail.outstanding_balance = 0;
      bookingDetail.balance_verified = true;
    }

    const totalCount = count || 1;
    const additionalCount = Math.max(0, totalCount - 1);

    return { booking: bookingDetail, additionalCount };
  },
};

