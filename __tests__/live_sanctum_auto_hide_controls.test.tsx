/**
 * Live Sanctum Auto-Hide Controls & Full-Screen Immersion Test Suite
 *
 * Validates Google Meet-style automatic show/hide controls in Full-Screen mode:
 * 1. Controls hidden upon entering full-screen mode
 * 2. Tapping video toggles control visibility
 * 3. 4-second inactivity timer automatically fades out controls
 * 4. Control interactions (Mute, Camera, Flip) reset the 4-second timer
 * 5. Leave confirmation dialog and modals prevent auto-hide
 * 6. Exiting full-screen restores permanent visibility
 * 7. Cutoff warnings remain visible even when video controls are hidden
 * 8. Permission warning card ("Camera/Mic permissions missing") is completely removed
 * 9. Customer and Pandit screens both implement identical robust behavior
 */

import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { AppState } from "react-native";
import { useAutoHideControls } from "../src/features/livekit/hooks/useAutoHideControls.ts";

declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

describe("Live Sanctum Auto-Hide Controls Test Suite", () => {
  const panditPath = path.resolve(
    __dirname,
    "../src/features/pandit/screens/PanditLiveSessionScreen.tsx"
  );
  const customerPath = path.resolve(
    __dirname,
    "../src/features/booking/screens/CustomerLiveSessionScreen.tsx"
  );
  const panditSource = fs.readFileSync(panditPath, "utf8");
  const customerSource = fs.readFileSync(customerPath, "utf8");

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe("Part 1: useAutoHideControls Hook Unit Tests", () => {
    test("1. Enters full-screen with controls HIDDEN", () => {
      let hookResult: any;

      const TestComponent = ({ isFullScreen }: { isFullScreen: boolean }) => {
        hookResult = useAutoHideControls({ isFullScreen });
        return null;
      };

      act(() => {
        ReactTestRenderer.create(<TestComponent isFullScreen={true} />);
      });

      // In full-screen mode, controls must start hidden for an immersive experience
      expect(hookResult.areControlsVisible).toBe(false);
    });

    test("2. Standard (non-full-screen) mode keeps controls permanently visible", () => {
      let hookResult: any;

      const TestComponent = ({ isFullScreen }: { isFullScreen: boolean }) => {
        hookResult = useAutoHideControls({ isFullScreen });
        return null;
      };

      act(() => {
        ReactTestRenderer.create(<TestComponent isFullScreen={false} />);
      });

      expect(hookResult.areControlsVisible).toBe(true);

      // Even after 5 seconds, controls remain visible in standard mode
      act(() => {
        jest.advanceTimersByTime(5000);
      });

      expect(hookResult.areControlsVisible).toBe(true);
    });

    test("3. Video tap toggles controls visible, and auto-hides after 4 seconds of inactivity", () => {
      let hookResult: any;

      const TestComponent = () => {
        hookResult = useAutoHideControls({ isFullScreen: true, hideDelayMs: 4000 });
        return null;
      };

      act(() => {
        ReactTestRenderer.create(<TestComponent />);
      });

      expect(hookResult.areControlsVisible).toBe(false);

      // Tap video -> show controls
      act(() => {
        hookResult.toggleControls();
      });

      expect(hookResult.areControlsVisible).toBe(true);

      // After 2 seconds, still visible
      act(() => {
        jest.advanceTimersByTime(2000);
      });
      expect(hookResult.areControlsVisible).toBe(true);

      // After 4 seconds total, controls auto-hide
      act(() => {
        jest.advanceTimersByTime(2000);
      });
      expect(hookResult.areControlsVisible).toBe(false);
    });

    test("4. Tapping video while controls are visible immediately hides them", () => {
      let hookResult: any;

      const TestComponent = () => {
        hookResult = useAutoHideControls({ isFullScreen: true, hideDelayMs: 4000 });
        return null;
      };

      act(() => {
        ReactTestRenderer.create(<TestComponent />);
      });

      // Show controls
      act(() => {
        hookResult.showControls();
      });
      expect(hookResult.areControlsVisible).toBe(true);

      // Tap video again -> hides controls
      act(() => {
        hookResult.toggleControls();
      });
      expect(hookResult.areControlsVisible).toBe(false);
    });

    test("5. Interacting with controls resets the 4-second inactivity timer", () => {
      let hookResult: any;

      const TestComponent = () => {
        hookResult = useAutoHideControls({ isFullScreen: true, hideDelayMs: 4000 });
        return null;
      };

      act(() => {
        ReactTestRenderer.create(<TestComponent />);
      });

      // Show controls at t = 0
      act(() => {
        hookResult.showControls();
      });
      expect(hookResult.areControlsVisible).toBe(true);

      // User interacts at t = 3000ms (e.g. Mute, Camera, Flip)
      act(() => {
        jest.advanceTimersByTime(3000);
        hookResult.resetTimer();
      });
      expect(hookResult.areControlsVisible).toBe(true);

      // At t = 5000ms (2s after reset), controls must STILL be visible
      act(() => {
        jest.advanceTimersByTime(2000);
      });
      expect(hookResult.areControlsVisible).toBe(true);

      // At t = 7100ms (4.1s after reset), controls auto-hide
      act(() => {
        jest.advanceTimersByTime(2100);
      });
      expect(hookResult.areControlsVisible).toBe(false);
    });

    test("6. Active modal or confirmation dialog pauses the auto-hide countdown", () => {
      let hookResult: any;

      const TestComponent = ({ isModalOpen }: { isModalOpen: boolean }) => {
        hookResult = useAutoHideControls({ isFullScreen: true, isModalOpen, hideDelayMs: 4000 });
        return null;
      };

      let renderer: any;
      act(() => {
        renderer = ReactTestRenderer.create(<TestComponent isModalOpen={false} />);
      });

      // Show controls
      act(() => {
        hookResult.showControls();
      });
      expect(hookResult.areControlsVisible).toBe(true);

      // User opens Leave confirmation dialog
      act(() => {
        renderer.update(<TestComponent isModalOpen={true} />);
      });

      // Advance 10 seconds — controls must NEVER auto-hide while modal is active
      act(() => {
        jest.advanceTimersByTime(10000);
      });
      expect(hookResult.areControlsVisible).toBe(true);

      // User dismisses dialog
      act(() => {
        renderer.update(<TestComponent isModalOpen={false} />);
      });

      // Now the 4s timer resumes and auto-hides after 4s
      act(() => {
        jest.advanceTimersByTime(4000);
      });
      expect(hookResult.areControlsVisible).toBe(false);
    });

    test("7. Exiting full-screen restores permanent visibility and clears timers", () => {
      let hookResult: any;

      const TestComponent = ({ isFullScreen }: { isFullScreen: boolean }) => {
        hookResult = useAutoHideControls({ isFullScreen, hideDelayMs: 4000 });
        return null;
      };

      let renderer: any;
      act(() => {
        renderer = ReactTestRenderer.create(<TestComponent isFullScreen={true} />);
      });

      expect(hookResult.areControlsVisible).toBe(false);

      // Exit full-screen
      act(() => {
        renderer.update(<TestComponent isFullScreen={false} />);
      });

      expect(hookResult.areControlsVisible).toBe(true);

      // Advancing timer does nothing in standard mode
      act(() => {
        jest.advanceTimersByTime(6000);
      });
      expect(hookResult.areControlsVisible).toBe(true);
    });

    test("8. AppState backgrounding clears timer and foregrounding safely recalculates", () => {
      let hookResult: any;
      let appStateListener: ((state: string) => void) | null = null;
      jest.spyOn(AppState, "addEventListener").mockImplementation((type: any, listener: any) => {
        if (type === "change") {
          appStateListener = listener;
        }
        return { remove: jest.fn() } as any;
      });

      const TestComponent = () => {
        hookResult = useAutoHideControls({ isFullScreen: true, hideDelayMs: 4000 });
        return null;
      };

      act(() => {
        ReactTestRenderer.create(<TestComponent />);
      });

      act(() => {
        hookResult.showControls();
      });
      expect(hookResult.areControlsVisible).toBe(true);

      // App transitions to background
      act(() => {
        if (appStateListener) appStateListener("background");
      });

      // App transitions back to active in foreground -> timer restarts
      act(() => {
        if (appStateListener) appStateListener("active");
      });
      expect(hookResult.areControlsVisible).toBe(true);

      act(() => {
        jest.advanceTimersByTime(4000);
      });
      expect(hookResult.areControlsVisible).toBe(false);
    });

    test("9. Unmounting cleans up timer without state leaks", () => {
      let hookResult: any;

      const TestComponent = () => {
        hookResult = useAutoHideControls({ isFullScreen: true, hideDelayMs: 4000 });
        return null;
      };

      let renderer: any;
      act(() => {
        renderer = ReactTestRenderer.create(<TestComponent />);
      });

      act(() => {
        hookResult.showControls();
      });

      // Unmount
      act(() => {
        renderer.unmount();
      });

      // Advance timers — should not throw or update unmounted component
      act(() => {
        jest.advanceTimersByTime(5000);
      });
    });
  });

  describe("Part 2: Screen Integration & Static Verification", () => {
    test("10. Both screens import and invoke useAutoHideControls", () => {
      expect(customerSource).toContain("useAutoHideControls");
      expect(panditSource).toContain("useAutoHideControls");
      expect(customerSource).toContain("areControlsVisible");
      expect(panditSource).toContain("areControlsVisible");
      expect(customerSource).toContain("controlsOpacity");
      expect(panditSource).toContain("controlsOpacity");
    });

    test("11. Both screens render a full-screen tap target on the video stage", () => {
      expect(customerSource).toContain("isFullScreen && (");
      expect(customerSource).toContain("onPress={toggleControls}");
      expect(panditSource).toContain("isFullScreen && (");
      expect(panditSource).toContain("onPress={toggleControls}");
    });

    test("12. Both screens bind pointerEvents and opacity to top overlay and bottom dock", () => {
      expect(customerSource).toContain("pointerEvents={isFullScreen ? (areControlsVisible ? \"box-none\" : \"none\") : \"box-none\"}");
      expect(panditSource).toContain("pointerEvents={isFullScreen ? (areControlsVisible ? \"box-none\" : \"none\") : \"box-none\"}");

      expect(customerSource).toContain("pointerEvents={isFullScreen ? (areControlsVisible ? \"auto\" : \"none\") : \"auto\"}");
      expect(panditSource).toContain("pointerEvents={isFullScreen ? (areControlsVisible ? \"auto\" : \"none\") : \"auto\"}");

      expect(customerSource).toContain("isFullScreen && { opacity: controlsOpacity }");
      expect(panditSource).toContain("isFullScreen && { opacity: controlsOpacity }");
    });

    test("13. Both screens bind control actions to resetTimer", () => {
      expect(customerSource).toContain("handleToggleCamera");
      expect(customerSource).toContain("handleToggleMicrophone");
      expect(customerSource).toContain("handleSwitchCamera");
      expect(customerSource).toContain("resetTimer();");

      expect(panditSource).toContain("handleToggleCamera");
      expect(panditSource).toContain("handleToggleMicrophone");
      expect(panditSource).toContain("handleSwitchCamera");
      expect(panditSource).toContain("resetTimer();");
    });

    test("14. Permission warning text card has been completely removed from both screens", () => {
      expect(customerSource).not.toContain("permissionWarning");
      expect(customerSource).not.toContain("Camera/Mic permissions missing");
      expect(panditSource).not.toContain("permissionWarning");
      expect(panditSource).not.toContain("Camera/Mic permissions missing");
    });

    test("15. Cutoff warning banners remain visible with floating zIndex: 35 in full-screen mode", () => {
      expect(customerSource).toContain("warningBannerFullScreen");
      expect(customerSource).toContain("reconnectingBannerFullScreen");
      expect(panditSource).toContain("warningBannerFullScreen");
      expect(panditSource).toContain("reconnectingBannerFullScreen");
      expect(customerSource).toMatch(/warningBannerFullScreen:\s*\{[^}]*zIndex:\s*35/);
      expect(panditSource).toMatch(/warningBannerFullScreen:\s*\{[^}]*zIndex:\s*35/);
    });

    test("16. Leave confirmation dialog workflow is preserved without auto-hide interruption", () => {
      expect(customerSource).toContain("showLeaveDialog");
      expect(customerSource).toContain("handleConfirmLeave");
      expect(panditSource).toContain("showLeaveDialog");
      expect(panditSource).toContain("handleConfirmLeave");
      expect(customerSource).toContain("isModalOpen = showLeaveDialog || showSankalpModal");
      expect(panditSource).toContain("isModalOpen = showLeaveDialog || showSankalpModal");
    });

    test("17. ActionDialog uses valid Android accessibility role 'alert' and never unsupported 'alertdialog'", () => {
      const actionDialogPath = path.resolve(
        __dirname,
        "../src/shared/components/feedback/ActionDialog.tsx"
      );
      const actionDialogSource = fs.readFileSync(actionDialogPath, "utf8");
      expect(actionDialogSource).not.toContain('accessibilityRole="alertdialog"');
      expect(actionDialogSource).toContain('accessibilityRole="alert"');
    });
  });
});

export {};
