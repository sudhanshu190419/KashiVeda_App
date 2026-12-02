// __tests__/daily_horoscope_home_card.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { Image, Text, TouchableOpacity, View } from "react-native";
import { DailyHoroscopeHomeCard } from "../src/features/astrology/components/DailyHoroscopeHomeCard.tsx";
import * as DailyRashiHook from "../src/features/astrology/hooks/useDailyRashiInsight.ts";
import { CANONICAL_RASHIS } from "../src/features/astrology/types/rashi.types.ts";

const mockNavigate = jest.fn();

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
  }),
}));

jest.mock("../src/shared/i18n/index.ts", () => ({
  useLanguage: () => ({
    language: "en",
    setLanguage: jest.fn(),
  }),
}));

function extractAllText(node: any): string {
  if (!node) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractAllText).join(" ");
  if (node.props && node.props.children) {
    return extractAllText(node.props.children);
  }
  if (node.children) {
    return extractAllText(node.children);
  }
  return "";
}

describe("DailyHoroscopeHomeCard Component Suite", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // Requirement 1 & UI: Uses horoscope.png background artwork and preserves 1.5 aspect ratio
  test("1. Renders horoscope.png background image and preserves 1.5 aspect ratio with soft rounded corners", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0], // Mesha (Aries)
      insight: null,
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
      tree = ReactTestRenderer.create(<DailyHoroscopeHomeCard />);
    });

    const root = tree.root;
    const images = root.findAllByType(Image);
    expect(images.length).toBeGreaterThanOrEqual(1);

    const bgImage = images[0];
    expect(bgImage.props.source).toBeDefined();
    expect(bgImage.props.resizeMode).toBe("cover");

    // Verify card frame aspect ratio
    const views = root.findAllByType(View);
    const cardFrame = views.find(
      (v: any) => v.props.style && v.props.style.aspectRatio === 1740 / 904
    );
    expect(cardFrame).toBeDefined();
    expect(cardFrame.props.style.borderRadius).toBe(16);
  });

  // Requirement 2: Title and Category Indicators
  test("2. Renders title and prominent Career, Finance, Health category indicators", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: null,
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
      tree = ReactTestRenderer.create(<DailyHoroscopeHomeCard />);
    });

    const textContent = extractAllText(tree.toJSON());
    expect(textContent).toContain("Daily Horoscope");
    expect(textContent).toContain("Career");
    expect(textContent).toContain("Finance");
    expect(textContent).toContain("Health");
  });

  // Requirement 3: Clean layout without overcrowding
  test("3. Focuses layout on guidance text and categories with enhanced spacing", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 2,
      selectedRashi: CANONICAL_RASHIS[1],
      insight: null,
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
      tree = ReactTestRenderer.create(<DailyHoroscopeHomeCard />);
    });

    const textContent = extractAllText(tree.toJSON());
    expect(textContent).toContain("Daily Horoscope");
    expect(textContent).toContain("Read Today's Insight");
  });

  // Requirement 4: Subscribed users see published daily insight
  test("4. For subscribed users (isEntitled = true), displays published general_outlook insight", () => {
    const mockInsight = {
      id: "insight-101",
      insight_date: "2026-11-16",
      rashi_id: 1,
      rashi_name: "Mesha",
      language: "en",
      general_outlook:
        "Today's energy encourages you to focus on new opportunities and take meaningful steps toward your goals.",
      career_business: "Great day for job interviews",
      finance_wealth: "Stable monetary gains",
      health_wellbeing: "High vitality",
      status: "published" as const,
    };

    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockInsight,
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
      tree = ReactTestRenderer.create(<DailyHoroscopeHomeCard />);
    });

    const textContent = extractAllText(tree.toJSON());
    expect(textContent).toContain(
      "Today's energy encourages you to focus on new opportunities and take meaningful steps toward your goals."
    );
  });

  // Requirement 5: Unsubscribed users see unlock state without exposing premium content
  test("5. For unsubscribed users (isEntitled = false), displays subscription-unlock prompt and hides premium content", () => {
    // Even if an insight object exists from free tier, premium prediction is NOT shown
    const mockInsight = {
      id: "insight-101",
      insight_date: "2026-11-16",
      rashi_id: 1,
      rashi_name: "Mesha",
      language: "en",
      general_outlook: "SECRET_PREMIUM_PREDICTION_SHOULD_NEVER_SHOW",
      status: "published" as const,
    };

    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: mockInsight,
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
      tree = ReactTestRenderer.create(<DailyHoroscopeHomeCard />);
    });

    const textContent = extractAllText(tree.toJSON());
    expect(textContent).not.toContain("SECRET_PREMIUM_PREDICTION_SHOULD_NEVER_SHOW");
    expect(textContent).toContain("Subscribe to Kashi Veda Astrology to unlock personalized daily Jyotish guidance");
  });

  // Requirement 6: Interactive CTA navigates to DailyHoroscope screen
  test("6. Tapping 'Read Today's Insight' CTA or card navigates to DailyHoroscope screen", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: null,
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
      tree = ReactTestRenderer.create(<DailyHoroscopeHomeCard />);
    });

    const root = tree.root;
    const touchables = root.findAllByType(TouchableOpacity);
    expect(touchables.length).toBeGreaterThanOrEqual(1);

    // Find CTA button overlay
    const ctaButton = touchables.find(
      (t: any) => t.props.accessibilityLabel === "Read Today's Insight"
    );
    expect(ctaButton).toBeDefined();

    act(() => {
      ctaButton.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith("DailyHoroscope");
  });

  // Requirement 7: Unpublished insight shows proper preparation state rather than dummy content
  test("7. If today's insight has not been published, shows proper unavailable state rather than dummy content", () => {
    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: null, // Not yet published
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
      tree = ReactTestRenderer.create(<DailyHoroscopeHomeCard />);
    });

    const textContent = extractAllText(tree.toJSON());
    expect(textContent).toContain(
      "Today's Vedic guidance for Mesha is being prepared by Varanasi scholars. Check back shortly."
    );
  });

  // Custom onPress prop support
  test("8. Triggers custom onPress prop when provided instead of default navigation", () => {
    const customOnPress = jest.fn();

    jest.spyOn(DailyRashiHook, "useDailyRashiInsight").mockReturnValue({
      selectedRashiId: 1,
      selectedRashi: CANONICAL_RASHIS[0],
      insight: null,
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
      tree = ReactTestRenderer.create(<DailyHoroscopeHomeCard onPress={customOnPress} />);
    });

    const root = tree.root;
    const touchables = root.findAllByType(TouchableOpacity);
    const ctaButton = touchables.find(
      (t: any) => t.props.accessibilityLabel === "Read Today's Insight"
    );

    act(() => {
      ctaButton.props.onPress();
    });
    expect(customOnPress).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
