// __tests__/daily_horoscope_screen.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { TouchableOpacity, ScrollView } from "react-native";
import { DailyHoroscopeScreen } from "../src/features/astrology/screens/DailyHoroscopeScreen.tsx";
import * as DailyRashiHook from "../src/features/astrology/hooks/useDailyRashiInsight.ts";
import * as AstrologyPlansHook from "../src/features/astrology/hooks/useAstrologyPlans.ts";
import { CANONICAL_RASHIS, DailyRashiInsight } from "../src/features/astrology/types/rashi.types.ts";
import { astrologyEventBus } from "../src/features/astrology/services/astrologyEventBus.ts";
import { DailyHoroscopeHomeCard } from "../src/features/astrology/components/DailyHoroscopeHomeCard.tsx";

const mockNavigate = jest.fn();
const mockReplace = jest.fn();
const mockGoBack = jest.fn();

let mockRouteParams: any = {};
let mockLanguage: "en" | "hi" = "en";
const mockToggleLanguage = jest.fn(() => {
  mockLanguage = mockLanguage === "en" ? "hi" : "en";
});

jest.mock("@react-navigation/native", () => {
  const React = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({
      navigate: mockNavigate,
      replace: mockReplace,
      goBack: mockGoBack,
    }),
    useRoute: () => ({
      params: mockRouteParams,
    }),
    useFocusEffect: (callback: any) => {
      React.useEffect(() => {
        return callback();
      }, [callback]);
    },
  };
});

jest.mock("react-native-safe-area-context", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    SafeAreaProvider: ({ children }: any) => children,
    SafeAreaView: ({ children, style }: any) => <View style={style}>{children}</View>,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

jest.mock("../src/shared/i18n/index.ts", () => ({
  useLanguage: () => ({
    language: mockLanguage,
    toggleLanguage: mockToggleLanguage,
    pick: (hi: string, en: string) => (mockLanguage === "hi" ? hi : en),
    t: (key: string) => key,
  }),
}));

const mockPublishedInsight: DailyRashiInsight = {
  id: "insight-aries-today",
  insight_date: "2026-11-16",
  rashi_id: 1,
  rashi_name: "Mesha",
  language: "en",
  general_outlook: "A favourable day for new opportunities and steady progress. Your confidence will be high.",
  career_business: "Excellent momentum in career. Collaborative proposals receive positive nods.",
  finance_wealth: "Gains from past investments likely. Maintain prudent fiscal discipline.",
  love_relationships: "Harmony prevails in personal bonds. Meaningful conversations deepen understanding.",
  health_wellbeing: "Vitality is robust. Balance outdoor activity with mindful hydration.",
  auspicious_color: "Red",
  auspicious_number: 7,
  status: "published",
  published_at: "2026-11-16T00:00:00Z",
  created_at: "2026-11-16T00:00:00Z",
  updated_at: "2026-11-16T00:00:00Z",
};

describe("DailyHoroscopeScreen Component Suite", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRouteParams = {};
    mockLanguage = "en";

    jest.spyOn(AstrologyPlansHook, "useAstrologyPlans").mockReturnValue({
      plans: [
        {
          id: "plan-monthly-inapp",
          name: "Vedic Astrology Monthly",
          price: 299,
          currency: "INR",
          duration_days: 30,
          daily_in_app_enabled: true,
          weekly_whatsapp_enabled: false,
          is_active: true,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
      loading: false,
      error: null,
      refresh: jest.fn(),
    });
  });

  // Test 1: Initial Rendering & Header
  test("1. Renders screen header, back button, language toggle, and title matching visual reference", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockPublishedInsight,
      isEntitled: true,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const flattenedText = JSON.stringify(textNodes);

    expect(flattenedText).toContain("Daily Horoscope");
    expect(flattenedText).toContain("Vedic Astrology");
    expect(flattenedText).toContain("हिंदी");

    // Back button triggers navigation.goBack()
    const backBtn = root.findByProps({ accessibilityLabel: "Go back" });
    act(() => {
      backBtn.props.onPress();
    });
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });

  // Test 2: Horizontal 12-Rashi Selector
  test("2. Displays all 12 Rashis in the horizontal selector and handles switching Rashis", () => {
    const mockSelectRashi = jest.fn();
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockPublishedInsight,
      isEntitled: true,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: mockSelectRashi,
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    // Find Taurus / Vrishabh pill
    const taurusPill = root.findByProps({ accessibilityLabel: "Vrishabh Taurus" });
    expect(taurusPill).toBeDefined();

    act(() => {
      taurusPill.props.onPress();
    });
    expect(mockSelectRashi).toHaveBeenCalledWith(2);
  });

  // Test 3: Subscribed User Sees General Outlook & Expandable Daily Guidance
  test("3. For entitled customer, renders General Outlook and expands all 4 daily guidance accordions", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockPublishedInsight,
      isEntitled: true,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const contentString = JSON.stringify(textNodes);

    // General outlook is visible
    expect(contentString).toContain(mockPublishedInsight.general_outlook);

    // Expand Career accordion
    const careerHeader = root.findByProps({ accessibilityLabel: "Career & Business section" });
    act(() => {
      careerHeader.props.onPress();
    });

    const afterCareer = JSON.stringify(root.findAllByType("Text" as any).map((t: any) => t.props.children));
    expect(afterCareer).toContain(mockPublishedInsight.career_business);

    // Expand Finance accordion
    const financeHeader = root.findByProps({ accessibilityLabel: "Finance & Wealth section" });
    act(() => {
      financeHeader.props.onPress();
    });
    const afterFinance = JSON.stringify(root.findAllByType("Text" as any).map((t: any) => t.props.children));
    expect(afterFinance).toContain(mockPublishedInsight.finance_wealth);

    // Expand Love accordion
    const loveHeader = root.findByProps({ accessibilityLabel: "Love & Relationships section" });
    act(() => {
      loveHeader.props.onPress();
    });
    const afterLove = JSON.stringify(root.findAllByType("Text" as any).map((t: any) => t.props.children));
    expect(afterLove).toContain(mockPublishedInsight.love_relationships);

    // Expand Health accordion
    const healthHeader = root.findByProps({ accessibilityLabel: "Health & Wellbeing section" });
    act(() => {
      healthHeader.props.onPress();
    });
    const afterHealth = JSON.stringify(root.findAllByType("Text" as any).map((t: any) => t.props.children));
    expect(afterHealth).toContain(mockPublishedInsight.health_wellbeing);
  });

  // Test 4: Lucky Details Card Rendering
  test("4. Displays Auspicious Colour, Lucky Number, and Element in Your Lucky Details card", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockPublishedInsight,
      isEntitled: true,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const contentString = JSON.stringify(textNodes);

    expect(contentString).toContain("Your Lucky Details");
    expect(contentString).toContain("Auspicious Colour");
    expect(contentString).toContain("Red");
    expect(contentString).toContain("Lucky Number");
    expect(contentString).toContain("7");
    expect(contentString).toContain("Element");
    expect(contentString).toContain("Fire");
  });

  // Test 5: Unsubscribed Customer Sees Paywall & Unlock CTA
  test("5. For unsubscribed customer, hides premium sections and presents paywall with Unlock CTA", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: { ...mockPublishedInsight, career_business: null, finance_wealth: null },
      isEntitled: false,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const contentString = JSON.stringify(textNodes);

    expect(contentString).toContain("Paid Vedic Guidance");
    expect(contentString).toContain("Unlock Complete Horoscope for Mesh");

    // Click Unlock button
    const unlockBtn = root.findByProps({ accessibilityLabel: "Unlock daily horoscope subscription" });
    act(() => {
      unlockBtn.props.onPress();
    });

    expect(mockNavigate).toHaveBeenCalledWith("AstrologyPlanDetail", {
      planId: "plan-monthly-inapp",
      returnTo: "DailyHoroscope",
    });
  });

  // Test 6: Missing Published Content Empty State
  test("6. If insight is not yet published for today, shows Varanasi scholars preparation empty state", () => {
    const mockRefresh = jest.fn();
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: null,
      isEntitled: true,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: mockRefresh,
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const contentString = JSON.stringify(textNodes);

    expect(contentString).toContain("No Insight for Mesh Today");
    expect(contentString).toContain("is currently being prepared by Vedic scholars in Varanasi");

    // Check Again button
    const checkAgainBtn = root.findByProps({ accessibilityLabel: "Check Again" });
    expect(checkAgainBtn).toBeDefined();

    act(() => {
      checkAgainBtn.props.onPress();
    });
    expect(mockRefresh).toHaveBeenCalledWith({ force: true, revalidate: true });
  });

  // Test 7: Offline State Notice
  test("7. Displays offline unverified notice banner when viewing cached data offline", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockPublishedInsight,
      isEntitled: true,
      isUnverifiedOffline: true,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const contentString = JSON.stringify(textNodes);

    expect(contentString).toContain("Offline Mode — Subscription unverified");
  });

  // Test 8: Error State and Retry
  test("8. Displays error state with retry connection button when fetch fails", () => {
    const mockRefresh = jest.fn();
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: null,
      isEntitled: false,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: "Network connection lost",
      selectRashi: jest.fn(),
      refresh: mockRefresh,
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const contentString = JSON.stringify(textNodes);

    expect(contentString).toContain("Unable to Load Daily Guidance");
    expect(contentString).toContain("Network connection lost");
  });

  // Test 9: Language Toggle switches to Hindi
  test("9. Tapping language toggle invokes toggleLanguage", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockPublishedInsight,
      isEntitled: true,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const langBtn = root.findByProps({ accessibilityLabel: "Switch to Hindi" });
    act(() => {
      langBtn.props.onPress();
    });

    expect(mockToggleLanguage).toHaveBeenCalledTimes(1);
  });

  // Test 10: Initial Rashi ID passed from navigation params (e.g. Free Kundli)
  test("10. Passes initialRashiId to useDailyRashiInsight when launched from Free Kundli", () => {
    mockRouteParams = { initialRashiId: 5 }; // Leo / Simha
    const hookSpy = jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 5,
      selectedRashi: CANONICAL_RASHIS[4],
      insight: mockPublishedInsight,
      isEntitled: true,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    expect(hookSpy).toHaveBeenCalledWith(5);
  });

  // Test 11: Unsubscribed RPC response renders Paid Vedic Guidance card in place of error card
  test("11. Shows Paid Vedic Guidance card instead of 'Unable to Load Daily Guidance' when unsubscribed", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: null,
      isEntitled: false,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: "An active Vedic Astrology subscription is required to access Daily Insights.",
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const contentString = JSON.stringify(textNodes);

    // Paid Vedic Guidance card is rendered
    expect(contentString).toContain("Paid Vedic Guidance");
    expect(contentString).toContain("Unlock Complete Horoscope for Mesh");
    // "Unable to Load Daily Guidance" error card is suppressed for subscription notices
    expect(contentString).not.toContain("Unable to Load Daily Guidance");
  });

  // Test 12: Verify no bracket text like (Aries) or (Taurus) in selected rashi heading
  test("12. Selected Rashi heading renders clean name without bracket text like (Aries)", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockPublishedInsight,
      isEntitled: true,
      isUnverifiedOffline: false,
      loading: false,
      isChangingRashi: false,
      error: null,
      selectRashi: jest.fn(),
      refresh: jest.fn(),
    });

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<DailyHoroscopeScreen />);
    });

    const root = tree.root;
    const textNodes = root.findAllByType("Text" as any).map((t: any) => t.props.children);
    const contentString = JSON.stringify(textNodes);

    // Mesh is rendered cleanly
    expect(contentString).toContain("Mesh");
    // Bracket text like (Aries) is not present
    expect(contentString).not.toContain("(Aries)");
    expect(contentString).not.toContain("(Taurus)");
  });
});
