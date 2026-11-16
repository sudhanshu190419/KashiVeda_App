// __tests__/kundli_birth_pickers.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import {
  KundliWizardScreen,
  formatDisplayDate,
  formatDisplayTime,
} from "../src/features/kundli/screens/KundliWizardScreen.tsx";
import { FreeKundliWizardScreen } from "../src/features/kundli/free/screens/FreeKundliWizardScreen.tsx";
import { kundliService } from "../src/features/kundli/services/kundliService.ts";
import { freeKundliService } from "../src/features/kundli/free/services/freeKundliService.ts";
import { DatePickerModal } from "../src/shared/components/foundations/DatePickerModal.tsx";
import { TimePickerModal } from "../src/shared/components/foundations/TimePickerModal.tsx";
import { Button } from "../src/shared/components/ui/Button.tsx";

// Mock navigation
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual("@react-navigation/native"),
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
  }),
  useRoute: () => ({
    params: { panditId: "p-test-1" },
  }),
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  SafeAreaView: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const samplePandit = {
  id: "p-test-1",
  display_name: "Acharya Vidyadhar Shastri",
  years_experience: 15,
  kundli_price: 1100,
  kundli_turnaround_days: 3,
  kundli_enabled: true,
  public_status: "available",
};

describe("Vedic Kundli Form - Birth Information Pickers", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(kundliService, "getKundliPandits").mockResolvedValue([samplePandit as any]);
  });

  describe("1. Pure Formatting Helpers (No Timezone Conversion)", () => {
    test("formatDisplayDate formats YYYY-MM-DD into English readable string", () => {
      expect(formatDisplayDate("1995-08-15", false)).toBe("15 August 1995");
      expect(formatDisplayDate("2000-01-01", false)).toBe("1 January 2000");
      expect(formatDisplayDate("1988-12-31", false)).toBe("31 December 1988");
      expect(formatDisplayDate("")).toBe("");
      expect(formatDisplayDate("invalid-date")).toBe("");
    });

    test("formatDisplayDate formats YYYY-MM-DD into Hindi localized string", () => {
      expect(formatDisplayDate("1995-08-15", true)).toBe("15 अगस्त 1995");
      expect(formatDisplayDate("2000-01-01", true)).toBe("1 जनवरी 2000");
      expect(formatDisplayDate("1988-12-31", true)).toBe("31 दिसंबर 1988");
    });

    test("formatDisplayTime formats HH:mm or HH:mm:ss into 12-hour AM/PM string", () => {
      expect(formatDisplayTime("14:30:00")).toBe("02:30 PM");
      expect(formatDisplayTime("14:30")).toBe("02:30 PM");
      expect(formatDisplayTime("09:05:00")).toBe("09:05 AM");
      expect(formatDisplayTime("00:00:00")).toBe("12:00 AM");
      expect(formatDisplayTime("12:00:00")).toBe("12:00 PM");
      expect(formatDisplayTime("23:59:59")).toBe("11:59 PM");
      expect(formatDisplayTime("")).toBe("");
    });
  });

  describe("2. KundliWizardScreen Native Picker Integration", () => {
    test("renders DatePickerModal and TimePickerModal initially hidden", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<KundliWizardScreen />);
      });

      const dateModal = tree.root.findByType(DatePickerModal);
      const timeModal = tree.root.findByType(TimePickerModal);

      expect(dateModal.props.isVisible).toBe(false);
      expect(timeModal.props.isVisible).toBe(false);
    });

    test("tapping Date trigger opens DatePickerModal and selecting date updates display & state", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<KundliWizardScreen />);
      });

      const dobTrigger = tree.root.findByProps({ testID: "kundli-dob-trigger" });
      await act(async () => {
        dobTrigger.props.onPress();
      });

      let dateModal = tree.root.findByType(DatePickerModal);
      expect(dateModal.props.isVisible).toBe(true);

      // Select date
      await act(async () => {
        dateModal.props.onSelectDate("1995-08-15");
      });

      // Modal closes and display value shows "15 August 1995"
      dateModal = tree.root.findByType(DatePickerModal);
      expect(dateModal.props.isVisible).toBe(false);

      const dobInput = dobTrigger.findByProps({ label: "Date of Birth *" });
      expect(dobInput.props.value).toBe("15 August 1995");
      expect(dobInput.props.editable).toBe(false);
    });

    test("tapping Time trigger opens TimePickerModal and selecting time updates display & state", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<KundliWizardScreen />);
      });

      const tobTrigger = tree.root.findByProps({ testID: "kundli-tob-trigger" });
      await act(async () => {
        tobTrigger.props.onPress();
      });

      let timeModal = tree.root.findByType(TimePickerModal);
      expect(timeModal.props.isVisible).toBe(true);

      // Select time in 24-hr format (14:30)
      await act(async () => {
        timeModal.props.onSelectTime("14:30");
      });

      // Modal closes and display value shows "02:30 PM"
      timeModal = tree.root.findByType(TimePickerModal);
      expect(timeModal.props.isVisible).toBe(false);

      const tobInput = tobTrigger.findByProps({ label: "Time of Birth *" });
      expect(tobInput.props.value).toBe("02:30 PM");
      expect(tobInput.props.editable).toBe(false);
    });

    test("submits date as YYYY-MM-DD and time as HH:mm:ss without timezone shift", async () => {
      const createOrderSpy = jest.spyOn(kundliService, "createKundliOrder").mockResolvedValue({
        kundli_order_id: "ord-test-999",
        payment_order_id: "po-test-999",
        price: 1100,
        status: "pending_payment",
        order_number: "KV-KD-2026-TEST",
      });

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<KundliWizardScreen />);
      });

      // 1. Pick date
      const dateModal = tree.root.findByType(DatePickerModal);
      await act(async () => {
        dateModal.props.onSelectDate("1995-08-15");
      });

      // 2. Pick time
      const timeModal = tree.root.findByType(TimePickerModal);
      await act(async () => {
        timeModal.props.onSelectTime("14:30");
      });

      // 3. Enter place of birth
      const placeInput = tree.root.findByProps({ label: "Place of Birth *" });
      await act(async () => {
        placeInput.props.onChangeText("Varanasi, UP, India");
      });

      // 4. Submit
      const buttons = tree.root.findAllByType(Button);
      const submitBtn = buttons[buttons.length - 1];
      await act(async () => {
        await submitBtn.props.onPress();
      });

      expect(createOrderSpy).toHaveBeenCalledWith({
        pandit_id: "p-test-1",
        date_of_birth: "1995-08-15",
        time_of_birth: "14:30:00",
        place_of_birth: "Varanasi, UP, India",
        additional_notes: undefined,
      });

      expect(mockNavigate).toHaveBeenCalledWith("KundliPayment", {
        kundliOrderId: "ord-test-999",
        paymentOrderId: "po-test-999",
        amount: 1100,
        panditName: "Acharya Vidyadhar Shastri",
      });
    });

    test("validation prevents submission if date or time is missing", async () => {
      const createOrderSpy = jest.spyOn(kundliService, "createKundliOrder");

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<KundliWizardScreen />);
      });

      const buttons = tree.root.findAllByType(Button);
      const submitBtn = buttons[buttons.length - 1];

      // Empty submission
      await act(async () => {
        await submitBtn.props.onPress();
      });
      expect(createOrderSpy).not.toHaveBeenCalled();

      // Set date only
      const dateModal = tree.root.findByType(DatePickerModal);
      await act(async () => {
        dateModal.props.onSelectDate("1995-08-15");
      });

      await act(async () => {
        await submitBtn.props.onPress();
      });
      expect(createOrderSpy).not.toHaveBeenCalled();
    });
  });

  describe("3. FreeKundliWizardScreen Native Picker Integration", () => {
    test("renders DatePickerModal and TimePickerModal initially hidden", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<FreeKundliWizardScreen />);
      });

      const dateModal = tree.root.findByProps({ testID: "free-kundli-dob-modal" });
      const timeModal = tree.root.findByProps({ testID: "free-kundli-tob-modal" });

      expect(dateModal.props.isVisible).toBe(false);
      expect(timeModal.props.isVisible).toBe(false);
    });

    test("tapping Date trigger opens DatePickerModal and selecting date updates display & state", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<FreeKundliWizardScreen />);
      });

      const dobTrigger = tree.root.findByProps({ testID: "free-kundli-dob-trigger" });
      await act(async () => {
        dobTrigger.props.onPress();
      });

      let dateModal = tree.root.findByProps({ testID: "free-kundli-dob-modal" });
      expect(dateModal.props.isVisible).toBe(true);

      // Select date
      await act(async () => {
        dateModal.props.onSelectDate("1995-08-15");
      });

      // Modal closes and display value shows "15 August 1995"
      dateModal = tree.root.findByProps({ testID: "free-kundli-dob-modal" });
      expect(dateModal.props.isVisible).toBe(false);

      const dobInput = dobTrigger.findByProps({ label: "Date of Birth *" });
      expect(dobInput.props.value).toBe("15 August 1995");
      expect(dobInput.props.editable).toBe(false);
    });

    test("tapping Time trigger opens TimePickerModal and selecting time updates display & state", async () => {
      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<FreeKundliWizardScreen />);
      });

      const tobTrigger = tree.root.findByProps({ testID: "free-kundli-tob-trigger" });
      await act(async () => {
        tobTrigger.props.onPress();
      });

      let timeModal = tree.root.findByProps({ testID: "free-kundli-tob-modal" });
      expect(timeModal.props.isVisible).toBe(true);

      // Select time in 24-hr format (14:30)
      await act(async () => {
        timeModal.props.onSelectTime("14:30");
      });

      // Modal closes and display value shows "02:30 PM"
      timeModal = tree.root.findByProps({ testID: "free-kundli-tob-modal" });
      expect(timeModal.props.isVisible).toBe(false);

      const tobInput = tobTrigger.findByProps({ label: "Time of Birth *" });
      expect(tobInput.props.value).toBe("02:30 PM");
      expect(tobInput.props.editable).toBe(false);
    });

    test("submits date as YYYY-MM-DD and time as HH:mm:ss without timezone shift", async () => {
      const mockResult: any = {
        engine: { name: "xalen", version: "0.6.0" },
        birth: { date: "1995-08-15", time: "14:30:00", place: "Varanasi, Uttar Pradesh, India" },
        ascendant: { sign: "Scorpio", sign_number: 8 },
        planets: [],
      };
      const calculateSpy = jest
        .spyOn(freeKundliService, "calculateFreeKundli")
        .mockResolvedValue(mockResult);

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<FreeKundliWizardScreen />);
      });

      // 1. Pick date
      const dateModal = tree.root.findByProps({ testID: "free-kundli-dob-modal" });
      await act(async () => {
        dateModal.props.onSelectDate("1995-08-15");
      });

      // 2. Pick time
      const timeModal = tree.root.findByProps({ testID: "free-kundli-tob-modal" });
      await act(async () => {
        timeModal.props.onSelectTime("14:30");
      });

      // 3. Enter place of birth
      const placeInput = tree.root.findByProps({ label: "Place of Birth *" });
      await act(async () => {
        placeInput.props.onChangeText("Varanasi");
      });

      // 4. Submit
      const submitBtn = tree.root.findByProps({ title: "Calculate Sacred Kundli 🔮" });
      await act(async () => {
        await submitBtn.props.onPress();
      });

      expect(calculateSpy).toHaveBeenCalledWith({
        name: undefined,
        birthDate: "1995-08-15",
        birthTime: "14:30:00",
        birthPlace: "Varanasi, Uttar Pradesh, India",
        latitude: 25.3176,
        longitude: 82.9739,
        timezone: "Asia/Kolkata",
      });

      expect(mockNavigate).toHaveBeenCalledWith("FreeKundliResult", {
        kundliData: mockResult,
      });
    });

    test("validation prevents calculation if date or time is missing", async () => {
      const calculateSpy = jest.spyOn(freeKundliService, "calculateFreeKundli");

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<FreeKundliWizardScreen />);
      });

      const submitBtn = tree.root.findByProps({ title: "Calculate Sacred Kundli 🔮" });

      // Empty submission
      await act(async () => {
        await submitBtn.props.onPress();
      });
      expect(calculateSpy).not.toHaveBeenCalled();

      // Set date only
      const dateModal = tree.root.findByProps({ testID: "free-kundli-dob-modal" });
      await act(async () => {
        dateModal.props.onSelectDate("1995-08-15");
      });

      await act(async () => {
        await submitBtn.props.onPress();
      });
      expect(calculateSpy).not.toHaveBeenCalled();
    });
  });
});
