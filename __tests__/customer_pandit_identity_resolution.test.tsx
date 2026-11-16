// __tests__/customer_pandit_identity_resolution.test.tsx
//
// SCOPE: These are MOCKED unit/component tests. Supabase PostgREST responses and the
// get_customer_booking_pandit_identities RPC are stubbed, so the RLS/ownership guarantees
// asserted here come from the mocked return shape, NOT from a real database.
// The real RLS behaviour of migration 073 must be verified separately against a database
// (see the migration header and the report).

import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { bookingService } from "../src/features/booking/services/bookingService.ts";
import { BookingDetailsScreen } from "../src/features/booking/screens/BookingDetailsScreen.tsx";
import { supabase } from "../src/infrastructure/supabase/client.ts";

const IDENTITY_RPC = "get_customer_booking_pandit_identities";
const BALANCE_RPC = "calculate_booking_balance";

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({
      navigate: mockNavigate,
      replace: jest.fn(),
      goBack: mockGoBack,
    }),
    useRoute: () => ({ params: { bookingId: "bk-prod-1" } }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => {
        return cb();
      }, [cb]);
    },
  };
});

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock("react-native-encrypted-storage", () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
  removeItem: jest.fn(() => Promise.resolve()),
  clear: jest.fn(() => Promise.resolve()),
}));

function extractAllText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractAllText).join(" ");
  if (node.children) return extractAllText(node.children);
  return "";
}

const bookingRow = (overrides: Record<string, any> = {}) => ({
  id: "bk-prod-1",
  booking_number: "KV-BK-20261112-72EEF8",
  customer_id: "cust-1",
  pandit_id: "b220de15-7234-4df6-b6a9-8506b6f37962",
  puja_service_id: "puja-1",
  service_mode: "home",
  status: "confirmed",
  scheduled_start_at: "2026-11-14T09:00:00+05:30",
  scheduled_end_at: "2026-11-14T10:00:00+05:30",
  price_snapshot: 2100,
  currency: "INR",
  advance_percent: 10,
  advance_amount: 210,
  balance_amount: 1890,
  total_amount: 2100,
  reschedule_count: 0,
  created_at: "2026-11-12T09:00:00+05:30",
  updated_at: "2026-11-12T09:00:00+05:30",
  puja_service: { id: "puja-1", name: "Kashi Rudrabhishek" },
  pandit: null,
  location: null,
  ...overrides,
});

/** Stub the bookings + booking_line_items reads used by fetchBookingDetail. */
function mockDetailQueries(row: any) {
  return jest.spyOn(supabase, "from").mockImplementation((table: string) => {
    if (table === "bookings") {
      return {
        select: () => ({
          eq: () => ({ single: () => Promise.resolve({ data: row, error: null }) }),
        }),
      } as any;
    }
    return {
      select: () => ({
        eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }),
      }),
    } as any;
  });
}

/** Stub the bookings list read used by fetchCustomerBookings. */
function mockHistoryQuery(rows: any[]) {
  return jest.spyOn(supabase, "from").mockImplementation((table: string) => {
    if (table === "bookings") {
      return {
        select: () => ({
          eq: () => ({
            order: () => ({
              range: () => Promise.resolve({ data: rows, count: rows.length, error: null }),
            }),
          }),
        }),
      } as any;
    }
    return {} as any;
  });
}

function mockRpc(identityResponse: { data?: any; error?: any }) {
  return jest
    .spyOn(supabase, "rpc")
    .mockImplementation((fn: string): any => {
      if (fn === IDENTITY_RPC) {
        return Promise.resolve(identityResponse);
      }
      if (fn === BALANCE_RPC) {
        return Promise.resolve({
          data: {
            outstanding_balance: 0,
            total_amount: 2100,
            total_paid: 2100,
            net_paid: 2100,
            total_refunded: 0,
          },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });
}

const identityCalls = (spy: jest.SpyInstance) =>
  spy.mock.calls.filter((call) => call[0] === IDENTITY_RPC);

describe("Customer Pandit identity resolution (mocked)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  // 1. Populated embedded Pandit name requires no additional RPC.
  test("1. embedded Pandit name is used as-is with no identity RPC call", async () => {
    const fromSpy = mockDetailQueries(
      bookingRow({
        pandit: {
          id: "b220de15-7234-4df6-b6a9-8506b6f37962",
          profiles: { display_name: "ritu sharma", avatar_url: "https://avatar/ritu.png", phone: null },
        },
      })
    );
    const rpcSpy = mockRpc({ data: [], error: null });

    const booking = await bookingService.fetchBookingDetail("bk-prod-1");

    expect(booking.pandit?.display_name).toBe("ritu sharma");
    expect(booking.pandit?.avatar_url).toBe("https://avatar/ritu.png");
    expect(identityCalls(rpcSpy)).toHaveLength(0);

    fromSpy.mockRestore();
  });

  // 2. Null embedded Pandit with pandit_id resolves through the new RPC.
  test("2. null embedded Pandit resolves via get_customer_booking_pandit_identities", async () => {
    const fromSpy = mockDetailQueries(bookingRow({ pandit: null }));
    const rpcSpy = mockRpc({
      data: [
        {
          booking_id: "bk-prod-1",
          pandit_id: "b220de15-7234-4df6-b6a9-8506b6f37962",
          display_name: "ritu sharma",
          avatar_url: null,
        },
      ],
      error: null,
    });

    const booking = await bookingService.fetchBookingDetail("bk-prod-1");

    expect(identityCalls(rpcSpy)).toHaveLength(1);
    expect(rpcSpy).toHaveBeenCalledWith(IDENTITY_RPC, { p_booking_ids: ["bk-prod-1"] });
    expect(booking.pandit?.display_name).toBe("ritu sharma");
    expect(booking.pandit?.id).toBe("b220de15-7234-4df6-b6a9-8506b6f37962");
    // Other booking fields are untouched by the merge.
    expect(booking.booking_number).toBe("KV-BK-20261112-72EEF8");
    expect(booking.total_amount).toBe(2100);

    fromSpy.mockRestore();
  });

  // 4. Booking history resolves multiple Pandit names using ONE batched RPC.
  test("4. booking history resolves several Pandit names in a single batched RPC", async () => {
    jest.spyOn(supabase.auth, "getUser").mockResolvedValue({
      data: { user: { id: "cust-1" } as any },
      error: null,
    } as any);

    const fromSpy = mockHistoryQuery([
      bookingRow({
        id: "bk-a",
        pandit: {
          id: "p-a",
          profiles: { display_name: "Acharya Embedded", avatar_url: null, phone: null },
        },
      }),
      bookingRow({ id: "bk-b", pandit: null }),
      bookingRow({ id: "bk-c", pandit: null }),
    ]);
    const rpcSpy = mockRpc({
      data: [
        { booking_id: "bk-b", pandit_id: "p-b", display_name: "Acharya Batch B", avatar_url: null },
        { booking_id: "bk-c", pandit_id: "p-c", display_name: "Acharya Batch C", avatar_url: null },
      ],
      error: null,
    });

    const result = await bookingService.fetchCustomerBookings();

    expect(identityCalls(rpcSpy)).toHaveLength(1);
    expect(rpcSpy).toHaveBeenCalledWith(IDENTITY_RPC, { p_booking_ids: ["bk-b", "bk-c"] });
    expect(result.bookings.map((b) => b.pandit?.display_name)).toEqual([
      "Acharya Embedded",
      "Acharya Batch B",
      "Acharya Batch C",
    ]);

    fromSpy.mockRestore();
  });

  // 5. A booking belonging to another customer never returns Pandit identity.
  test("5. foreign booking gets no identity when the RPC returns no owned rows", async () => {
    const fromSpy = mockDetailQueries(bookingRow({ id: "bk-foreign", pandit: null }));
    const rpcSpy = mockRpc({ data: [], error: null }); // server-side ownership filter

    const booking = await bookingService.fetchBookingDetail("bk-foreign");

    expect(identityCalls(rpcSpy)).toHaveLength(1);
    expect(booking.pandit).toBeNull();
    expect(booking.booking_number).toBe("KV-BK-20261112-72EEF8");

    fromSpy.mockRestore();
  });

  // 6. A missing/inactive Pandit profile does not break booking loading.
  test("6. missing Pandit profile returns the booking with no identity", async () => {
    const fromSpy = mockDetailQueries(bookingRow({ pandit: null }));
    // LEFT JOINs yield a row with NULL identity for a missing/inactive profile.
    const rpcSpy = mockRpc({
      data: [
        {
          booking_id: "bk-prod-1",
          pandit_id: "b220de15-7234-4df6-b6a9-8506b6f37962",
          display_name: null,
          avatar_url: null,
        },
      ],
      error: null,
    });

    const booking = await bookingService.fetchBookingDetail("bk-prod-1");

    expect(booking.id).toBe("bk-prod-1");
    expect(booking.puja_service?.name).toBe("Kashi Rudrabhishek");
    expect(booking.pandit?.display_name ?? null).toBeNull();
    expect(rpcSpy).toHaveBeenCalled();

    fromSpy.mockRestore();
  });

  // 7. An RPC failure does not break booking loading.
  test("7. identity RPC failure still returns the booking", async () => {
    const fromSpy = mockDetailQueries(bookingRow({ pandit: null }));
    const rpcSpy = mockRpc({ data: null, error: { message: "permission denied for function" } });

    const booking = await bookingService.fetchBookingDetail("bk-prod-1");

    expect(booking.id).toBe("bk-prod-1");
    expect(booking.pandit).toBeNull();
    expect(identityCalls(rpcSpy)).toHaveLength(1);

    fromSpy.mockRestore();
  });

  test("7b. a thrown identity RPC still returns the booking", async () => {
    const fromSpy = mockDetailQueries(bookingRow({ pandit: null }));
    jest.spyOn(supabase, "rpc").mockImplementation((fn: string): any => {
      if (fn === IDENTITY_RPC) throw new Error("network down");
      return Promise.resolve({ data: { outstanding_balance: 0 }, error: null });
    });

    const booking = await bookingService.fetchBookingDetail("bk-prod-1");
    expect(booking.id).toBe("bk-prod-1");

    fromSpy.mockRestore();
  });

  // 3. The resolved name is rendered in BookingDetailsScreen.
  test("3. BookingDetailsScreen renders the resolved assigned Pandit name", async () => {
    jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue({
      ...(bookingRow() as any),
      pandit: { id: "b220de15-7234-4df6-b6a9-8506b6f37962", display_name: "ritu sharma", avatar_url: null, phone: null },
    });

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
    });

    const text = extractAllText(renderer!.toJSON());
    expect(text).toContain("ritu sharma");
    expect(text).not.toContain("Verified Priest");
  });

  // 8. The Muhurat card never displays the hardcoded fabricated name.
  test("8. rescheduled booking with unknown Pandit shows a neutral fallback, never a fabricated name", async () => {
    jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue({
      ...(bookingRow({ status: "rescheduled" }) as any),
      pandit: null,
    });

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
    });

    const text = extractAllText(renderer!.toJSON());
    expect(text).toContain("Pandit details unavailable");
    expect(text).not.toContain("Pt. Ramkrishna Shastri");
    expect(text).not.toContain("Verified Priest");
  });

  test("8b. Muhurat card uses the real assigned Pandit name when available", async () => {
    jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue({
      ...(bookingRow({ status: "rescheduled" }) as any),
      pandit: { id: "p-1", display_name: "ritu sharma", avatar_url: null, phone: null },
    });

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
    });

    const text = extractAllText(renderer!.toJSON());
    expect(text).toContain("ritu sharma");
    expect(text).not.toContain("Pt. Ramkrishna Shastri");
  });
});
