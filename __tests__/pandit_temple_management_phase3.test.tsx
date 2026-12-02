// __tests__/pandit_temple_management_phase3.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { PanditDashboardScreen } from "../src/features/pandit/screens/PanditDashboardScreen.tsx";
import { PanditTemplesScreen } from "../src/features/pandit/screens/PanditTemplesScreen.tsx";
import { PanditAddTempleModal } from "../src/features/pandit/components/PanditAddTempleModal.tsx";
import { panditTempleService } from "../src/features/pandit/services/panditTempleService.ts";
import {
  PanditTempleAssociation,
  PanditTempleEligiblePuja,
} from "../src/features/pandit/types/temple.types.ts";
import { Temple } from "../src/features/booking/types/booking.types.ts";
import { supabase } from "../src/infrastructure/supabase/client.ts";

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const mockPanditProfile = {
  id: "pandit-shastri-uuid-1",
  user_id: "user-p-1",
  display_name: "Acharya Ram Shastri",
  verification_status: "approved",
  public_status: "available",
};

jest.mock("../src/features/auth/AuthContext.tsx", () => ({
  useAuth: () => ({
    panditProfile: mockPanditProfile,
    user: { id: "user-p-1" },
    session: { access_token: "mock-token", user: { id: "user-p-1" } },
  }),
}));

const mockNavigate = jest.fn();
jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    useNavigation: () => ({
      navigate: mockNavigate,
      goBack: jest.fn(),
    }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => {
        cb();
      }, [cb]);
    },
  };
});

jest.mock("../src/features/pandit/hooks/usePanditDashboard.ts", () => ({
  usePanditDashboard: () => ({
    summary: {
      pandit: {
        id: "pandit-shastri-uuid-1",
        display_name: "Acharya Ram Shastri",
        verification_status: "approved",
        public_status: "available",
      },
      todayBookingsCount: 2,
      upcomingBookingsCount: 5,
      completedBookingsCount: 42,
      todayBookings: [],
      nextBooking: null,
      verifiedBankAccount: true,
      serviceLocationConfigured: true,
    },
    loading: false,
    refreshing: false,
    error: null,
    refresh: jest.fn(),
  }),
}));

describe("Pandit Temple Management & Pricing Phase 3 Suite", () => {
  const panditId = "pandit-shastri-uuid-1";
  const userId = "user-p-1";

  const templeA: Temple = {
    id: "temple-kashi-vishwanath-uuid",
    name: "Kashi Vishwanath Temple",
    city: "Varanasi",
    state: "Uttar Pradesh",
    is_active: true,
    created_at: new Date().toISOString(),
  };

  const templeB: Temple = {
    id: "temple-sankat-mochan-uuid",
    name: "Sankat Mochan Temple",
    city: "Varanasi",
    state: "Uttar Pradesh",
    is_active: true,
    created_at: new Date().toISOString(),
  };

  const templeC: Temple = {
    id: "temple-annapurna-uuid",
    name: "Maa Annapurna Mandir",
    city: "Varanasi",
    state: "Uttar Pradesh",
    is_active: true,
    created_at: new Date().toISOString(),
  };

  const eligiblePujas: PanditTempleEligiblePuja[] = [
    {
      id: "ppp-1",
      pandit_id: panditId,
      puja_service_id: "puja-rudrabhishek-uuid",
      is_active: true,
      puja_service: {
        id: "puja-rudrabhishek-uuid",
        name: "Rudrabhishek",
        description: "Sacred Shiva abhishekam",
        default_duration_minutes: 60,
        is_active: true,
        allowed_modes: ["temple", "home"],
      },
    },
    {
      id: "ppp-2",
      pandit_id: panditId,
      puja_service_id: "puja-satyanarayan-uuid",
      is_active: true,
      puja_service: {
        id: "puja-satyanarayan-uuid",
        name: "Shri Satyanarayan Katha",
        description: "Lord Vishnu Katha",
        default_duration_minutes: 90,
        is_active: true,
        allowed_modes: ["temple", "home", "online"],
      },
    },
    {
      id: "ppp-3",
      pandit_id: panditId,
      puja_service_id: "puja-maha-mrityunjaya-uuid",
      is_active: true,
      puja_service: {
        id: "puja-maha-mrityunjaya-uuid",
        name: "Maha Mrityunjaya Jaap",
        description: "Maha Mrityunjaya chanting",
        default_duration_minutes: 120,
        is_active: true,
        allowed_modes: ["temple"],
      },
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    mockNavigate.mockReset();
    jest.spyOn(Alert, "alert").mockImplementation(() => {});

    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: {
        session: {
          access_token: "mock-token",
          user: { id: userId },
        },
      },
      error: null,
    } as any);

    jest.spyOn(panditTempleService, "resolveAuthenticatedPanditProfile").mockResolvedValue({
      id: panditId,
      user_id: userId,
    });
  });

  // =========================================================================
  // 1. Dashboard Navigation Entry Point
  // =========================================================================
  test("1. PanditDashboardScreen renders 'My Temples' action card and navigates to PanditTemples", async () => {
    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<PanditDashboardScreen />);
    });

    const root = renderer!.root;
    const myTemplesCard = root.findByProps({ testID: "pandit-dashboard-my-temples-card" });
    expect(myTemplesCard).toBeDefined();

    // Verify card content
    const allText = myTemplesCard.findAllByType("Text" as any).map((t) => t.props.children).flat();
    expect(allText).toContain("My Temples");

    // Press card and verify navigation
    await act(async () => {
      myTemplesCard.props.onPress();
    });

    expect(mockNavigate).toHaveBeenCalledWith("PanditTemples");
  });

  // =========================================================================
  // 2. Temple Associations Isolation & Status Distinction
  // =========================================================================
  test("2. PanditTemplesScreen renders Approved, Pending, and Rejected associations independently", async () => {
    const mockAssocs: PanditTempleAssociation[] = [
      {
        id: "assoc-approved-1",
        pandit_id: panditId,
        temple_id: templeA.id,
        status: "approved",
        is_active: true,
        created_at: new Date().toISOString(),
        temple: templeA,
      },
      {
        id: "assoc-pending-2",
        pandit_id: panditId,
        temple_id: templeB.id,
        status: "pending",
        is_active: true,
        created_at: new Date().toISOString(),
        temple: templeB,
        staged_offerings: {
          "puja-rudrabhishek-uuid": 2100,
          "puja-satyanarayan-uuid": 3100,
        },
      },
      {
        id: "assoc-rejected-3",
        pandit_id: panditId,
        temple_id: templeC.id,
        status: "rejected",
        is_active: true,
        rejection_reason: "Please adjust your proposed Dakshina for this Kshetra.",
        created_at: new Date().toISOString(),
        temple: templeC,
        staged_offerings: {
          "puja-maha-mrityunjaya-uuid": 5100,
        },
      },
    ];

    jest.spyOn(panditTempleService, "fetchMyTempleAssociations").mockResolvedValue(mockAssocs);
    jest.spyOn(panditTempleService, "fetchActiveTemples").mockResolvedValue([templeA, templeB, templeC]);
    jest.spyOn(panditTempleService, "fetchMyTempleRequests").mockResolvedValue([]);
    jest.spyOn(panditTempleService, "fetchTempleEligibleBasePujas").mockResolvedValue(eligiblePujas);

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<PanditTemplesScreen />);
    });

    const root = renderer!.root;

    // Check that all 3 temple names are rendered
    const textNodes = root.findAllByType("Text" as any).map((t) => t.props.children).flat().filter(Boolean);
    expect(textNodes).toContain("Kashi Vishwanath Temple");
    expect(textNodes).toContain("Sankat Mochan Temple");
    expect(textNodes).toContain("Maa Annapurna Mandir");

    // Check status labels
    expect(textNodes).toContain("Approved & Active");
    expect(textNodes).toContain("Pending Review");
    expect(textNodes).toContain("Rejected");

    // Verify Approved temple has "Configure Puja Pricing >"
    const configureBtnText = textNodes.some((txt) => String(txt).includes("Configure Puja Pricing"));
    expect(configureBtnText).toBe(true);

    // Verify Pending temple displays proposed offerings preview
    const pendingOfferingsText = textNodes.some((txt) => String(txt).includes("Proposed Ritual Offerings"));
    expect(pendingOfferingsText).toBe(true);

    // Verify Pending temple has "Cancel Request"
    const cancelRequestText = textNodes.some((txt) => String(txt).includes("Cancel Request"));
    expect(cancelRequestText).toBe(true);

    // Verify Rejected temple shows rejection reason feedback
    const feedbackText = textNodes.some((txt) =>
      String(txt).includes("Please adjust your proposed Dakshina for this Kshetra.")
    );
    expect(feedbackText).toBe(true);

    // Verify Rejected temple has Resubmit Request button
    const resubmitBtn = root.findByProps({ testID: "resubmit-temple-request-assoc-rejected-3" });
    expect(resubmitBtn).toBeDefined();
  });

  // =========================================================================
  // 3. Additional Temple Request Flow: Step 1 (Temple Selection)
  // =========================================================================
  test("3. PanditAddTempleModal Step 1 excludes already pending and approved temples", () => {
    const existingAssocs: PanditTempleAssociation[] = [
      {
        id: "assoc-1",
        pandit_id: panditId,
        temple_id: templeA.id,
        status: "approved",
        is_active: true,
        created_at: new Date().toISOString(),
      },
      {
        id: "assoc-2",
        pandit_id: panditId,
        temple_id: templeB.id,
        status: "pending",
        is_active: true,
        created_at: new Date().toISOString(),
      },
    ];

    const allTemples = [templeA, templeB, templeC];

    const onClose = jest.fn();
    const onSuccess = jest.fn();

    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(
        <PanditAddTempleModal
          visible={true}
          activeCatalog={allTemples}
          eligiblePujas={eligiblePujas}
          existingAssociations={existingAssocs}
          onClose={onClose}
          onSuccess={onSuccess}
        />
      );
    });

    const root = renderer!.root;

    // Only templeC should be listed as selectable
    const templeCItem = root.findByProps({ testID: `temple-select-item-${templeC.id}` });
    expect(templeCItem).toBeDefined();

    // templeA and templeB must NOT be listed
    expect(() => root.findByProps({ testID: `temple-select-item-${templeA.id}` })).toThrow();
    expect(() => root.findByProps({ testID: `temple-select-item-${templeB.id}` })).toThrow();
  });

  // =========================================================================
  // 4. Additional Temple Request Flow: Step 2 (Pujas & Dakshina Validation)
  // =========================================================================
  test("4. PanditAddTempleModal Step 2 enforces numeric Dakshina > 0 and at least one ritual", () => {
    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(
        <PanditAddTempleModal
          visible={true}
          activeCatalog={[templeC]}
          eligiblePujas={eligiblePujas}
          existingAssociations={[]}
          onClose={jest.fn()}
          onSuccess={jest.fn()}
        />
      );
    });

    const root = renderer!.root;

    // Step 1: Select Temple C
    const templeItem = root.findByProps({ testID: `temple-select-item-${templeC.id}` });
    act(() => {
      templeItem.props.onPress();
    });

    // Advance to Step 2
    const nextBtn = root.findByProps({ testID: "btn-next-to-pujas" });
    act(() => {
      nextBtn.props.onPress();
    });

    // In Step 2: Try proceeding without selecting any puja
    const reviewBtn = root.findByProps({ testID: "btn-next-to-review" });
    act(() => {
      reviewBtn.props.onPress();
    });

    // Error banner should appear
    let textNodes = root.findAllByType("Text" as any).map((t) => t.props.children).flat();
    expect(textNodes).toContain("Please select at least one Puja ritual to offer at this temple.");

    // Toggle selection for Rudrabhishek
    act(() => {
      root.findByProps({ testID: "puja-select-toggle-puja-rudrabhishek-uuid" }).props.onPress();
    });

    // Enter a price for Rudrabhishek
    const priceInput = root.findByProps({ testID: "puja-price-input-puja-rudrabhishek-uuid" });
    act(() => {
      priceInput.props.onChangeText("2500");
    });

    // Proceed to Step 3
    act(() => {
      reviewBtn.props.onPress();
    });

    // Successfully transitioned to Step 3
    const submitBtn = root.findByProps({ testID: "btn-submit-temple-request" });
    expect(submitBtn).toBeDefined();
  });

  // =========================================================================
  // 5. Additional Temple Request Flow: Step 3 (RPC Invocation & Payload)
  // =========================================================================
  test("5. Submitting affiliation request calls request_pandit_temple_affiliation with correct payload", async () => {
    const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValue({
      data: {
        success: true,
        association_id: "new-assoc-uuid",
        pandit_id: panditId,
        temple_id: templeC.id,
        status: "pending",
        is_resubmission: false,
        staged_offerings_count: 2,
      },
      error: null,
    } as any);

    const onSuccess = jest.fn();
    const onClose = jest.fn();

    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(
        <PanditAddTempleModal
          visible={true}
          activeCatalog={[templeC]}
          eligiblePujas={eligiblePujas}
          existingAssociations={[]}
          onClose={onClose}
          onSuccess={onSuccess}
        />
      );
    });

    const root = renderer!.root;

    // Step 1: Select Temple C
    act(() => {
      root.findByProps({ testID: `temple-select-item-${templeC.id}` }).props.onPress();
    });
    act(() => {
      root.findByProps({ testID: "btn-next-to-pujas" }).props.onPress();
    });

    // Step 2: Toggle & Configure 2 pujas with independent Dakshina
    act(() => {
      root.findByProps({ testID: "puja-select-toggle-puja-rudrabhishek-uuid" }).props.onPress();
      root.findByProps({ testID: "puja-select-toggle-puja-satyanarayan-uuid" }).props.onPress();
    });
    act(() => {
      root.findByProps({ testID: "puja-price-input-puja-rudrabhishek-uuid" }).props.onChangeText("2100");
      root.findByProps({ testID: "puja-price-input-puja-satyanarayan-uuid" }).props.onChangeText("3500");
    });

    // Step 3: Advance to Review
    act(() => {
      root.findByProps({ testID: "btn-next-to-review" }).props.onPress();
    });

    // Submit Request
    await act(async () => {
      root.findByProps({ testID: "btn-submit-temple-request" }).props.onPress();
    });

    // Verify RPC invocation with exact payload
    expect(rpcSpy).toHaveBeenCalledWith("request_pandit_temple_affiliation", {
      p_temple_id: templeC.id,
      p_staged_offerings: {
        "puja-rudrabhishek-uuid": 2100,
        "puja-satyanarayan-uuid": 3500,
      },
    });

    expect(onSuccess).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  // =========================================================================
  // 6. Resubmission Workflow for Rejected Association
  // =========================================================================
  test("6. Resubmission mode pre-populates previous offerings and submits revised prices", async () => {
    const rejectedAssoc: PanditTempleAssociation = {
      id: "assoc-rejected-uuid",
      pandit_id: panditId,
      temple_id: templeC.id,
      status: "rejected",
      is_active: true,
      rejection_reason: "Dakshina exceeds Kshetra standard",
      created_at: new Date().toISOString(),
      temple: templeC,
      staged_offerings: {
        "puja-rudrabhishek-uuid": 9999, // Previously too high
      },
    };

    const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValue({
      data: {
        success: true,
        association_id: rejectedAssoc.id,
        pandit_id: panditId,
        temple_id: templeC.id,
        status: "pending",
        is_resubmission: true,
        staged_offerings_count: 1,
      },
      error: null,
    } as any);

    const onSuccess = jest.fn();
    const onClose = jest.fn();

    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(
        <PanditAddTempleModal
          visible={true}
          activeCatalog={[templeC]}
          eligiblePujas={eligiblePujas}
          existingAssociations={[rejectedAssoc]}
          existingAssociationForResubmit={rejectedAssoc}
          onClose={onClose}
          onSuccess={onSuccess}
        />
      );
    });

    const root = renderer!.root;

    // Resubmission jumps directly to Step 2
    // Check that previous rejection reason is displayed
    const textNodes = root.findAllByType("Text" as any).map((t) => t.props.children).flat();
    expect(textNodes).toContain("Dakshina exceeds Kshetra standard");

    // Check that price was pre-populated
    const input = root.findByProps({ testID: "puja-price-input-puja-rudrabhishek-uuid" });
    expect(input.props.value).toBe("9999");

    // Revise the price down to 2100
    act(() => {
      input.props.onChangeText("2100");
    });

    // Advance to Step 3
    act(() => {
      root.findByProps({ testID: "btn-next-to-review" }).props.onPress();
    });

    // Verify submit button label says "Resubmit Request"
    const submitBtn = root.findByProps({ testID: "btn-submit-temple-request" });
    expect(submitBtn.props.title).toBe("Resubmit Request");

    // Submit revised request
    await act(async () => {
      submitBtn.props.onPress();
    });

    // Verified: RPC called with revised price
    expect(rpcSpy).toHaveBeenCalledWith("request_pandit_temple_affiliation", {
      p_temple_id: templeC.id,
      p_staged_offerings: {
        "puja-rudrabhishek-uuid": 2100,
      },
    });

    expect(onSuccess).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  // =========================================================================
  // 7. Service Layer: Error Handling & RPC parameter enforcement
  // =========================================================================
  test("7. Service Layer: requestTempleAffiliation rejects invalid inputs and catches RPC errors", async () => {
    // Empty temple ID throws
    await expect(panditTempleService.requestTempleAffiliation("", { "puja-1": 1000 })).rejects.toThrow(
      "Temple ID is mandatory."
    );

    // Empty offerings throws
    await expect(panditTempleService.requestTempleAffiliation(templeC.id, {})).rejects.toThrow(
      "At least one ritual offering with a positive Dakshina must be provided."
    );

    // Non-positive price throws
    await expect(
      panditTempleService.requestTempleAffiliation(templeC.id, { "puja-1": 0 })
    ).rejects.toThrow("Proposed Dakshina for ritual must be greater than zero.");

    // Supabase RPC error is wrapped cleanly
    jest.spyOn(supabase, "rpc").mockResolvedValue({
      data: null,
      error: {
        code: "P0001",
        message: "An affiliation request for temple is already pending review.",
      } as any,
    });

    await expect(
      panditTempleService.requestTempleAffiliation(templeC.id, { "puja-rudrabhishek-uuid": 2100 })
    ).rejects.toThrow("An affiliation request for temple is already pending review.");
  });

  // =========================================================================
  // 8. Migration 094 Decoupled Temple Suggestion Approval in PanditTemplesScreen
  // =========================================================================
  test("8. Approved suggestion displays 'Approved for Catalog' and 'Configure Offerings & Request Affiliation →' button", async () => {
    const mockSuggestions: any[] = [
      {
        id: "req-suggested-1",
        pandit_id: panditId,
        name: "Durga Mandir Ramnagar",
        address: "Ramnagar Fort",
        city: "Varanasi",
        state: "Uttar Pradesh",
        status: "approved",
        created_temple_id: "temple-ramnagar-uuid",
        rejection_reason: null,
      },
      {
        id: "req-suggested-2",
        pandit_id: panditId,
        name: "Trilochan Mahadev",
        address: "Trilochan Ghat",
        city: "Varanasi",
        state: "Uttar Pradesh",
        status: "pending",
        created_temple_id: null,
        rejection_reason: null,
      },
    ];

    jest.spyOn(panditTempleService, "fetchMyTempleAssociations").mockResolvedValue([]);
    jest.spyOn(panditTempleService, "fetchActiveTemples").mockResolvedValue([
      {
        id: "temple-ramnagar-uuid",
        name: "Durga Mandir Ramnagar",
        city: "Varanasi",
        state: "Uttar Pradesh",
        is_active: true,
      },
    ]);
    jest.spyOn(panditTempleService, "fetchMyTempleRequests").mockResolvedValue(mockSuggestions);
    jest.spyOn(panditTempleService, "fetchTempleEligibleBasePujas").mockResolvedValue(eligiblePujas);

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<PanditTemplesScreen />);
    });

    const root = renderer!.root;
    const textNodes = root.findAllByType("Text" as any).map((t) => t.props.children).flat().filter(Boolean);

    expect(textNodes).toContain("Approved for Catalog");
    expect(textNodes).toContain("In Review");

    const configureBtn = root.findByProps({ testID: "btn-configure-approved-temple-req-suggested-1" });
    expect(configureBtn).toBeDefined();
  });

  // =========================================================================
  // 9. Migration 094 PanditAddTempleModal with initialTempleId jumps to Step 2
  // =========================================================================
  test("9. PanditAddTempleModal with initialTempleId jumps directly to Step 2 with temple selected", async () => {
    const targetTemple: Temple = {
      id: "temple-ramnagar-uuid",
      name: "Durga Mandir Ramnagar",
      city: "Varanasi",
      state: "Uttar Pradesh",
      is_active: true,
    };

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <PanditAddTempleModal
          visible={true}
          activeCatalog={[targetTemple]}
          eligiblePujas={eligiblePujas}
          existingAssociations={[]}
          initialTempleId="temple-ramnagar-uuid"
          onClose={jest.fn()}
          onSuccess={jest.fn()}
        />
      );
    });

    const root = renderer!.root;
    const textNodes = root.findAllByType("Text" as any).map((t) => t.props.children).flat().filter(Boolean);

    expect(textNodes).toContain("Durga Mandir Ramnagar");
    expect(textNodes).toContain("Select Pujas & Dakshina");
    const nextBtn = root.findByProps({ testID: "btn-next-to-review" });
    expect(nextBtn).toBeDefined();
  });
});
