// __tests__/all_pujas_card_redesign.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { PujaCard, resolvePujaBenefit, resolvePujaDuration } from "../src/features/discovery/components/PujaCard";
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
  if (Array.isArray(node)) return node.map(extractAllText).join("");
  if (node.children) return extractAllText(node.children);
  return "";
}

const renderWithProviders = (children: React.ReactElement) => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    renderer = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <ThemeProvider initialColorScheme="light">
          <LanguageProvider initialLanguage="en">{children}</LanguageProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    );
  });
  return renderer;
};

describe("All Pujas Page — Sacred Puja Cards Redesign", () => {
  it("renders Griha Test card exactly matching reference (60 mins, peace and positivity benefit, chevron)", () => {
    const onPress = jest.fn();
    const tree = renderWithProviders(
      <PujaCard
        puja={{
          id: "p-griha",
          name: "Griha Test",
          description: null,
          category_id: null,
          default_duration_minutes: null,
          allowed_modes: ["home"],
          is_active: true,
          created_at: new Date().toISOString(),
        }}
        onPress={onPress}
      />
    );

    const text = extractAllText(tree.toJSON());
    expect(text).toContain("Griha Test");
    expect(text).toContain("For peace and positivity in home");
    expect(text).toContain("60 mins");

    // Press card
    const root = tree.root;
    const button = root.findByProps({ accessibilityRole: "button" });
    expect(button).toBeDefined();
    act(() => {
      button.props.onPress();
    });
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("renders Rudrabhishek Pooja card (90 mins, health & protection benefit)", () => {
    const tree = renderWithProviders(
      <PujaCard
        puja={{
          id: "p-rudra",
          name: "Rudrabhishek Pooja",
          description: null,
          category_id: null,
          default_duration_minutes: 90,
          allowed_modes: ["home", "temple", "remote"],
          is_active: true,
          created_at: new Date().toISOString(),
        }}
        onPress={jest.fn()}
      />
    );

    const text = extractAllText(tree.toJSON());
    expect(text).toContain("Rudrabhishek Pooja");
    expect(text).toContain("For health, protection and removal of obstacles");
    expect(text).toContain("90 mins");
  });

  it("renders Lakshmi Pooja card (60 mins, wealth and prosperity benefit)", () => {
    const tree = renderWithProviders(
      <PujaCard
        puja={{
          id: "p-lakshmi",
          name: "Lakshmi Pooja",
          description: null,
          category_id: null,
          default_duration_minutes: 60,
          allowed_modes: ["home", "remote"],
          is_active: true,
          created_at: new Date().toISOString(),
        }}
        onPress={jest.fn()}
      />
    );

    const text = extractAllText(tree.toJSON());
    expect(text).toContain("Lakshmi Pooja");
    expect(text).toContain("For wealth, prosperity and financial growth");
    expect(text).toContain("60 mins");
  });

  it("renders Ganesh Pooja card (45 mins, success in new beginnings benefit)", () => {
    const tree = renderWithProviders(
      <PujaCard
        puja={{
          id: "p-ganesh",
          name: "Ganesh Pooja",
          description: null,
          category_id: null,
          default_duration_minutes: 45,
          allowed_modes: ["home"],
          is_active: true,
          created_at: new Date().toISOString(),
        }}
        onPress={jest.fn()}
      />
    );

    const text = extractAllText(tree.toJSON());
    expect(text).toContain("Ganesh Pooja");
    expect(text).toContain("For success in new beginnings");
    expect(text).toContain("45 mins");
  });

  it("renders Satyanarayan Pooja card (120 mins, well-being and family harmony benefit)", () => {
    const tree = renderWithProviders(
      <PujaCard
        puja={{
          id: "p-satya",
          name: "Satyanarayan Pooja",
          description: null,
          category_id: null,
          default_duration_minutes: 120,
          allowed_modes: ["home"],
          is_active: true,
          created_at: new Date().toISOString(),
        }}
        onPress={jest.fn()}
      />
    );

    const text = extractAllText(tree.toJSON());
    expect(text).toContain("Satyanarayan Pooja");
    expect(text).toContain("For overall well-being and family harmony");
    expect(text).toContain("120 mins");
  });

  it("renders Navgrah Shanti Pooja card (90 mins, planetary doshas benefit)", () => {
    const tree = renderWithProviders(
      <PujaCard
        puja={{
          id: "p-navgrah",
          name: "Navgrah Shanti Pooja",
          description: null,
          category_id: null,
          default_duration_minutes: 90,
          allowed_modes: ["home", "temple"],
          is_active: true,
          created_at: new Date().toISOString(),
        }}
        onPress={jest.fn()}
      />
    );

    const text = extractAllText(tree.toJSON());
    expect(text).toContain("Navgrah Shanti Pooja");
    expect(text).toContain("For peace from planetary doshas");
    expect(text).toContain("90 mins");
  });

  it("prioritizes database-configured description over default fallback", () => {
    const tree = renderWithProviders(
      <PujaCard
        puja={{
          id: "p-custom",
          name: "Special Anushthan",
          description: "Custom sacred invocation by Vedic Acharyas",
          category_id: null,
          default_duration_minutes: 75,
          allowed_modes: ["home"],
          is_active: true,
          created_at: new Date().toISOString(),
        }}
        onPress={jest.fn()}
      />
    );

    const text = extractAllText(tree.toJSON());
    expect(text).toContain("Special Anushthan");
    expect(text).toContain("Custom sacred invocation by Vedic Acharyas");
    expect(text).toContain("75 mins");
  });

  it("contains zero pictorial emojis across all cards", () => {
    const names = [
      "Griha Test",
      "Rudrabhishek Pooja",
      "Lakshmi Pooja",
      "Ganesh Pooja",
      "Satyanarayan Pooja",
      "Navgrah Shanti Pooja",
    ];

    for (const name of names) {
      const tree = renderWithProviders(
        <PujaCard
          puja={{
            id: `p-${name}`,
            name,
            description: null,
            category_id: null,
            default_duration_minutes: null,
            allowed_modes: ["home"],
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          onPress={jest.fn()}
        />
      );

      const text = extractAllText(tree.toJSON());
      expect(/[\u{1F300}-\u{1F5FF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{1FA70}-\u{1FAFF}]/u.test(text)).toBe(false);
    }
  });
});
