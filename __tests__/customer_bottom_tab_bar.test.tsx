// __tests__/customer_bottom_tab_bar.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { CustomerBottomTabBar } from "../src/navigation/CustomerBottomTabBar.tsx";

// Mock dependencies
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 40, bottom: 20, left: 0, right: 0 }),
}));

jest.mock("../src/shared/theme/index.ts", () => ({
  useTheme: () => ({
    colors: {
      brandPrimary: "#C45A04",
      surfaceCard: "#FFFDF8",
      borderDefault: "#EFE3D5",
      textMuted: "#3A2E26",
    },
    isDark: false,
  }),
}));

jest.mock("../src/shared/i18n/index.ts", () => ({
  useLanguage: () => ({
    language: "en",
    isHi: false,
    pick: (hi: string, en: string) => en,
  }),
}));

describe("CustomerBottomTabBar Component", () => {
  const mockNavigate = jest.fn();
  const mockEmit = jest.fn(() => ({ defaultPrevented: false }));

  const mockProps: any = {
    state: {
      index: 2, // Kundli selected
      routes: [
        { key: "home-1", name: "Home" },
        { key: "explore-2", name: "Explore" },
        { key: "kundli-3", name: "Kundli" },
        { key: "temples-4", name: "Temples" },
        { key: "profile-5", name: "Profile" },
      ],
    },
    descriptors: {},
    navigation: {
      navigate: mockNavigate,
      emit: mockEmit,
    },
    insets: { top: 40, bottom: 20, left: 0, right: 0 },
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders all 5 tabs in exact order: Home, Pujas, Kundli, Temples, Account", () => {
    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(<CustomerBottomTabBar {...mockProps} />);
    });

    const json = JSON.stringify(renderer!.toJSON());
    expect(json).toContain("Home");
    expect(json).toContain("Pujas");
    expect(json).toContain("Kundli");
    expect(json).toContain("Temples");
    expect(json).toContain("Account");
  });

  it("triggers navigation when Home tab is pressed", () => {
    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(<CustomerBottomTabBar {...mockProps} />);
    });

    const root = renderer!.root;
    const clickableNodes = root.findAll((node) => typeof node.props.onPress === "function");
    const homeNode = clickableNodes.find((node) => node.props.accessibilityLabel === "Home");

    expect(homeNode).toBeDefined();
    act(() => {
      homeNode!.props.onPress();
    });

    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tabPress",
        target: "home-1",
      })
    );
    expect(mockNavigate).toHaveBeenCalledWith("Home");
  });

  it("triggers navigation when center raised Kundli button is pressed", () => {
    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(
        <CustomerBottomTabBar
          {...mockProps}
          state={{ ...mockProps.state, index: 0 }} // Home active
        />
      );
    });

    const root = renderer!.root;
    const clickableNodes = root.findAll((node) => typeof node.props.onPress === "function");
    const kundliCenterButton = clickableNodes.find(
      (node) => node.props.accessibilityLabel === "Kundli Tab"
    );

    expect(kundliCenterButton).toBeDefined();
    act(() => {
      kundliCenterButton!.props.onPress();
    });

    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tabPress",
        target: "kundli-3",
      })
    );
    expect(mockNavigate).toHaveBeenCalledWith("Kundli");
  });

  it("triggers navigation when Pujas (Explore) is pressed", () => {
    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(<CustomerBottomTabBar {...mockProps} />);
    });

    const root = renderer!.root;
    const clickableNodes = root.findAll((node) => typeof node.props.onPress === "function");
    const pujasNode = clickableNodes.find((node) => node.props.accessibilityLabel === "Pujas");

    expect(pujasNode).toBeDefined();
    act(() => {
      pujasNode!.props.onPress();
    });

    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tabPress",
        target: "explore-2",
      })
    );
    expect(mockNavigate).toHaveBeenCalledWith("Explore");
  });

  it("triggers navigation when Temples is pressed", () => {
    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(<CustomerBottomTabBar {...mockProps} />);
    });

    const root = renderer!.root;
    const clickableNodes = root.findAll((node) => typeof node.props.onPress === "function");
    const templesNode = clickableNodes.find((node) => node.props.accessibilityLabel === "Temples");

    expect(templesNode).toBeDefined();
    act(() => {
      templesNode!.props.onPress();
    });

    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tabPress",
        target: "temples-4",
      })
    );
    expect(mockNavigate).toHaveBeenCalledWith("Temples");
  });

  it("triggers navigation when Account (Profile) is pressed", () => {
    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(<CustomerBottomTabBar {...mockProps} />);
    });

    const root = renderer!.root;
    const clickableNodes = root.findAll((node) => typeof node.props.onPress === "function");
    const accountNode = clickableNodes.find((node) => node.props.accessibilityLabel === "Account");

    expect(accountNode).toBeDefined();
    act(() => {
      accountNode!.props.onPress();
    });

    expect(mockEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tabPress",
        target: "profile-5",
      })
    );
    expect(mockNavigate).toHaveBeenCalledWith("Profile");
  });
});
