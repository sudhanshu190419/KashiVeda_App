// __tests__/pandit_booking_detail_refresh.test.tsx
// F-5: the Pandit booking detail must reload when the screen regains focus, must never let an
// older in-flight response overwrite newer data, and must keep already-loaded details visible
// when a refresh fails.
import React from "react";
import { Alert, AppState } from "react-native";
import ReactTestRenderer, { act } from "react-test-renderer";
import { Button } from "../src/shared/components/ui/index.ts";
import { PanditBookingDetailsScreen } from "../src/features/pandit/screens/PanditBookingDetailsScreen.tsx";
import { panditService } from "../src/features/pandit/services/panditService.ts";

jest.setTimeout(15000);

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockFocusCallbacks: Array<() => void | (() => void)> = [];
const mockFocusCleanups: Array<() => void> = [];
const mockAppStateHandlers: Array<(state: string) => void> = [];
const mockAppStateRemove = jest.fn();

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({ navigate: mockNavigate, goBack: mockGoBack, replace: jest.fn() }),
    useRoute: () => ({ params: { bookingId: "bk-f5-1" } }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => {
        mockFocusCallbacks.push(cb);
        const cleanup = cb();
        mockFocusCleanups.push(typeof cleanup === "function" ? cleanup : () => {});
        return () => {
          const index = mockFocusCallbacks.indexOf(cb);
          if (index >= 0) {
            mockFocusCallbacks.splice(index, 1);
            mockFocusCleanups.splice(index, 1);
          }
          if (typeof cleanup === "function") cleanup();
        };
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

const treeText = (tree: any) => extractAllText(tree.toJSON());

function findByLabel(tree: any, label: string): any {
  const matches = tree.root.findAll(
    (node: any) => node.props && node.props.accessibilityLabel === label && node.props.onPress
  );
  return matches[0];
}

const bookingWith = (overrides: Record<string, any> = {}) =>
  ({
    id: "bk-f5-1",
    booking_number: "KV-BK-20261010-F5F5F5",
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
    balance_amount: 45000,
    total_amount: 90000,
    reschedule_count: 0,
    completed_at: null,
    created_at: "2026-10-06T09:00:00Z",
    updated_at: "2026-10-06T10:00:00Z",
    puja_service: { id: "puja-1", name: "Maha Rudrabhishek Puja", description: "Sacred Shiva Ritual" },
    customer: { id: "user-cust-1", display_name: "Devotee Sharma", phone: null, avatar_url: null },
    line_items: [],
    location: undefined,
    payout: null,
    outstanding_balance: 45000,
    total_paid: 45000,
    net_paid: 45000,
    total_refunded: 0,
    balance_verified: true,
    balance_error: null,
    ...overrides,
  }) as any;

const settledBooking = () =>
  bookingWith({ outstanding_balance: 0, total_paid: 90000, net_paid: 90000 });

const completedBooking = () =>
  bookingWith({
    status: "completed",
    completed_at: "2026-10-10T12:00:00+05:30",
    outstanding_balance: 0,
    total_paid: 90000,
    net_paid: 90000,
  });

const pressCompleteRitual = async (tree: any) => {
  const completeButton = tree.root
    .findAllByType(Button)
    .find((node: any) => String(node.props.title).includes("Mark Ritual as Completed"));
  expect(completeButton).toBeTruthy();
  await act(async () => {
    completeButton.props.onPress();
  });

  const confirm = findByLabel(tree, "Yes, Complete Ritual");
  expect(confirm).toBeTruthy();
  await act(async () => {
    confirm.props.onPress();
  });
};

const deferred = () => {
  let resolve: (value: any) => void = () => {};
  let reject: (error: any) => void = () => {};
  const promise = new Promise<any>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const renderScreen = async () => {
  let tree: any;
  await act(async () => {
    tree = ReactTestRenderer.create(<PanditBookingDetailsScreen />);
  });
  return tree;
};

// Simulates the screen regaining navigation focus (return from live session / refocus).
const triggerFocus = async () => {
  await act(async () => {
    mockFocusCallbacks.forEach((cb) => cb());
  });
};

// Simulates navigating away from the screen without unmounting it.
const blurScreen = async () => {
  await act(async () => {
    mockFocusCleanups.forEach((cleanup) => cleanup());
  });
};

const emitAppState = async (nextState: string) => {
  await act(async () => {
    mockAppStateHandlers.forEach((handler) => handler(nextState));
  });
};

const backgroundThenResume = async () => {
  await emitAppState("background");
  await emitAppState("active");
};

beforeEach(() => {
  mockAppStateHandlers.length = 0;
  mockAppStateRemove.mockClear();
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation(((_type: string, handler: any) => {
      mockAppStateHandlers.push(handler);
      return { remove: mockAppStateRemove } as any;
    }) as any);
});

afterEach(() => {
  jest.restoreAllMocks();
  mockFocusCallbacks.length = 0;
  mockFocusCleanups.length = 0;
});

describe("F-5 — Pandit booking detail refresh on focus", () => {
  test("regaining focus refetches and renders the devotee's current settlement state", async () => {
    const spy = jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith())
      .mockResolvedValueOnce(settledBooking());

    const tree = await renderScreen();
    expect(treeText(tree)).toContain("Devotee Balance Settlement Pending");

    await triggerFocus();

    expect(spy).toHaveBeenCalledTimes(2);
    expect(treeText(tree)).toContain("Full Ritual Dakshina Paid");
    expect(treeText(tree)).not.toContain("Devotee Balance Settlement Pending");
  });

  test("a focus refresh keeps the loaded details on screen instead of showing the loader", async () => {
    jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith());

    const tree = await renderScreen();

    const second = deferred();
    (panditService.fetchPanditBookingDetail as jest.Mock).mockImplementationOnce(
      () => second.promise
    );

    await triggerFocus();

    const whileRefreshing = treeText(tree);
    expect(whileRefreshing).not.toContain("Loading ritual booking details");
    expect(whileRefreshing).toContain("Devotee Sharma");

    await act(async () => {
      second.resolve(settledBooking());
    });
    expect(treeText(tree)).toContain("Full Ritual Dakshina Paid");
  });

  test("the refresh control reports the in-flight refresh and cannot be tapped twice", async () => {
    jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith());

    const tree = await renderScreen();
    expect(treeText(tree)).toContain("Refresh Payment Status");

    const second = deferred();
    (panditService.fetchPanditBookingDetail as jest.Mock).mockImplementationOnce(
      () => second.promise
    );

    await triggerFocus();

    // Busy state replaces the label, so a second tap opportunity is removed.
    expect(treeText(tree)).not.toContain("🔄 Refresh Payment Status");

    await act(async () => {
      second.resolve(settledBooking());
    });
    expect(treeText(tree)).toContain("Full Ritual Dakshina Paid");
  });

  test("a pre-completion response that lands late cannot overwrite the post-completion data", async () => {
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(panditService, "markBookingCompleted").mockResolvedValue(undefined as any);
    const spy = jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(settledBooking());

    const tree = await renderScreen();

    // A detail fetch is still running when the ritual is completed.
    const stale = deferred();
    spy.mockImplementationOnce(() => stale.promise).mockResolvedValueOnce(completedBooking());
    await triggerFocus();

    await pressCompleteRitual(tree);
    expect(panditService.markBookingCompleted).toHaveBeenCalledTimes(1);

    // The follow-up fetch has not run yet, so the stale payload must not be rendered as truth...
    await act(async () => {
      stale.resolve(settledBooking());
    });

    // ...and the queued post-completion refresh is what the Pandit ends up seeing.
    expect(spy).toHaveBeenCalledTimes(3);
    expect(treeText(tree)).toContain("Ritual Completed");
    expect(treeText(tree)).not.toContain("Devotee Balance Settlement Pending");
  });

  test("a stale failure cannot hide a newer successful refresh", async () => {
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(panditService, "markBookingCompleted").mockResolvedValue(undefined as any);
    const spy = jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(settledBooking());

    const tree = await renderScreen();

    const stale = deferred();
    spy.mockImplementationOnce(() => stale.promise).mockResolvedValueOnce(completedBooking());
    await triggerFocus();

    await pressCompleteRitual(tree);

    await act(async () => {
      stale.reject(new Error("network request failed"));
    });

    expect(spy).toHaveBeenCalledTimes(3);
    expect(treeText(tree)).toContain("Ritual Completed");
    expect(treeText(tree)).not.toContain("Could not refresh ritual details");
  });

  test("a failed focus refresh keeps the details visible with a retry, not a 'not found' screen", async () => {
    const spy = jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith())
      .mockRejectedValueOnce(new Error("Booking record not found or access restricted."));

    const tree = await renderScreen();

    await triggerFocus();

    const failed = treeText(tree);
    expect(failed).toContain("Could not refresh ritual details");
    expect(failed).not.toContain("Booking Not Found");
    expect(failed).toContain("Devotee Sharma");

    spy.mockResolvedValueOnce(settledBooking());
    await act(async () => {
      findByLabel(tree, "Retry Refresh").props.onPress();
    });

    expect(spy).toHaveBeenCalledTimes(3);
    expect(treeText(tree)).not.toContain("Could not refresh ritual details");
    expect(treeText(tree)).toContain("Full Ritual Dakshina Paid");
  });

  test("a focus refresh that cannot verify the balance stays unverified and never reads as zero", async () => {
    jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith())
      .mockResolvedValueOnce(
        bookingWith({
          outstanding_balance: null,
          total_paid: null,
          balance_verified: false,
          balance_error: "permission denied for function",
        })
      );

    const tree = await renderScreen();
    await triggerFocus();

    const text = treeText(tree);
    expect(text).toContain("Balance could not be verified");
    expect(text).toContain("Not verified");
    expect(text).not.toContain("Full Ritual Dakshina Paid");
    expect(text).not.toContain("₹0.00");
  });
});

describe("F-5 — request coordination and app resume", () => {
  test("app resume while the screen is focused refreshes the booking", async () => {
    const spy = jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith())
      .mockResolvedValueOnce(settledBooking());

    const tree = await renderScreen();
    expect(treeText(tree)).toContain("Devotee Balance Settlement Pending");

    await backgroundThenResume();

    expect(spy).toHaveBeenCalledTimes(2);
    expect(treeText(tree)).toContain("Full Ritual Dakshina Paid");
  });

  test("app resume after the screen lost focus does not refresh", async () => {
    const spy = jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith());

    const tree = await renderScreen();
    await blurScreen();

    await backgroundThenResume();

    expect(spy).toHaveBeenCalledTimes(1);
    // The stale payload stays on screen; nothing was fetched behind the scenes.
    expect(treeText(tree)).toContain("Devotee Balance Settlement Pending");
  });

  test("a manual refresh and an app resume that overlap produce a single request", async () => {
    const spy = jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith());

    const tree = await renderScreen();

    const manual = deferred();
    spy.mockImplementationOnce(() => manual.promise);

    await act(async () => {
      findByLabel(tree, "Refresh Payment Status").props.onPress();
    });
    await backgroundThenResume();

    expect(spy).toHaveBeenCalledTimes(2);

    await act(async () => {
      manual.resolve(settledBooking());
    });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(treeText(tree)).toContain("Full Ritual Dakshina Paid");
  });

  test("focus and app resume arriving together do not double-fetch", async () => {
    const spy = jest.spyOn(panditService, "fetchPanditBookingDetail");

    const initial = deferred();
    spy.mockImplementationOnce(() => initial.promise);

    await renderScreen();
    await backgroundThenResume();

    expect(spy).toHaveBeenCalledTimes(1);

    await act(async () => {
      initial.resolve(bookingWith());
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("a refresh requested after a committed cancellation is not lost while a fetch is running", async () => {
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const cancelSpy = jest
      .spyOn(panditService, "cancelBooking")
      .mockResolvedValue(undefined as any);
    const spy = jest
      .spyOn(panditService, "fetchPanditBookingDetail")
      .mockResolvedValueOnce(bookingWith());

    const tree = await renderScreen();

    // A focus refresh is still in flight when the Pandit cancels the ritual.
    const inFlight = deferred();
    spy
      .mockImplementationOnce(() => inFlight.promise)
      .mockResolvedValueOnce(
        bookingWith({
          status: "cancelled",
          customer: {
            id: "user-cust-1",
            display_name: "Devotee Post Cancel",
            phone: null,
            avatar_url: null,
          },
        })
      );
    await triggerFocus();

    const cancelButton = tree.root
      .findAllByType(Button)
      .find((node: any) => String(node.props.title).includes("Cancel Ritual"));
    expect(cancelButton).toBeTruthy();
    await act(async () => {
      cancelButton.props.onPress();
    });

    const confirmCancel = findByLabel(tree, "Yes, Cancel and Refund Devotee");
    expect(confirmCancel).toBeTruthy();
    await act(async () => {
      confirmCancel.props.onPress();
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    // The pre-cancellation payload arrives late and must not satisfy the post-mutation refresh.
    await act(async () => {
      inFlight.resolve(bookingWith());
    });

    expect(spy).toHaveBeenCalledTimes(3);
    expect(treeText(tree)).toContain("Devotee Post Cancel");
    expect(treeText(tree)).not.toContain("Could not refresh ritual details");
  });
});
