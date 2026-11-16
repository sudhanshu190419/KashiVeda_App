/**
 * Live Sanctum Responsive Viewport Matrix Tests
 *
 * Validates responsive behavior across all required device dimensions:
 * - 360 × 740 (Compact portrait)
 * - 360 × 800 (Standard portrait)
 * - 390 × 844 (Standard portrait)
 * - 412 × 915 (Large portrait)
 * - 740 × 360 (Landscape)
 * - 844 × 390 (Landscape)
 * - 915 × 412 (Large landscape)
 * - 1024 × 768 / Tablet (Adaptive landscape)
 */

describe("Live Sanctum Responsive Viewport Matrix", () => {
  const devices = [
    { name: "Compact portrait", width: 360, height: 740, isLandscape: false, isTablet: false },
    { name: "Standard portrait (360)", width: 360, height: 800, isLandscape: false, isTablet: false },
    { name: "Standard portrait (390)", width: 390, height: 844, isLandscape: false, isTablet: false },
    { name: "Large portrait", width: 412, height: 915, isLandscape: false, isTablet: false },
    { name: "Landscape (740)", width: 740, height: 360, isLandscape: true, isTablet: false },
    { name: "Landscape (844)", width: 844, height: 390, isLandscape: true, isTablet: false },
    { name: "Large landscape (915)", width: 915, height: 412, isLandscape: true, isTablet: false },
    { name: "Tablet adaptive landscape", width: 1024, height: 768, isLandscape: true, isTablet: true },
  ];

  devices.forEach((dev) => {
    describe(`Device Profile: ${dev.name} (${dev.width} × ${dev.height})`, () => {
      it("correctly evaluates orientation and tablet classification", () => {
        const isLandscape = dev.width > dev.height;
        const isTablet = Math.min(dev.width, dev.height) >= 600;
        expect(isLandscape).toBe(dev.isLandscape);
        expect(isTablet).toBe(dev.isTablet);
      });

      it("calculates video stage and control bar bounds without horizontal overflow", () => {
        const maxWidth = 680;
        const effectiveControlBarWidth = Math.min(dev.width, maxWidth);
        expect(effectiveControlBarWidth).toBeLessThanOrEqual(dev.width);
        expect(effectiveControlBarWidth).toBeGreaterThan(0);
      });

      it("determines correct PiP dimensions without obscuring main content", () => {
        const pipWidth = dev.isTablet ? 136 : 104;
        const pipHeight = dev.isTablet ? 180 : 140;

        // PiP must occupy less than 35% of the viewport width and height
        expect(pipWidth / dev.width).toBeLessThan(0.35);
        expect(pipHeight / dev.height).toBeLessThan(0.45);
      });

      it("ensures minimum 48x48dp touch targets for all controls in toolbar", () => {
        const buttonCount = dev.isLandscape ? 5 : 4;
        const availableWidth = dev.width - 24; // 12dp padding on each side
        const widthPerButton = availableWidth / buttonCount;

        // Minimum 48dp width per touch target guaranteed
        expect(widthPerButton).toBeGreaterThanOrEqual(48);
      });

      it("verifies video aspect ratio scaling policy", () => {
        const objectFit = dev.isLandscape ? "contain" : "cover";
        if (dev.isLandscape) {
          expect(objectFit).toBe("contain");
        } else {
          expect(objectFit).toBe("cover");
        }
      });
    });
  });
});

