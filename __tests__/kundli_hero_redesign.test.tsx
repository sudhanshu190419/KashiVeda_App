// __tests__/kundli_hero_redesign.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { NavigationContainer } from "@react-navigation/native";
import { KundliScreen } from "../src/features/kundli/screens/KundliScreen.tsx";
import { ThemeProvider } from "../src/shared/theme";
import { LanguageProvider } from "../src/shared/i18n";
import { SafeAreaProvider } from "react-native-safe-area-context";

const initialMetrics = {
  frame: { x: 0, y: 0, width: 375, height: 812 },
  insets: { top: 44, left: 0, bottom: 34, right: 0 },
};

function extractAllText(node: any): string {
  if (!node) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractAllText).join(" ");
  if (node.children) return extractAllText(node.children);
  return "";
}

// Mock hooks
jest.mock("../src/features/kundli/hooks/useKundliPandits", () => ({
  useKundliPandits: () => ({
    pandits: [
      {
        id: "p-1",
        display_name: "Sudhanshu Sharma",
        kundli_price: 499,
        experience_years: 4,
        languages: ["Vedic Astrology", "Kundli"],
        kundli_turnaround_days: 2,
        bio: "Specialist in Janam Kundli and Vedic Remedies.",
      },
    ],
    loading: false,
    error: null,
    refresh: jest.fn(),
  }),
}));

const renderWithProviders = (children: React.ReactElement, language: "en" | "hi" = "en") => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    renderer = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <ThemeProvider initialColorScheme="light">
          <LanguageProvider initialLanguage={language}>
            <NavigationContainer>{children}</NavigationContainer>
          </LanguageProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    );
  });
  return renderer;
};

describe("Kundli Screen Hero Section Redesign", () => {
  it("renders the exact Kundli hero section with Janam Patrika title and Vedic astrology subtitle in English", () => {
    const tree = renderWithProviders(<KundliScreen />, "en");
    const text = extractAllText(tree.toJSON());

    // Exact title and subtitle from reference image
    expect(text).toContain("Kundli (Janam Patrika)");
    expect(text).toContain(
      "Know your life path, strengths and upcoming opportunities through Vedic astrology."
    );

    // Verify background image is loaded
    const images = tree.root.findAllByType("Image");
    const heroImg = images.find(
      (img) =>
        img.props.source &&
        (img.props.source.testUri?.includes("kundli_hero.png") ||
          img.props.style?.aspectRatio === 2035 / 773)
    );
    expect(heroImg).toBeDefined();

    // Verify Create Free Kundli action card matching reference
    expect(text).toContain("Create Free Kundli");
    expect(text).toContain("Free");
    expect(text).toContain(
      "Generate your basic Janam Kundli instantly with your birth details."
    );

    // Verify Get Handwritten Kundli action card matching reference
    expect(text).toContain("Get Handwritten Kundli");
    expect(text).toContain(
      "Order a detailed, personalized and handwritten Janam Kundli from expert astrologers."
    );

    // Verify Select Astrologer Specialist header & View All
    expect(text).toContain("Select Astrologer Specialist");
    expect(text).toContain("View All →");

    // Verify Astrologer Specialist Card
    expect(text).toContain("Sudhanshu Sharma");
    expect(text).toContain("Vedic Astrology • Kundli");
    expect(text).not.toContain("Remedies");
    expect(text).toContain("4 Years Exp.");
    expect(text).toContain("4.9 (128)");
    expect(text).toContain("Handwritten Kundli");
    expect(text).toContain("Starting from");
    expect(text).toContain("₹499");
    expect(text).toContain("Order Now");
  });

  it("renders the Kundli hero section with localized Devanagari text in Hindi", () => {
    const tree = renderWithProviders(<KundliScreen />, "hi");
    const text = extractAllText(tree.toJSON());

    expect(text).toContain("कुण्डली (जन्म पत्रिका)");
    expect(text).toContain("वैदिक ज्योतिष के माध्यम से अपनी जीवन यात्रा");

    // Hindi sections preserved
    expect(text).toContain("निःशुल्क कुण्डली बनाएं");
    expect(text).toContain("हस्तलिखित कुण्डली प्राप्त करें");
    expect(text).toContain("ज्योतिषाचार्य विशेषज्ञ चुनें");
    expect(text).toContain("सभी देखें →");
    expect(text).toContain("हस्तलिखित कुण्डली");
    expect(text).toContain("प्रारंभिक मूल्य");
    expect(text).toContain("अभी आदेश करें");
  });

  it("ensures zero pictorial emojis in entire KundliScreen including astrologer cards", () => {
    const tree = renderWithProviders(<KundliScreen />, "en");
    const text = extractAllText(tree.toJSON());

    // Absolutely zero pictorial emojis anywhere in rendered text
    expect(
      /[\u{1F300}-\u{1F5FF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{1FA70}-\u{1FAFF}]/u.test(
        text
      )
    ).toBe(false);
  });
});
