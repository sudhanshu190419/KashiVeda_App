// __tests__/dynamic_pandit_profile_card.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ThemeProvider } from "../src/shared/theme/index.ts";
import { LanguageProvider } from "../src/shared/i18n/index.ts";
import { ProfileScreen } from "../src/features/auth/screens/ProfileScreen.tsx";
import { BecomeAPanditBanner } from "../src/features/auth/screens/BecomeAPanditBanner.tsx";
import { panditApplicationService } from "../src/features/pandit/services/panditApplicationService.ts";
import { PanditApplication } from "../src/features/pandit/types/application.ts";
import { PanditProfile } from "../src/features/pandit/types/pandit.types.ts";
import { bookingService } from "../src/features/booking/services/bookingService.ts";

const initialMetrics = {
  frame: { x: 0, y: 0, width: 375, height: 812 },
  insets: { top: 44, left: 0, bottom: 34, right: 0 },
};

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockFocusCallbacks: Array<() => void> = [];

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    useNavigation: () => ({
      navigate: mockNavigate,
      goBack: mockGoBack,
    }),
    useRoute: () => ({
      params: {},
    }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => {
        mockFocusCallbacks.push(cb);
        const cleanup = cb();
        return () => {
          if (typeof cleanup === "function") cleanup();
          mockFocusCallbacks = mockFocusCallbacks.filter((c) => c !== cb);
        };
      }, [cb]);
    },
  };
});

let mockAuthState: {
  user: { id: string; email?: string } | null;
  profile: { display_name?: string } | null;
  roles: string[];
  panditProfile: Partial<PanditProfile> | null;
  refreshProfile: jest.Mock;
  setActiveMode: jest.Mock;
  signOut: jest.Mock;
  deleteAccount: jest.Mock;
} = {
  user: { id: "devotee-108", email: "devotee@kashiveda.org" },
  profile: { display_name: "Maharaj Devotee" },
  roles: ["customer"],
  panditProfile: null,
  refreshProfile: jest.fn().mockResolvedValue(undefined),
  setActiveMode: jest.fn().mockResolvedValue(undefined),
  signOut: jest.fn(),
  deleteAccount: jest.fn(),
};

jest.mock("../src/features/auth/AuthContext.tsx", () => ({
  useAuth: () => mockAuthState,
}));

jest.mock("../src/features/pandit/services/panditApplicationService.ts", () => ({
  panditApplicationService: {
    fetchMyApplication: jest.fn(),
  },
}));

jest.mock("../src/features/booking/services/bookingService.ts", () => ({
  bookingService: {
    fetchCustomerBookings: jest.fn().mockResolvedValue({ bookings: [], totalCount: 0 }),
  },
}));

const renderWithProviders = async (children: React.ReactElement) => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <ThemeProvider>
          <LanguageProvider>{children}</LanguageProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    );
  });
  return renderer;
};

const extractText = (renderer: ReactTestRenderer.ReactTestRenderer): string => {
  const root = renderer.root;
  const nodes = root.findAll((n) => typeof n.props.children === "string" || Array.isArray(n.props.children));
  const textPieces: string[] = [];
  const collectStrings = (val: any) => {
    if (typeof val === "string" || typeof val === "number") {
      textPieces.push(String(val));
    } else if (Array.isArray(val)) {
      val.forEach(collectStrings);
    }
  };
  nodes.forEach((n) => collectStrings(n.props.children));
  return textPieces.join(" ");
};

describe("Dynamic Apply as Pandit Card & Role-Switching Test Suite", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFocusCallbacks = [];
    mockAuthState = {
      user: { id: "devotee-108", email: "devotee@kashiveda.org" },
      profile: { display_name: "Maharaj Devotee" },
      roles: ["customer"],
      panditProfile: null,
      refreshProfile: jest.fn().mockResolvedValue(undefined),
      setActiveMode: jest.fn().mockResolvedValue(undefined),
      signOut: jest.fn(),
      deleteAccount: jest.fn(),
    };
  });

  // 1. Customer who has never applied
  it("1. renders 'Become a Pandit' promotional card when customer has never applied", async () => {
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue(null);

    const tree = await renderWithProviders(<ProfileScreen />);
    const text = extractText(tree);

    expect(text).toContain("Become a Pandit");
    expect(text).toContain("For Vedic Pandits");
    expect(text).toContain("Apply Now");

    const root = tree.root;
    const ctaButton = root.findByProps({ testID: "become-a-pandit-cta" });
    expect(ctaButton).toBeDefined();

    act(() => {
      ctaButton.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith("PanditApplicationWizard");
  });

  // 2. Customer with a draft application
  it("2. renders 'Pandit Application (Draft)' when application is in draft status", async () => {
    const draftApp: Partial<PanditApplication> = {
      id: "app-draft-1",
      user_id: "devotee-108",
      status: "draft",
    };
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue(draftApp);

    const tree = await renderWithProviders(<ProfileScreen />);
    const text = extractText(tree);

    expect(text).toContain("Pandit Application (Draft)");
    expect(text).toContain("Draft Application");
    expect(text).toContain("Resume Application");

    const root = tree.root;
    const ctaButton = root.findByProps({ testID: "resume-pandit-application-cta" });
    expect(ctaButton).toBeDefined();

    act(() => {
      ctaButton.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith("PanditApplicationWizard");
  });

  // 3. Submitted application
  it("3. renders 'Application Under Review' when application is submitted", async () => {
    const submittedApp: Partial<PanditApplication> = {
      id: "app-submitted-1",
      user_id: "devotee-108",
      status: "submitted",
    };
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue(submittedApp);

    const tree = await renderWithProviders(<ProfileScreen />);
    const text = extractText(tree);

    expect(text).toContain("Application Under Review");
    expect(text).toContain("Submitted");
    expect(text).toContain("View Application Status");

    const root = tree.root;
    const ctaButton = root.findByProps({ testID: "view-pandit-status-cta" });
    expect(ctaButton).toBeDefined();

    act(() => {
      ctaButton.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith("PanditApplicationStatus");
  });

  // 4. Application under review
  it("4. renders 'Application Under Review' with UNDER REVIEW badge when admin is reviewing", async () => {
    const reviewApp: Partial<PanditApplication> = {
      id: "app-review-1",
      user_id: "devotee-108",
      status: "under_review",
    };
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue(reviewApp);

    const tree = await renderWithProviders(<ProfileScreen />);
    const text = extractText(tree);

    expect(text).toContain("Application Under Review");
    expect(text).toContain("Under Review");
    expect(text).toContain("View Application Status");

    const root = tree.root;
    const ctaButton = root.findByProps({ testID: "view-pandit-status-cta" });
    expect(ctaButton).toBeDefined();

    act(() => {
      ctaButton.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith("PanditApplicationStatus");
  });

  // 5. Approved Pandit
  it("5. renders 'Pandit Sanctum Active' with 'Switch to Pandit Mode >' for approved Pandits", async () => {
    mockAuthState.roles = ["customer", "pandit"];
    mockAuthState.panditProfile = {
      id: "pandit-1",
      verification_status: "approved",
      public_status: "available",
    };
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue({
      id: "app-approved-1",
      status: "approved",
    });

    const tree = await renderWithProviders(<ProfileScreen />);
    const text = extractText(tree);

    expect(text).toContain("Pandit Sanctum Active");
    expect(text).toContain("Verified Pandit ✓");
    expect(text).toContain("Switch to Pandit Mode >");
    expect(text).not.toContain("Apply Now");

    const root = tree.root;
    const switchBtn = root.findByProps({ testID: "switch-to-pandit-mode-cta" });
    expect(switchBtn).toBeDefined();
    expect(switchBtn.props.title).toBe("Switch to Pandit Mode >");

    act(() => {
      switchBtn.props.onPress();
    });
    expect(mockAuthState.setActiveMode).toHaveBeenCalledWith("pandit");
  });

  // 6. Rejected application
  it("6. renders 'Application Update' and displays rejection feedback with Reapply action", async () => {
    const rejectedApp: Partial<PanditApplication> = {
      id: "app-rej-1",
      user_id: "devotee-108",
      status: "rejected",
      rejection_reason: "Vedic certificate document was blurry and unreadable.",
    };
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue(rejectedApp);

    const tree = await renderWithProviders(<ProfileScreen />);
    const text = extractText(tree);

    expect(text).toContain("Application Update");
    expect(text).toContain("Action Required");
    expect(text).toContain("Vedic certificate document was blurry and unreadable.");
    expect(text).toContain("View Details & Reapply");

    const root = tree.root;
    const ctaButton = root.findByProps({ testID: "reapply-pandit-cta" });
    expect(ctaButton).toBeDefined();

    act(() => {
      ctaButton.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith("PanditApplicationStatus");
  });

  // 7. Suspended Pandit
  it("7. renders 'Account Suspended' and hides mode switch when Pandit is suspended", async () => {
    const alertSpy = jest.spyOn(Alert, "alert");
    mockAuthState.roles = ["customer", "pandit"];
    mockAuthState.panditProfile = {
      id: "pandit-1",
      verification_status: "suspended",
      public_status: "unavailable",
    };

    const tree = await renderWithProviders(<ProfileScreen />);
    const text = extractText(tree);

    expect(text).toContain("Account Suspended");
    expect(text).toContain("Contact Support");
    expect(text).not.toContain("Switch to Pandit Mode >");

    const root = tree.root;
    const supportBtn = root.findByProps({ testID: "suspended-pandit-cta" });
    expect(supportBtn).toBeDefined();

    act(() => {
      supportBtn.props.onPress();
    });
    expect(alertSpy).toHaveBeenCalledWith(
      "Account Suspended",
      expect.stringContaining("support@kashiveda.com")
    );
    expect(mockAuthState.setActiveMode).not.toHaveBeenCalled();
  });

  // 8. Admin approves application while app is open
  it("8. dynamically reflects approved status when admin approves application while app is open", async () => {
    // Starts as submitted application
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue({
      id: "app-108",
      status: "submitted",
    });

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = await renderWithProviders(<ProfileScreen />);
    });

    let text = extractText(tree);
    expect(text).toContain("Application Under Review");

    // Admin approves: AuthContext roles update to include "pandit" and profile reflects approved
    mockAuthState.roles = ["customer", "pandit"];
    mockAuthState.panditProfile = {
      id: "pandit-108",
      verification_status: "approved",
    };
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue({
      id: "app-108",
      status: "approved",
    });

    // Re-render occurs as state changes
    await act(async () => {
      tree.update(
        <SafeAreaProvider initialMetrics={initialMetrics}>
          <ThemeProvider>
            <LanguageProvider>
              <ProfileScreen />
            </LanguageProvider>
          </ThemeProvider>
        </SafeAreaProvider>
      );
    });

    text = extractText(tree);
    expect(text).toContain("Pandit Sanctum Active");
    expect(text).toContain("Switch to Pandit Mode >");
    expect(text).not.toContain("Application Under Review");
  });

  // 9. Profile screen refreshes after regaining focus
  it("9. triggers refreshProfile and fetchMyApplication when screen regains focus", async () => {
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue(null);

    await renderWithProviders(<ProfileScreen />);

    expect(mockFocusCallbacks.length).toBeGreaterThan(0);

    // Simulate screen regaining focus
    await act(async () => {
      for (const cb of mockFocusCallbacks) {
        cb();
      }
    });

    expect(mockAuthState.refreshProfile).toHaveBeenCalled();
    expect(panditApplicationService.fetchMyApplication).toHaveBeenCalledWith("devotee-108");
  });

  // 10. Approved Pandit can switch modes
  it("10. invokes setActiveMode('pandit') when approved Pandit taps Switch to Pandit Mode", async () => {
    mockAuthState.roles = ["customer", "pandit"];
    mockAuthState.panditProfile = {
      id: "pandit-1",
      verification_status: "approved",
    };

    const tree = await renderWithProviders(<ProfileScreen />);
    const root = tree.root;

    const switchBtn = root.findByProps({ testID: "switch-to-pandit-mode-cta" });
    act(() => {
      switchBtn.props.onPress();
    });

    expect(mockAuthState.setActiveMode).toHaveBeenCalledWith("pandit");
  });

  // 11. Pending/rejected applicant cannot switch modes
  it("11. does not render or permit mode switching for applicants without approved pandit role", async () => {
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue({
      id: "app-pending",
      status: "submitted",
    });

    const tree = await renderWithProviders(<ProfileScreen />);
    const root = tree.root;

    const switchBtns = root.findAllByProps({ testID: "switch-to-pandit-mode-cta" });
    expect(switchBtns.length).toBe(0);
    expect(mockAuthState.setActiveMode).not.toHaveBeenCalled();
  });

  // 12. No duplicate Pandit cards appear
  it("12. renders exactly ONE Pandit card on the Profile screen, eliminating the duplicate card", async () => {
    mockAuthState.roles = ["customer", "pandit"];
    mockAuthState.panditProfile = {
      id: "pandit-1",
      verification_status: "approved",
    };

    const tree = await renderWithProviders(<ProfileScreen />);
    const root = tree.root;

    // The single consolidated dynamic banner exists
    const banner = root.findAllByProps({ testID: "dynamic-pandit-banner" });
    expect(banner.length).toBe(1);

    // Only one Switch to Pandit Mode CTA exists across the entire screen
    const switchButtons = root.findAllByProps({ title: "Switch to Pandit Mode >" });
    expect(switchButtons.length).toBe(1);

    // No old lower pandit cards exist
    const oldCards = root.findAllByProps({ testID: "profile-my-pujas-card" });
    expect(oldCards.length).toBe(1); // My Pujas card exists
  });
});
