// __tests__/pandit_detail_initial_state.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { ThemeProvider } from "../src/shared/theme";
import { LanguageProvider } from "../src/shared/i18n";
import { PanditDetailScreen } from "../src/features/discovery/screens/PanditDetailScreen";
import { discoveryService } from "../src/features/discovery/services/discoveryService";

const mockGoBack = jest.fn();
let mockRouteParams: any = {};

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: mockGoBack }),
  useRoute: () => ({ params: mockRouteParams }),
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// Only the service is mocked: the real usePanditDetail hook runs.
jest.mock("../src/features/discovery/services/discoveryService", () => ({
  discoveryService: {
    fetchPanditDetail: jest.fn(),
    fetchPanditVideos: jest.fn(),
  },
}));

const fetchPanditDetail = discoveryService.fetchPanditDetail as jest.Mock;
const fetchPanditVideos = discoveryService.fetchPanditVideos as jest.Mock;

const detailResult = (pandit: any, offerings: any[] = [], reviews: any[] = []) => ({
  pandit,
  offerings,
  reviews,
});

const basePanditA = {
  id: "pandit-a",
  display_name: "Acharya A",
  avatar_url: "https://example.com/a.jpg",
  bio: "Senior Vedic scholar based in Ayodhya.",
  years_experience: 12,
  languages: ["Hindi", "Sanskrit"],
  offering_names: ["Rudrabhishek"],
  city: "Ayodhya",
  rating_avg: 4.6,
  rating_count: 24,
};

const basePanditB = {
  id: "pandit-b",
  display_name: "Acharya B",
  avatar_url: null,
  bio: "Temple priest from Madurai.",
  years_experience: 7,
  languages: ["Tamil"],
  offering_names: ["Ganapathi Homam"],
  city: "Madurai",
  rating_avg: 4.9,
  rating_count: 51,
};

function renderScreen() {
  return ReactTestRenderer.create(
    <ThemeProvider initialColorScheme="light">
      <LanguageProvider initialLanguage="en">
        <PanditDetailScreen />
      </LanguageProvider>
    </ThemeProvider>
  );
}

function updateScreen(tree: any) {
  tree.update(
    <ThemeProvider initialColorScheme="light">
      <LanguageProvider initialLanguage="en">
        <PanditDetailScreen />
      </LanguageProvider>
    </ThemeProvider>
  );
}

function extractText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join(" ");
  if (node.children) return extractText(node.children);
  return "";
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const FABRICATED_VALUES = [
  "Kashi (Varanasi)",
  "काशी (वाराणसी)",
  "4 Years Experience",
  "18 Years",
  "240+",
  "180+",
  "Videos (3)",
  "Pujas (8)",
  "Reviews (128)",
  "Shri Rudram",
  "Mahamrityunjaya",
  "Shanti Path",
  "Hindi, Sanskrit, English",
  "Rudrabhishek, Mahamrityunjaya Jaap",
];

const expectNoFabricatedProfileData = (text: string) => {
  FABRICATED_VALUES.forEach((value) => {
    expect(text).not.toContain(value);
  });
};

describe("Pandit Detail initial state", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRouteParams = { panditId: "pandit-a", panditName: "Acharya A" };
    fetchPanditVideos.mockResolvedValue([]);
  });

  it("shows a neutral skeleton and no fabricated profile while the profile loads", async () => {
    const pending = deferred<any>();
    fetchPanditDetail.mockReturnValue(pending.promise);

    let tree: any;
    await act(async () => {
      tree = renderScreen();
    });

    const text = extractText(tree.toJSON());
    expect(text).toContain("Loading profile");
    expect(text).toContain("Acharya A"); // real name from route params
    expectNoFabricatedProfileData(text);

    await act(async () => {
      pending.resolve(detailResult(basePanditA));
    });

    const loaded = extractText(tree.toJSON());
    expect(loaded).toContain("Ayodhya");
    expect(loaded).toContain("12 Years Experience");
    expect(loaded).toContain("Acharya A");
    expect(loaded).not.toContain("Loading profile");
  });

  it("renders the profile without waiting for delayed videos", async () => {
    const pendingVideos = deferred<any[]>();
    fetchPanditVideos.mockReturnValue(pendingVideos.promise);
    fetchPanditDetail.mockResolvedValue(detailResult(basePanditA));

    let tree: any;
    await act(async () => {
      tree = renderScreen();
    });

    let text = extractText(tree.toJSON());
    expect(text).toContain("Ayodhya");
    expect(text).toContain("Videos (0)");
    expect(text).toContain("Loading videos");

    await act(async () => {
      pendingVideos.resolve([
        { id: "v1", title: "Real Recitation", durationLabel: "01:10", durationSeconds: 70 },
      ]);
    });

    text = extractText(tree.toJSON());
    expect(text).toContain("Real Recitation");
    expect(text).toContain("Videos (1)");
  });

  it("keeps the profile visible when video retrieval fails", async () => {
    fetchPanditVideos.mockRejectedValue(new Error("storage unavailable"));
    fetchPanditDetail.mockResolvedValue(detailResult(basePanditA));

    let tree: any;
    await act(async () => {
      tree = renderScreen();
    });

    const text = extractText(tree.toJSON());
    expect(text).toContain("Ayodhya");
    expect(text).toContain("Videos (0)");
    expect(text).toContain("No recitation videos added yet.");
  });

  it("hides absent optional information instead of inventing it", async () => {
    mockRouteParams = { panditId: "pandit-empty", panditName: "Acharya Empty" };
    fetchPanditDetail.mockResolvedValue(
      detailResult({
        id: "pandit-empty",
        display_name: "Acharya Empty",
        avatar_url: null,
        bio: null,
        years_experience: null,
        languages: null,
        offering_names: null,
        city: null,
        rating_avg: null,
        rating_count: 0,
      })
    );

    let tree: any;
    await act(async () => {
      tree = renderScreen();
    });

    const text = extractText(tree.toJSON());
    expectNoFabricatedProfileData(text);
    expect(text).not.toContain("Years Experience");
    expect(text).not.toContain("Languages");
    expect(text).not.toContain("Specialization");
    expect(text).toContain("has not added a biography yet");
    expect(text).toContain("Pujas (0)");
    expect(text).toContain("Videos (0)");
    expect(text).toContain("Reviews (0)");
    expect(text).toContain("New Pandit Ji");
    // Neutral initials placeholder instead of another pandit's portrait.
    expect(text).toContain("AE");
  });

  it("never shows Pandit A's data inside Pandit B's profile", async () => {
    fetchPanditDetail.mockResolvedValueOnce(detailResult(basePanditA));

    let tree: any;
    await act(async () => {
      tree = renderScreen();
    });
    expect(extractText(tree.toJSON())).toContain("Ayodhya");

    const pendingB = deferred<any>();
    fetchPanditDetail.mockReturnValue(pendingB.promise);
    mockRouteParams = { panditId: "pandit-b", panditName: "Acharya B" };

    await act(async () => {
      updateScreen(tree);
    });

    const duringSwitch = extractText(tree.toJSON());
    expect(duringSwitch).not.toContain("Ayodhya");
    expect(duringSwitch).not.toContain("Acharya A");
    expect(duringSwitch).not.toContain("12 Years Experience");
    expect(duringSwitch).toContain("Loading profile");

    await act(async () => {
      pendingB.resolve(detailResult(basePanditB));
    });

    const loaded = extractText(tree.toJSON());
    expect(loaded).toContain("Madurai");
    expect(loaded).toContain("Acharya B");
    expect(loaded).not.toContain("Ayodhya");
  });

  it("ignores a stale response that resolves after the newer selection", async () => {
    const pendingA = deferred<any>();
    const pendingB = deferred<any>();

    mockRouteParams = { panditId: "pandit-a", panditName: "Acharya A" };
    fetchPanditDetail.mockReturnValueOnce(pendingA.promise);

    let tree: any;
    await act(async () => {
      tree = renderScreen();
    });

    mockRouteParams = { panditId: "pandit-b", panditName: "Acharya B" };
    fetchPanditDetail.mockReturnValueOnce(pendingB.promise);
    await act(async () => {
      updateScreen(tree);
    });

    await act(async () => {
      pendingB.resolve(detailResult(basePanditB));
    });
    expect(extractText(tree.toJSON())).toContain("Madurai");

    // Pandit A's response arrives last and must be discarded.
    await act(async () => {
      pendingA.resolve(detailResult(basePanditA));
    });

    const text = extractText(tree.toJSON());
    expect(text).toContain("Madurai");
    expect(text).toContain("Acharya B");
    expect(text).not.toContain("Ayodhya");
    expect(text).not.toContain("Acharya A");
  });
});
