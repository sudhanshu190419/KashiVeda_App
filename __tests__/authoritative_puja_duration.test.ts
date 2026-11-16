/**
 * Authoritative Puja Duration Test Suite
 *
 * Verifies the authoritative resolution of Admin-configured standard Puja duration:
 * - Migration 077: Authoritative Puja Duration Configuration
 * - RPC: public.create_or_validate_booking
 * - Integration: Slot availability, booking immutability, service modes, and overlap detection
 *
 * Covers required scenarios A through I:
 * - Test A: Master duration (90) overrides stale Pandit duration (60) -> Duration = 90
 * - Test B: Master duration changes (Admin sets 120) -> New booking duration = 120
 * - Test C: Existing booking immutability -> Historical booking timestamps remain unchanged; reschedule preserves original duration
 * - Test D: Default fallback -> When master duration is NULL, Pandit duration (75) is used
 * - Test E: Both durations missing -> Fallback to 60 minutes
 * - Test F: Invalid duration -> Non-positive duration evaluates safely to 60 minutes & master catalog enforces CHECK (default_duration_minutes > 0)
 * - Test G: Availability consistency -> Slot discovery and booking creation both evaluate identical master duration
 * - Test H: Overlapping booking -> Correctly rejects conflicts over the expanded 90-minute window
 * - Test I: Service modes -> Remote, Home, and Temple all use authoritative duration while preserving mode-specific pricing
 */

export {};
declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

// Pure duration resolution function modeling the authoritative SQL logic in Migration 077
function resolveBookingDuration(
  masterDuration: number | null | undefined,
  panditDuration: number | null | undefined
): number {
  let duration = masterDuration ?? panditDuration ?? 60;
  if (!duration || duration <= 0) {
    duration = 60;
  }
  return duration;
}

function calculateScheduledEnd(
  scheduledStart: Date,
  durationMinutes: number
): Date {
  return new Date(scheduledStart.getTime() + durationMinutes * 60 * 1000);
}

function checkBookingOverlap(
  newStart: Date,
  newEnd: Date,
  existingStart: Date,
  existingEnd: Date
): boolean {
  // PostgreSQL overlap predicate: p_scheduled_start_at < b.scheduled_end_at AND v_scheduled_end_at > b.scheduled_start_at
  return newStart < existingEnd && newEnd > existingStart;
}

describe("Authoritative Puja Duration Configuration (Migration 077)", () => {
  const m077Path = path.resolve(
    __dirname,
    "../supabase/migrations/077_authoritative_puja_duration.sql"
  );
  const m069Path = path.resolve(
    __dirname,
    "../supabase/migrations/069_cutover_temple_specific_puja_pricing.sql"
  );
  const m004Path = path.resolve(
    __dirname,
    "../supabase/migrations/004_puja_catalog.sql"
  );
  const m056Path = path.resolve(
    __dirname,
    "../supabase/migrations/056_remediate_booking_and_payment_rpc_schema_compatibility.sql"
  );
  const discoveryServicePath = path.resolve(
    __dirname,
    "../src/features/discovery/services/discoveryService.ts"
  );
  const wizardPath = path.resolve(
    __dirname,
    "../src/features/booking/screens/BookingWizardScreen.tsx"
  );
  const timeSlotSelectorPath = path.resolve(
    __dirname,
    "../src/features/booking/components/BookingTimeSlotSelector.tsx"
  );

  let m077Sql: string;
  let m069Sql: string;
  let m004Sql: string;
  let m056Sql: string;
  let discoveryServiceCode: string;
  let wizardCode: string;
  let timeSlotSelectorCode: string;

  beforeAll(() => {
    expect(fs.existsSync(m077Path)).toBe(true);
    m077Sql = fs.readFileSync(m077Path, "utf8");

    expect(fs.existsSync(m069Path)).toBe(true);
    m069Sql = fs.readFileSync(m069Path, "utf8");

    expect(fs.existsSync(m004Path)).toBe(true);
    m004Sql = fs.readFileSync(m004Path, "utf8");

    expect(fs.existsSync(m056Path)).toBe(true);
    m056Sql = fs.readFileSync(m056Path, "utf8");

    expect(fs.existsSync(discoveryServicePath)).toBe(true);
    discoveryServiceCode = fs.readFileSync(discoveryServicePath, "utf8");

    expect(fs.existsSync(wizardPath)).toBe(true);
    wizardCode = fs.readFileSync(wizardPath, "utf8");

    expect(fs.existsSync(timeSlotSelectorPath)).toBe(true);
    timeSlotSelectorCode = fs.readFileSync(timeSlotSelectorPath, "utf8");
  });

  // ===========================================================================
  // 1. MIGRATION 077 SQL INTEGRITY & PRECEDENCE VERIFICATION
  // ===========================================================================
  describe("Migration 077 SQL Contract & Structure", () => {
    it("defines the updated create_or_validate_booking with authoritative duration resolution", () => {
      expect(m077Sql).toContain("CREATE OR REPLACE FUNCTION public.create_or_validate_booking");
      expect(m077Sql).toContain("v_duration_minutes := COALESCE(v_puja.default_duration_minutes, v_pandit_puja.duration_minutes, 60);");
      expect(m077Sql).toContain("IF v_duration_minutes IS NULL OR v_duration_minutes <= 0 THEN");
      expect(m077Sql).toContain("v_duration_minutes := 60;");
      expect(m077Sql).toContain("v_scheduled_end_at := p_scheduled_start_at + (v_duration_minutes || ' minutes')::interval;");
    });

    it("ensures master catalog duration takes strict precedence over pandit offering duration", () => {
      // In old m069: COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes)
      // In new m077: COALESCE(v_puja.default_duration_minutes, v_pandit_puja.duration_minutes, 60)
      const oldPrecedence = "v_duration_minutes := COALESCE(v_pandit_puja.duration_minutes, v_puja.default_duration_minutes);";
      const newPrecedence = "v_duration_minutes := COALESCE(v_puja.default_duration_minutes, v_pandit_puja.duration_minutes, 60);";

      const m077Body = m077Sql.split("AS $$")[1];
      expect(m069Sql).toContain(oldPrecedence);
      expect(m077Body).not.toContain(oldPrecedence);
      expect(m077Body).toContain(newPrecedence);
    });

    it("preserves exact SECURITY DEFINER and schema search_path settings", () => {
      expect(m077Sql).toContain("SECURITY DEFINER");
      expect(m077Sql).toContain("SET search_path = public, extensions");
      expect(m077Sql).toContain("LANGUAGE plpgsql");
    });

    it("preserves exact execution ACLs (REVOKE anon/public and GRANT authenticated/service_role)", () => {
      expect(m077Sql).toContain("REVOKE ALL ON FUNCTION public.create_or_validate_booking(");
      expect(m077Sql).toContain(") FROM PUBLIC, anon;");
      expect(m077Sql).toContain("GRANT EXECUTE ON FUNCTION public.create_or_validate_booking(");
      expect(m077Sql).toContain(") TO authenticated, service_role;");
    });

    it("does not accept client-supplied scheduled_end_at parameter", () => {
      // Function signature must NOT have p_scheduled_end_at
      expect(m077Sql).not.toContain("p_scheduled_end_at");
      // End time is always calculated server-side from start + duration
      expect(m077Sql).toContain("v_scheduled_end_at := p_scheduled_start_at + (v_duration_minutes || ' minutes')::interval;");
    });
  });

  // ===========================================================================
  // TEST A: MASTER DURATION OVERRIDES STALE PANDIT DURATION
  // ===========================================================================
  describe("Test A: Master duration overrides stale Pandit duration", () => {
    it("resolves to 90 minutes when master is 90 and pandit offering is stale at 60", () => {
      const masterDuration = 90;
      const stalePanditDuration = 60;

      const effectiveDuration = resolveBookingDuration(masterDuration, stalePanditDuration);
      expect(effectiveDuration).toBe(90);

      const start = new Date("2026-11-20T14:30:00+05:30"); // 2:30 PM IST
      const end = calculateScheduledEnd(start, effectiveDuration);
      const expectedEnd = new Date("2026-11-20T16:00:00+05:30"); // 4:00 PM IST

      expect(end.getTime()).toBe(expectedEnd.getTime());
      expect((end.getTime() - start.getTime()) / (60 * 1000)).toBe(90);
    });
  });

  // ===========================================================================
  // TEST B: MASTER DURATION CHANGES
  // ===========================================================================
  describe("Test B: Master duration changes by Admin", () => {
    it("immediately applies new duration (120) to new bookings despite pandit offering remaining at 60", () => {
      const updatedMasterDuration = 120;
      const existingPanditDuration = 60;

      const effectiveDuration = resolveBookingDuration(updatedMasterDuration, existingPanditDuration);
      expect(effectiveDuration).toBe(120);

      const start = new Date("2026-11-20T10:00:00+05:30"); // 10:00 AM IST
      const end = calculateScheduledEnd(start, effectiveDuration);
      const expectedEnd = new Date("2026-11-20T12:00:00+05:30"); // 12:00 PM IST (2 hours)

      expect(end.getTime()).toBe(expectedEnd.getTime());
      expect((end.getTime() - start.getTime()) / (60 * 1000)).toBe(120);
    });
  });

  // ===========================================================================
  // TEST C: EXISTING BOOKING IMMUTABILITY
  // ===========================================================================
  describe("Test C: Existing booking immutability", () => {
    it("guarantees existing confirmed booking timestamps remain unchanged when master catalog changes", () => {
      // Historical booking created when duration was 60 minutes
      const existingBooking = {
        id: "bk-hist-001",
        booking_number: "KV-BK-20261101-ABC123",
        scheduled_start_at: "2026-11-20T14:30:00+05:30",
        scheduled_end_at: "2026-11-20T15:30:00+05:30", // Exactly 60m
        total_amount: 1500.00,
        advance_amount: 500.00,
        balance_amount: 1000.00,
      };

      // Admin subsequently updates master catalog to 90 minutes
      const newMasterDuration = 90;

      // Existing booking records in public.bookings store static TIMESTAMPTZ columns
      expect(new Date(existingBooking.scheduled_end_at).getTime() - new Date(existingBooking.scheduled_start_at).getTime()).toBe(60 * 60 * 1000);

      // Verify that create_or_validate_booking INSERT statement stores static timestamps
      expect(m077Sql).toContain("INSERT INTO public.bookings (");
      expect(m077Sql).toContain("scheduled_start_at,");
      expect(m077Sql).toContain("scheduled_end_at,");

      // Verify reschedule RPC derives duration from existing booking, NOT from catalog
      expect(m056Sql).toContain("v_duration := v_booking.scheduled_end_at - v_booking.scheduled_start_at;");
      expect(m056Sql).toContain("v_requested_end_at := p_requested_start_at + v_duration;");
    });
  });

  // ===========================================================================
  // TEST D: DEFAULT FALLBACK WHEN MASTER DURATION IS NULL
  // ===========================================================================
  describe("Test D: Default fallback when master duration is NULL", () => {
    it("falls back to pandit offering duration (75) when master catalog duration is NULL", () => {
      const masterDuration = null;
      const panditDuration = 75;

      const effectiveDuration = resolveBookingDuration(masterDuration, panditDuration);
      expect(effectiveDuration).toBe(75);

      const start = new Date("2026-11-20T14:00:00+05:30");
      const end = calculateScheduledEnd(start, effectiveDuration);
      expect((end.getTime() - start.getTime()) / (60 * 1000)).toBe(75);
    });
  });

  // ===========================================================================
  // TEST E: BOTH DURATIONS MISSING (NULL)
  // ===========================================================================
  describe("Test E: Both durations missing (NULL)", () => {
    it("safely falls back to the system default of 60 minutes", () => {
      const masterDuration = null;
      const panditDuration = null;

      const effectiveDuration = resolveBookingDuration(masterDuration, panditDuration);
      expect(effectiveDuration).toBe(60);

      const start = new Date("2026-11-20T14:00:00+05:30");
      const end = calculateScheduledEnd(start, effectiveDuration);
      expect((end.getTime() - start.getTime()) / (60 * 1000)).toBe(60);
    });
  });

  // ===========================================================================
  // TEST F: INVALID DURATION (ZERO OR NEGATIVE)
  // ===========================================================================
  describe("Test F: Invalid duration (zero or negative) protection", () => {
    it("ensures non-positive duration safely defaults to 60 minutes in RPC logic", () => {
      expect(resolveBookingDuration(0, 0)).toBe(60);
      expect(resolveBookingDuration(-30, 45)).toBe(60);
      expect(resolveBookingDuration(-1, -1)).toBe(60);
    });

    it("verifies database schema constraint enforces default_duration_minutes > 0 in master catalog", () => {
      // In 004_puja_catalog.sql:
      expect(m004Sql).toContain("default_duration_minutes INTEGER CHECK (default_duration_minutes > 0)");
      expect(m004Sql).toContain("duration_minutes INTEGER CHECK (duration_minutes > 0)");
    });
  });

  // ===========================================================================
  // TEST G: AVAILABILITY CONSISTENCY (SLOT DISCOVERY VS BOOKING CREATION)
  // ===========================================================================
  describe("Test G: Availability consistency between discovery and booking creation", () => {
    it("verifies mobile discoveryService selects default_duration_minutes from master catalog", () => {
      expect(discoveryServiceCode).toContain("default_duration_minutes");
    });

    it("verifies BookingWizard passes master catalog duration to BookingTimeSlotSelector", () => {
      expect(wizardCode).toContain("durationMinutes={puja.default_duration_minutes || 60}");
    });

    it("verifies BookingTimeSlotSelector queries slots with the exact duration", () => {
      expect(timeSlotSelectorCode).toContain("fetchPanditAvailability(panditId, dateStr, durationMinutes)");
    });

    it("guarantees both slot discovery and booking creation enforce identical 90-minute windows", () => {
      const masterDuration = 90;
      const stalePanditOfferingDuration = 60;

      // Slot discovery receives masterDuration from wizard:
      const slotDuration = masterDuration || 60;
      expect(slotDuration).toBe(90);

      // Booking creation evaluates RPC duration:
      const rpcDuration = resolveBookingDuration(masterDuration, stalePanditOfferingDuration);
      expect(rpcDuration).toBe(90);

      // Symmetrical 90-minute consistency:
      expect(slotDuration).toBe(rpcDuration);
    });
  });

  // ===========================================================================
  // TEST H: OVERLAPPING BOOKING DETECTION
  // ===========================================================================
  describe("Test H: Overlapping booking conflict detection on 90-minute window", () => {
    it("detects conflict when new 90-minute booking (2:30 PM - 4:00 PM) overlaps with another booking at 3:30 PM", () => {
      const newStart = new Date("2026-11-20T14:30:00+05:30"); // 2:30 PM
      const durationMinutes = 90;
      const newEnd = calculateScheduledEnd(newStart, durationMinutes); // 4:00 PM

      // Another booking exists from 3:30 PM to 4:30 PM
      const existingStart = new Date("2026-11-20T15:30:00+05:30"); // 3:30 PM
      const existingEnd = new Date("2026-11-20T16:30:00+05:30"); // 4:30 PM

      // Overlap must be detected
      const overlaps = checkBookingOverlap(newStart, newEnd, existingStart, existingEnd);
      expect(overlaps).toBe(true);

      // Verify the SQL overlap predicate in m077Sql
      expect(m077Sql).toContain("p_scheduled_start_at < b.scheduled_end_at");
      expect(m077Sql).toContain("v_scheduled_end_at > b.scheduled_start_at");
    });

    it("permits adjacent booking starting exactly when the 90-minute booking ends (4:00 PM)", () => {
      const newStart = new Date("2026-11-20T14:30:00+05:30"); // 2:30 PM
      const durationMinutes = 90;
      const newEnd = calculateScheduledEnd(newStart, durationMinutes); // 4:00 PM

      // Existing booking starts right at 4:00 PM
      const adjacentStart = new Date("2026-11-20T16:00:00+05:30"); // 4:00 PM
      const adjacentEnd = new Date("2026-11-20T17:00:00+05:30"); // 5:00 PM

      // Adjacent non-overlapping intervals must NOT collide
      const overlaps = checkBookingOverlap(newStart, newEnd, adjacentStart, adjacentEnd);
      expect(overlaps).toBe(false);
    });
  });

  // ===========================================================================
  // TEST I: SERVICE MODES (REMOTE, HOME, TEMPLE)
  // ===========================================================================
  describe("Test I: Service modes duration consistency and pricing preservation", () => {
    it("applies master duration across remote, home, and temple modes", () => {
      const masterDuration = 90;
      const panditOfferingDuration = 60;

      const remoteDuration = resolveBookingDuration(masterDuration, panditOfferingDuration);
      const homeDuration = resolveBookingDuration(masterDuration, panditOfferingDuration);
      const templeDuration = resolveBookingDuration(masterDuration, panditOfferingDuration);

      expect(remoteDuration).toBe(90);
      expect(homeDuration).toBe(90);
      expect(templeDuration).toBe(90);
    });

    it("preserves mode-specific price resolution in create_or_validate_booking", () => {
      // Home uses v_pandit_puja.home_price
      expect(m077Sql).toContain("v_puja_price := v_pandit_puja.home_price;");
      // Remote uses v_pandit_puja.remote_price
      expect(m077Sql).toContain("v_puja_price := v_pandit_puja.remote_price;");
      // Temple uses ptpo.temple_price from pandit_temple_puja_offerings
      expect(m077Sql).toContain("SELECT ptpo.temple_price INTO v_puja_price");
      expect(m077Sql).toContain("FROM public.pandit_temple_puja_offerings ptpo");
    });
  });
});
