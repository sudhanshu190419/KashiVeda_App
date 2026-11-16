// __tests__/pandit_balance_verification.test.tsx
// F-2: the Pandit booking detail must never present the static creation-time allocation
// (bookings.balance_amount) as the outstanding balance, and must never turn an unknown or
// malformed balance into zero.
import React from "react";
import { Alert } from "react-native";
import ReactTestRenderer, { act } from "react-test-renderer";
import { PanditBookingDetailsScreen } from "../src/features/pandit/screens/PanditBookingDetailsScreen.tsx";
import { panditService } from "../src/features/pandit/services/panditService.ts";
import { Button } from "../src/shared/components/ui/index.ts";
import { supabase } from "../src/infrastructure/supabase/client.ts";

jest.setTimeout(15000);

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockRouteParams: any = { bookingId: "bk-f2-1" };

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({ navigate: mockNavigate, goBack: mockGoBack, replace: jest.fn() }),
    useRoute: () => ({ params: mockRouteParams }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => cb(), [cb]);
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

const bookingRow = {
  id: "bk-f2-1",
  booking_number: "KV-BK-20261010-F2F2F2",
  customer_id: "user-cust-1",
  pandit_id: "pandit-1",
  puja_service_id: "puja-1",
  service_mode: "remote",
  status: "confirmed",
  scheduled_start_at: "2026-10-10T10:00:00+05:30",
  scheduled_end_at: "2026-10-10T11:30:00+05:30",
  price_snapshot: 90000,
  currency: "INR",
  advance_amount: 45000,
  balance_amount: 45000, // static allocation: must never be shown as outstanding
  total_amount: 90000,
  reschedule_count: 0,
  confirmed_at: "2026-10-06T10:00:00Z",
  completed_at: null,
  created_at: "2026-10-06T09:00:00Z",
  updated_at: "2026-10-06T10:00:00Z",
  puja_service: {
    id: "puja-1",
    name: "Maha Rudrabhishek Puja",
    description: "Sacred Shiva Ritual",
    default_duration_minutes: 90,
  },
  customer: { id: "user-cust-1", display_name: "Devotee", phone: null, avatar_url: null },
};

const panditBooking = (overrides: Record<string, any> = {}) => ({
  ...bookingRow,
  line_items: [],
  location: undefined,
  payout: null,
  ...overrides,
});

function mockDb(rpcResponse: { data: any; error: any }) {
  jest.spyOn(supabase, "from").mockImplementation(((table: string) => {
    if (table === "bookings") {
      return {
        select: () => ({ eq: () => ({ single: async () => ({ data: bookingRow, error: null }) }) }),
      };
    }
    if (table === "booking_service_locations") {
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      };
    }
    if (table === "booking_line_items") {
      return {
        select: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) }),
      };
    }
    if (table === "pandit_payouts") {
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      };
    }
    return {} as any;
  }) as any);
  jest.spyOn(supabase, "rpc").mockResolvedValue(rpcResponse as any);
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("F-2 — panditService.fetchPanditBookingDetail balance verification", () => {
  test("RPC error yields an UNKNOWN balance, never the static balance_amount", async () => {
    mockDb({ data: null, error: { message: "permission denied for function", code: "42501" } });

    const result = await panditService.fetchPanditBookingDetail("bk-f2-1");

    expect(result.outstanding_balance).toBeNull();
    expect(result.total_paid).toBeNull();
    expect(result.net_paid).toBeNull();
    expect(result.total_refunded).toBeNull();
    expect(result.balance_verified).toBe(false);
    expect(result.balance_error).toBe("permission denied for function");
    // The static column is still present on the row, but it is not the outstanding balance.
    expect(result.balance_amount).toBe(45000);
  });

  test("missing outstanding_balance field is unknown, not zero", async () => {
    mockDb({ data: { total_paid: 90000, booking_id: "bk-f2-1" }, error: null });

    const result = await panditService.fetchPanditBookingDetail("bk-f2-1");

    expect(result.outstanding_balance).toBeNull();
    expect(result.balance_verified).toBe(false);
    expect(result.balance_error).toBeTruthy();
  });

  test.each([
    ["non-numeric string", { outstanding_balance: "abc" }],
    ["empty string", { outstanding_balance: "" }],
    ["object payload", { outstanding_balance: { value: 0 } }],
    ["NaN value", { outstanding_balance: NaN }],
  ])("malformed balance (%s) is unknown, not zero", async (_label, payload) => {
    mockDb({ data: payload, error: null });

    const result = await panditService.fetchPanditBookingDetail("bk-f2-1");

    expect(result.outstanding_balance).toBeNull();
    expect(result.balance_verified).toBe(false);
  });

  test("verified zero balance stays zero", async () => {
    mockDb({
      data: {
        booking_id: "bk-f2-1",
        total_amount: 90000,
        total_paid: 90000,
        net_paid: 90000,
        total_refunded: 0,
        outstanding_balance: 0,
      },
      error: null,
    });

    const result = await panditService.fetchPanditBookingDetail("bk-f2-1");

    expect(result.outstanding_balance).toBe(0);
    expect(result.balance_verified).toBe(true);
    expect(result.total_paid).toBe(90000);
    expect(result.balance_error).toBeNull();
  });

  test("verified positive balance is passed through", async () => {
    mockDb({
      data: { outstanding_balance: 500, total_paid: 89500, net_paid: 89500, total_refunded: 0 },
      error: null,
    });

    const result = await panditService.fetchPanditBookingDetail("bk-f2-1");

    expect(result.outstanding_balance).toBe(500);
    expect(result.balance_verified).toBe(true);
  });

  test("numeric strings are accepted (PostgREST numeric serialization)", async () => {
    mockDb({ data: { outstanding_balance: "1250.50", total_paid: "0" }, error: null });

    const result = await panditService.fetchPanditBookingDetail("bk-f2-1");

    expect(result.outstanding_balance).toBe(1250.5);
    expect(result.balance_verified).toBe(true);
  });
});

describe("F-2 — PanditBookingDetailsScreen unknown-balance UI", () => {
  const render = async (booking: any) => {
    jest.spyOn(panditService, "fetchPanditBookingDetail").mockResolvedValue(booking);
    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<PanditBookingDetailsScreen />);
    });
    return tree;
  };

  test("unverified balance shows 'could not be verified', never ₹45,000.00 or 'Eligible for Completion'", async () => {
    const tree = await render(
      panditBooking({
        outstanding_balance: null,
        total_paid: null,
        net_paid: null,
        total_refunded: null,
        balance_verified: false,
        balance_error: "Booking balance could not be verified.",
      })
    );

    const str = extractAllText(tree.toJSON());
    expect(str).toContain("Balance could not be verified");
    expect(str).toContain("Not verified");
    expect(str).toContain("Refresh Payment Status");
    expect(str).not.toContain("₹45,000.00");
    expect(str).not.toContain("Eligible for Completion");
    expect(str).not.toContain("Devotee Balance Settlement Pending");
  });

  test("completion is disabled while the balance is unverified and the guard explains why", async () => {
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const tree = await render(
      panditBooking({
        outstanding_balance: null,
        total_paid: null,
        balance_verified: false,
        balance_error: "Booking balance could not be verified.",
      })
    );

    const completeButton = tree.root
      .findAllByType(Button)
      .find((node: any) => String(node.props.title).includes("Mark Ritual as Completed"));
    expect(completeButton).toBeTruthy();
    expect(completeButton.props.disabled).toBe(true);

    act(() => {
      completeButton.props.onPress();
    });
    expect(alertSpy).toHaveBeenCalledWith("Balance Not Verified", expect.any(String));
    expect(alertSpy).not.toHaveBeenCalledWith("Settlement Required", expect.any(String));
  });

  test("NaN-like payload never renders as settled", async () => {
    const tree = await render(
      panditBooking({
        outstanding_balance: "abc",
        total_paid: null,
        balance_verified: false,
        balance_error: "Booking balance could not be verified.",
      })
    );

    const str = extractAllText(tree.toJSON());
    expect(str).toContain("Balance could not be verified");
    expect(str).not.toContain("Full Ritual Dakshina Paid & Cleared");
  });

  test("verified settled booking shows cleared badge despite a ₹45,000 static allocation", async () => {
    const tree = await render(
      panditBooking({
        outstanding_balance: 0,
        total_paid: 90000,
        net_paid: 90000,
        total_refunded: 0,
        balance_verified: true,
        balance_error: null,
      })
    );

    const str = extractAllText(tree.toJSON());
    expect(str).toContain("Full Ritual Dakshina Paid & Cleared");
    expect(str).not.toContain("₹45,000.00");
    expect(str).not.toContain("Balance could not be verified");
  });

  test("verified outstanding balance is shown and blocks completion", async () => {
    const tree = await render(
      panditBooking({
        outstanding_balance: 500,
        total_paid: 89500,
        net_paid: 89500,
        total_refunded: 0,
        balance_verified: true,
        balance_error: null,
      })
    );

    const str = extractAllText(tree.toJSON());
    expect(str).toContain("₹500.00");
    expect(str).toContain("Devotee Balance Settlement Pending");
    expect(str).toContain("Refresh Payment Status");
  });
});
