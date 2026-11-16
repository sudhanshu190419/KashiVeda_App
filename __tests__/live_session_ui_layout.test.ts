/**
 * Live Video Sanctum UI Layout Hierarchy & Responsiveness Tests
 *
 * Validates layout hierarchy, safe area handling, touch target sizes,
 * PiP boundedness, non-overlapping warning banners, and responsive spacing
 * for both PanditLiveSessionScreen and CustomerLiveSessionScreen.
 */

declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

describe("Live Video Sanctum UI Layout Hierarchy & Responsiveness", () => {
  const panditPath = path.resolve(
    __dirname,
    "../src/features/pandit/screens/PanditLiveSessionScreen.tsx"
  );
  const customerPath = path.resolve(
    __dirname,
    "../src/features/booking/screens/CustomerLiveSessionScreen.tsx"
  );
  const controlBarPath = path.resolve(
    __dirname,
    "../src/features/livekit/components/ControlBar.tsx"
  );

  const panditSource = fs.readFileSync(panditPath, "utf8");
  const customerSource = fs.readFileSync(customerPath, "utf8");
  const controlBarSource = fs.readFileSync(controlBarPath, "utf8");

  describe("Section 1: Header Non-Overlapping & Touch Target Verification", () => {
    it("ensures Pandit header uses flex layout and safe-area top inset without absolute positioning", () => {
      expect(panditSource).toContain("styles.headerContainer");
      expect(panditSource).toContain("insets.top > 0 ? insets.top : spacing.sm");
      // Top header should NOT be absolutely positioned
      expect(panditSource).not.toMatch(/headerContainer:\s*\{[^}]*position:\s*["']absolute["']/);
    });

    it("ensures Customer header uses flex layout and safe-area top inset without absolute positioning", () => {
      expect(customerSource).toContain("styles.headerContainer");
      expect(customerSource).toContain("insets.top > 0 ? insets.top : spacing.sm");
      expect(customerSource).not.toMatch(/headerContainer:\s*\{[^}]*position:\s*["']absolute["']/);
    });

    it("guarantees Back and Flip Camera buttons have minimum 48x48dp touch targets in both screens", () => {
      const minTouchTargetRegex = /headerIconButton:\s*\{[^}]*width:\s*48[^}]*height:\s*48/s;
      expect(panditSource).toMatch(minTouchTargetRegex);
      expect(customerSource).toMatch(minTouchTargetRegex);
    });

    it("integrates LiveStatusPill cleanly in header without competing with title or buttons", () => {
      expect(panditSource).toContain("<LiveStatusPill");
      expect(panditSource).toContain("customLabel=\"PANDIT STREAMING\"");
      expect(customerSource).toContain("<LiveStatusPill");
      expect(customerSource).toContain("customLabel=\"LIVE RITUAL\"");
    });

    it("ensures Live Video Sanctum header title text is rendered in pure white (#FFFFFF)", () => {
      expect(panditSource).toMatch(/color=["']#FFFFFF["'][^>]*style=\{[^}]*styles\.headerTitle/s);
      expect(customerSource).toMatch(/color=["']#FFFFFF["'][^>]*style=\{[^}]*styles\.headerTitle/s);
      expect(panditSource).toMatch(/headerTitle:\s*\{[^}]*color:\s*["']#FFFFFF["']/s);
      expect(customerSource).toMatch(/headerTitle:\s*\{[^}]*color:\s*["']#FFFFFF["']/s);
    });
  });

  describe("Section 2: Non-Overlapping Cutoff Warning Banner", () => {
    it("ensures warning banner renders in natural flex layout below header, not pinned at absolute coordinates", () => {
      // In old code, cutoffWarningBanner had position: "absolute", top: 56
      expect(panditSource).not.toMatch(/warningBanner:\s*\{[^}]*position:\s*["']absolute["']/);
      expect(customerSource).not.toMatch(/warningBanner:\s*\{[^}]*position:\s*["']absolute["']/);
      expect(panditSource).toContain("styles.warningBanner");
      expect(customerSource).toContain("styles.warningBanner");
    });

    it("displays both 5min and 1min warnings with distinct color styling", () => {
      expect(panditSource).toContain('cutoffWarning === "1min" ? "#DC2626" : "#D97706"');
      expect(customerSource).toContain('cutoffWarning === "1min" ? "#DC2626" : "#D97706"');
    });
  });

  describe("Section 3: Video Stage & PiP Boundedness", () => {
    it("ensures videoStage has overflow hidden and relative positioning to bound PiP", () => {
      expect(panditSource).toMatch(/videoStage:\s*\{[^}]*overflow:\s*["']hidden["']/s);
      expect(panditSource).toMatch(/videoStage:\s*\{[^}]*position:\s*["']relative["']/s);
      expect(customerSource).toMatch(/videoStage:\s*\{[^}]*overflow:\s*["']hidden["']/s);
      expect(customerSource).toMatch(/videoStage:\s*\{[^}]*position:\s*["']relative["']/s);
    });

    it("bounds all 4 PiP corners strictly within the video stage (12dp padding)", () => {
      // Corner positions in videoStage must use 12dp bounds
      expect(panditSource).toContain("return { bottom: 12, right: 12 };");
      expect(panditSource).toContain("return { bottom: 12, left: 12 };");
      expect(panditSource).toContain("return { top: 12, left: 12 };");
      expect(panditSource).toContain("return { top: 12, right: 12 };");

      expect(customerSource).toContain("return { bottom: 12, right: 12 };");
      expect(customerSource).toContain("return { bottom: 12, left: 12 };");
      expect(customerSource).toContain("return { top: 12, left: 12 };");
      expect(customerSource).toContain("return { top: 12, right: 12 };");
    });

    it("ensures PiP is placed strictly inside videoStage viewport", () => {
      // selfPipContainer is placed inside videoStage
      const pipPanditIndex = panditSource.indexOf("selfPipContainer");
      const videoStageClosePanditIndex = panditSource.indexOf("</View>", pipPanditIndex);
      expect(pipPanditIndex).toBeGreaterThan(0);
      expect(pipPanditIndex).toBeLessThan(videoStageClosePanditIndex);

      const pipCustomerIndex = customerSource.indexOf("selfPipContainer");
      const videoStageCloseCustomerIndex = customerSource.indexOf("</View>", pipCustomerIndex);
      expect(pipCustomerIndex).toBeGreaterThan(0);
      expect(pipCustomerIndex).toBeLessThan(videoStageCloseCustomerIndex);
    });
  });

  describe("Section 4: Sacred Ritual Card & Purnahuti Removal", () => {
    it("verifies that Sacred Sankalp Recitation card has been completely removed to maximize video stage", () => {
      expect(panditSource).not.toContain("isSankalpExpanded");
      expect(panditSource).not.toContain("Shastric Sankalp Recitation");
      expect(panditSource).not.toContain("styles.ritualSection");
      expect(customerSource).not.toContain("isMantraExpanded");
      expect(customerSource).not.toContain("Sacred Sankalp Recitation");
      expect(customerSource).not.toContain("styles.ritualSection");
    });

    it("verifies that the non-functional Purnahuti escrow release button and dialog have been completely removed", () => {
      expect(panditSource).not.toContain("purnahutiMarkerButton");
      expect(panditSource).not.toContain("showPurnahutiConfirm");
      expect(panditSource).not.toContain("handleConfirmPurnahuti");
      expect(customerSource).not.toContain("purnahutiMarkerButton");
      expect(customerSource).not.toContain("showPurnahutiConfirm");
      expect(customerSource).not.toContain("handleConfirmPurnahuti");
    });
  });

  describe("Section 5: Safe Area & Media Control Dock", () => {
    it("respects safeAreaInsets.bottom on the bottom dock in both screens", () => {
      expect(panditSource).toContain("insets.bottom > 0 ? insets.bottom : spacing.xs");
      expect(customerSource).toContain("insets.bottom > 0 ? insets.bottom : spacing.xs");
    });

    it("renders ControlBar with uncompressed media controls", () => {
      expect(panditSource).toContain("<ControlBar");
      expect(customerSource).toContain("<ControlBar");
    });
  });

  describe("Section 6: Devotional Sanctum Labels & Technical ID Hiding", () => {
    it("ensures technical room_uuid and ROOM ACTIVE are completely removed from both screens", () => {
      expect(panditSource).not.toContain("ROOM ACTIVE");
      expect(panditSource).not.toContain("{roomName}");
      expect(customerSource).not.toContain("ROOM ACTIVE");
      expect(customerSource).not.toContain("{roomName}");
    });

    it("displays '🟢 Sanctum Ready' indicator in both Pandit and Customer screens", () => {
      expect(panditSource).toContain("Sanctum Ready");
      expect(panditSource).toContain("🟢");
      expect(customerSource).toContain("Sanctum Ready");
      expect(customerSource).toContain("🟢");
    });

    it("displays 'Connecting to Sanctum' instead of 'Connecting to room' in both screens", () => {
      expect(panditSource).toContain("Connecting to Sanctum");
      expect(customerSource).toContain("Connecting to Sanctum");
      expect(panditSource).not.toMatch(/Connecting to \$\{roomName\}/);
      expect(customerSource).not.toMatch(/Connecting to \$\{roomName\}/);
    });
  });

  describe("Section 7: Full-Screen & Landscape Orientation Support", () => {
    it("supports dynamic window dimensions and landscape detection without external dependencies", () => {
      expect(panditSource).toContain("useWindowDimensions");
      expect(customerSource).toContain("useWindowDimensions");
      expect(panditSource).toContain("isLandscape = width > height");
      expect(customerSource).toContain("isLandscape = width > height");
    });

    it("toggles full-screen mode cleanly in both Pandit and Customer screens", () => {
      expect(panditSource).toContain("isFullScreen");
      expect(panditSource).toContain("setIsFullScreen");
      expect(customerSource).toContain("isFullScreen");
      expect(customerSource).toContain("setIsFullScreen");
      expect(panditSource).toContain("styles.videoStageFullScreen");
      expect(customerSource).toContain("styles.videoStageFullScreen");
      expect(panditSource).toContain("styles.bottomDockFullScreen");
      expect(customerSource).toContain("styles.bottomDockFullScreen");
    });

    it("ensures ControlBar integrates full-screen toggle with expand/contract icons", () => {
      expect(controlBarSource).toContain("isFullScreen");
      expect(controlBarSource).toContain("onToggleFullScreen");
      expect(controlBarSource).toContain("expand-outline");
      expect(controlBarSource).toContain("contract-outline");
    });

    it("ensures ControlBar provides single-row compact layout in landscape mode", () => {
      expect(controlBarSource).toContain("isLandscape");
      expect(controlBarSource).toContain("controlsRowLandscape");
      expect(controlBarSource).toContain("leaveButtonLandscape");
    });

    it("adjusts video objectFit to avoid distortion in landscape mode", () => {
      expect(panditSource).toContain('objectFit={isLandscape ? "contain" : "cover"}');
      expect(customerSource).toContain('objectFit={isLandscape ? "contain" : "cover"}');
    });
  });

  describe("Section 8: Floating Self-Preview Drag & Responsive Scaling", () => {
    it("implements PanResponder for smooth drag-and-snap of the self-preview", () => {
      expect(panditSource).toContain("PanResponder.create");
      expect(customerSource).toContain("PanResponder.create");
      expect(panditSource).toContain("panResponder.panHandlers");
      expect(customerSource).toContain("panResponder.panHandlers");
    });

    it("supports tablet-optimized scaling for the self-preview", () => {
      expect(panditSource).toContain("isTablet");
      expect(customerSource).toContain("isTablet");
      expect(panditSource).toContain("selfPipContainerTablet");
      expect(customerSource).toContain("selfPipContainerTablet");
      expect(controlBarSource).toMatch(/maxWidth:\s*680/);
    });

    it("snaps self-preview to top-right in landscape and bottom-right in portrait", () => {
      expect(panditSource).toContain("setPipCornerIndex(3); // top-right in landscape");
      expect(customerSource).toContain("setPipCornerIndex(3); // top-right in landscape");
      expect(panditSource).toContain("setPipCornerIndex(0); // bottom-right in portrait");
      expect(customerSource).toContain("setPipCornerIndex(0); // bottom-right in portrait");
    });
  });

  describe("Section 9: Android Back Navigation & Ritual Info Modal", () => {
    it("intercepts Android Back button to exit full-screen first before prompting leave", () => {
      expect(panditSource).toContain("BackHandler.addEventListener(\"hardwareBackPress\"");
      expect(customerSource).toContain("BackHandler.addEventListener(\"hardwareBackPress\"");
      expect(panditSource).toContain("if (isFullScreen) {");
      expect(customerSource).toContain("if (isFullScreen) {");
    });

    it("provides on-demand collapsible Sacred Ritual & Sankalp Modal without financial side-effects", () => {
      expect(panditSource).toContain("showSankalpModal");
      expect(customerSource).toContain("showSankalpModal");
      expect(panditSource).toContain("shastricText");
      expect(customerSource).toContain("shastricText");
      // Zero purnahuti escrow releases or financial triggers
      expect(panditSource).not.toContain("purnahutiMarkerButton");
      expect(customerSource).not.toContain("purnahutiMarkerButton");
    });

    it("preserves AppState foreground recheck and cutoff timer resilience", () => {
      expect(panditSource).toContain("AppState.addEventListener(\"change\"");
      expect(customerSource).toContain("AppState.addEventListener(\"change\"");
      expect(panditSource).toContain("remainingMs <= 0");
      expect(customerSource).toContain("remainingMs <= 0");
    });
  });

  describe("Section 10: Full-Screen Polish & Non-Overlapping Layout Refinements", () => {
    it("ensures duplicate floating expand button is completely removed from video stage", () => {
      // In both screens, floatingExpandBtn should not be rendered inside video stage
      expect(panditSource).not.toMatch(/videoStage.*styles\.floatingExpandBtn.*<\/View>/s);
      expect(customerSource).not.toMatch(/videoStage.*styles\.floatingExpandBtn.*<\/View>/s);
    });

    it("ensures exactly one clearly identifiable Exit Full Screen button exists in floating header", () => {
      expect(panditSource).toContain("styles.exitFullScreenHeaderBtn");
      expect(customerSource).toContain("styles.exitFullScreenHeaderBtn");
      expect(panditSource).toContain("contract-outline");
      expect(customerSource).toContain("contract-outline");
      expect(panditSource).toContain('"Exit Full"');
      expect(customerSource).toContain('"Exit Full"');
    });

    it("elevates self-preview (PiP) strictly above bottom dock in full-screen mode", () => {
      expect(panditSource).toContain("const bottomPad = (isLandscape ? 68 : 124)");
      expect(customerSource).toContain("const bottomPad = (isLandscape ? 68 : 124)");
      expect(panditSource).toContain("styles.selfPipContainer");
      expect(customerSource).toContain("styles.selfPipContainer");
    });

    it("uses compact devotional glyph and centered typography in waiting state", () => {
      expect(panditSource).toContain("SolarBrandGlyph size={isLandscape ? 52 : 64}");
      expect(customerSource).toContain("SolarBrandGlyph size={isLandscape ? 52 : 64}");
      expect(panditSource).toContain("styles.waitingContainer");
      expect(customerSource).toContain("styles.waitingContainer");
    });

    it("uses compact vertical padding in ControlBar for clean mobile viewport utilization", () => {
      expect(controlBarSource).toMatch(/container:\s*\{[^}]*paddingVertical:\s*8/);
      expect(controlBarSource).toMatch(/containerLandscape:\s*\{[^}]*paddingVertical:\s*5/);
      expect(controlBarSource).toContain("styles.leaveButton");
    });
  });
});

export {};


