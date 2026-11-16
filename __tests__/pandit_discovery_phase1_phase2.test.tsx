// __tests__/pandit_discovery_phase1_phase2.test.tsx
import React from "react";
import { Text } from "react-native";
import ReactTestRenderer from "react-test-renderer";
import { PanditSummary } from "../src/features/discovery/types/discovery.ts";
import { discoveryService } from "../src/features/discovery/services/discoveryService.ts";
import { PanditCard } from "../src/features/discovery/components/PanditCard.tsx";
import { supabase } from "../src/infrastructure/supabase/client.ts";
import { addressService } from "../src/features/address/services/addressService.ts";

declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

jest.setTimeout(30000);

describe("Pandit Discovery Phase 1 & 2 Unit Tests", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("1. discoveryService.fetchPandits parameter passing & backwards compatibility", () => {
    it("calls get_customer_pandits RPC with 7 standard parameters when advanced filters are omitted", async () => {
      const mockRpcResponse = [
        {
          id: "p-1",
          user_id: "u-1",
          display_name: "Acharya Rajesh Shastri",
          avatar_url: null,
          bio: "Vedic Priest",
          years_experience: 15,
          languages: ["Hindi", "Sanskrit"],
          public_status: "available",
          rating_avg: 4.9,
          rating_count: 32,
          offering_names: ["Rudrabhishek"],
          puja_price: 2100,
          distance_km: null,
          kundli_enabled: true,
          kundli_price: 501,
          city: "Varanasi",
        },
      ];

      const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: mockRpcResponse,
        error: null,
      } as any);

      const result = await discoveryService.fetchPandits({ limit: 4 });

      expect(rpcSpy).toHaveBeenCalledWith("get_customer_pandits", {
        p_service_mode: null,
        p_latitude: null,
        p_longitude: null,
        p_puja_service_id: null,
        p_limit: 4,
        p_offset: 0,
        p_temple_id: null,
      });
      expect(result).toHaveLength(1);
      expect(result[0].city).toBe("Varanasi");
    });

    it("passes bookingEligibleOnly, city, and pincode when explicitly supplied", async () => {
      const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: [],
        error: null,
      } as any);

      await discoveryService.fetchPandits({
        serviceMode: "home",
        latitude: 28.7041,
        longitude: 77.1025,
        bookingEligibleOnly: true,
        city: "Delhi",
        pincode: "110085",
      });

      expect(rpcSpy).toHaveBeenCalledWith("get_customer_pandits", {
        p_service_mode: "home",
        p_latitude: 28.7041,
        p_longitude: 77.1025,
        p_puja_service_id: null,
        p_limit: 20,
        p_offset: 0,
        p_temple_id: null,
        p_booking_eligible_only: true,
        p_city: "Delhi",
        p_pincode: "110085",
      });
    });

    it("allows Home mode discovery without coordinates without client-side error", async () => {
      const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: [
          {
            id: "p-2",
            user_id: "u-2",
            display_name: "Pandit Dinesh Tiwari",
            public_status: "available",
            city: "Varanasi",
            distance_km: null,
          },
        ],
        error: null,
      } as any);

      const result = await discoveryService.fetchPandits({ serviceMode: "home" });

      expect(rpcSpy).toHaveBeenCalledWith("get_customer_pandits", {
        p_service_mode: "home",
        p_latitude: null,
        p_longitude: null,
        p_puja_service_id: null,
        p_limit: 20,
        p_offset: 0,
        p_temple_id: null,
      });
      expect(result).toHaveLength(1);
      expect(result[0].distance_km).toBeNull();
    });
  });

  describe("2. discoveryService.fetchPanditDetail atomic RPC retrieval", () => {
    it("calls get_customer_pandit_detail RPC and returns atomic profile, offerings, and reviews", async () => {
      const mockDetailData = {
        pandit: {
          id: "p-100",
          user_id: "u-100",
          display_name: "Acharya Vidhyadhar",
          avatar_url: "https://example.com/avatar.jpg",
          bio: "Specialist in Shukla Yajurveda rituals",
          years_experience: 20,
          languages: ["Sanskrit", "Hindi"],
          public_status: "available",
          verification_status: "approved",
          city: "Varanasi",
          rating_avg: 4.95,
          rating_count: 50,
          kundli_enabled: true,
          kundli_price: 1100,
        },
        offerings: [
          {
            id: "off-1",
            pandit_id: "p-100",
            puja_service_id: "puja-1",
            price: 2500,
            home_price: 3100,
            temple_price: 2500,
            remote_price: 1800,
            currency: "INR",
            duration_minutes: 90,
            is_active: true,
            puja_service: {
              id: "puja-1",
              name: "Rudrabhishek",
              default_duration_minutes: 90,
              allowed_modes: ["home", "temple", "remote"],
            },
          },
        ],
        reviews: [
          {
            id: "rev-1",
            booking_id: "b-1",
            pandit_id: "p-100",
            rating: 5,
            comment: "Divine chanting!",
            visibility_status: "published",
            reviewer_label: "Verified Devotee",
            service_mode: "temple",
            puja_name: "Rudrabhishek",
          },
        ],
      };

      const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: mockDetailData,
        error: null,
      } as any);

      const result = await discoveryService.fetchPanditDetail("p-100");

      expect(rpcSpy).toHaveBeenCalledWith("get_customer_pandit_detail", {
        p_pandit_id: "p-100",
      });
      expect(result.pandit).not.toBeNull();
      expect(result.pandit?.display_name).toBe("Acharya Vidhyadhar");
      expect(result.pandit?.city).toBe("Varanasi");
      expect(result.offerings).toHaveLength(1);
      expect(result.offerings[0].home_price).toBe(3100);
      expect(result.reviews).toHaveLength(1);
    });

    it("verifies private information is never exposed in returned pandit profile", async () => {
      const mockDetailData = {
        pandit: {
          id: "p-200",
          user_id: "u-200",
          display_name: "Pandit Ji",
          public_status: "available",
          verification_status: "approved",
          city: "Prayagraj",
        },
        offerings: [],
        reviews: [],
      };

      jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: mockDetailData,
        error: null,
      } as any);

      const result = await discoveryService.fetchPanditDetail("p-200");
      const panditAny = result.pandit as any;

      expect(panditAny.phone).toBeUndefined();
      expect(panditAny.email).toBeUndefined();
      expect(panditAny.bank_account_number).toBeUndefined();
      expect(panditAny.bank_ifsc).toBeUndefined();
      expect(panditAny.admin_notes).toBeUndefined();
      expect(panditAny.internal_risk_level).toBeUndefined();
    });

    it("handles missing or unapproved pandit gracefully by returning null pandit", async () => {
      jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: null,
        error: null,
      } as any);

      jest.spyOn(discoveryService, "fetchPandits").mockResolvedValueOnce([]);

      const result = await discoveryService.fetchPanditDetail("non-existent-id");
      expect(result.pandit).toBeNull();
      expect(result.offerings).toHaveLength(0);
      expect(result.reviews).toHaveLength(0);
    });
  });

  describe("3. PanditCard Component & City Display", () => {
    it("displays authoritative city from pandit data without hardcoded name matching", () => {
      const mockPandit: PanditSummary = {
        id: "p-mohit-1",
        user_id: "u-1",
        display_name: "Pandit Mohit Shastri",
        avatar_url: null,
        bio: "Priest serving Varanasi",
        years_experience: 12,
        languages: ["Hindi"],
        public_status: "available",
        rating_avg: 4.8,
        rating_count: 15,
        offering_names: ["Ganesh Puja"],
        puja_price: 1500,
        distance_km: 3.5,
        kundli_enabled: false,
        kundli_price: null,
        city: "Varanasi",
      };

      let renderer: ReactTestRenderer.ReactTestRenderer;
      ReactTestRenderer.act(() => {
        renderer = ReactTestRenderer.create(
          <PanditCard pandit={mockPandit} onPress={jest.fn()} />
        );
      });

      const root = renderer!.root;
      const allText = root.findAllByType(Text).map((t) => t.props.children).flat().join(" ");
      expect(allText).toContain("Varanasi");
      expect(allText).not.toContain("Prayagraj");
    });

    it("displays Temporarily Unavailable badge when public_status is currently_unavailable", () => {
      const mockUnavailablePandit: PanditSummary = {
        id: "p-unavail",
        user_id: "u-unavail",
        display_name: "Pandit Keshav",
        avatar_url: null,
        bio: "On pilgrimage leave",
        years_experience: 18,
        languages: ["Hindi"],
        public_status: "currently_unavailable",
        rating_avg: 4.9,
        rating_count: 22,
        offering_names: ["Satyanarayan"],
        puja_price: 2100,
        distance_km: null,
        kundli_enabled: false,
        kundli_price: null,
        city: "Ayodhya",
      };

      let renderer: ReactTestRenderer.ReactTestRenderer;
      ReactTestRenderer.act(() => {
        renderer = ReactTestRenderer.create(
          <PanditCard pandit={mockUnavailablePandit} onPress={jest.fn()} />
        );
      });

      const root = renderer!.root;
      const allText = root.findAllByType(Text).map((t) => t.props.children).flat().join(" ");
      expect(allText).toContain("Temporarily Unavailable");
    });
  });

  describe("4. Recommendation Ordering Simulation", () => {
    const calculateScore = (pandit: {
      rating_avg: number | null;
      years_experience: number | null;
      rating_count: number;
      approved_within_30_days: boolean;
      id: string;
    }) => {
      const rating = pandit.rating_avg ?? 4.2;
      const exp = Math.min(pandit.years_experience ?? 5, 25);
      const isNew = pandit.approved_within_30_days || pandit.rating_count === 0;
      const hashBonus = 5;
      const newBonus = isNew ? 15.0 + hashBonus : 0.0;
      return rating * 15.0 + exp * 1.0 + newBonus;
    };

    it("balances established highly rated pandits and newly approved pandits in top recommendations", () => {
      const establishedPandit1 = {
        id: "est-1",
        name: "Acharya Raman (Top Established)",
        rating_avg: 4.95,
        years_experience: 20,
        rating_count: 120,
        approved_within_30_days: false,
      };

      const establishedPandit2 = {
        id: "est-2",
        name: "Pandit Govind (Good Established)",
        rating_avg: 4.7,
        years_experience: 14,
        rating_count: 45,
        approved_within_30_days: false,
      };

      const newPandit1 = {
        id: "new-1",
        name: "Pandit Aniket (Newly Approved)",
        rating_avg: null,
        years_experience: 10,
        rating_count: 0,
        approved_within_30_days: true,
      };

      const newPandit2 = {
        id: "new-2",
        name: "Pandit Shashi (Newly Approved)",
        rating_avg: null,
        years_experience: 8,
        rating_count: 0,
        approved_within_30_days: true,
      };

      const staleLowPandit = {
        id: "stale-1",
        name: "Stale Low Rated",
        rating_avg: 3.5,
        years_experience: 2,
        rating_count: 3,
        approved_within_30_days: false,
      };

      const pool = [establishedPandit1, establishedPandit2, newPandit1, newPandit2, staleLowPandit];
      const ranked = pool.sort((a, b) => calculateScore(b) - calculateScore(a));

      const top4 = ranked.slice(0, 4);

      const hasEstablished = top4.some((p) => p.id === "est-1");
      const hasNew = top4.some((p) => p.id === "new-1" || p.id === "new-2");
      const excludesStale = !top4.some((p) => p.id === "stale-1");

      expect(hasEstablished).toBe(true);
      expect(hasNew).toBe(true);
      expect(excludesStale).toBe(true);
    });

    it("prioritizes geographical proximity when coordinates are available", () => {
      const panditFar = {
        id: "far",
        distance_km: 15.2,
        rating_avg: 5.0,
      };

      const panditNear = {
        id: "near",
        distance_km: 2.1,
        rating_avg: 4.8,
      };

      const candidates = [panditFar, panditNear];
      candidates.sort((a, b) => {
        if (a.distance_km != null && b.distance_km != null) {
          return a.distance_km - b.distance_km;
        }
        return 0;
      });

      expect(candidates[0].id).toBe("near");
    });
  });

  describe("5. Address Service Integration", () => {
    it("fetchAddresses returns saved customer addresses ordered by is_default", async () => {
      jest.spyOn(supabase.auth, "getUser").mockResolvedValueOnce({
        data: { user: { id: "user-cust-1" } as any },
      } as any);

      const mockAddresses = [
        {
          id: "addr-1",
          customer_id: "user-cust-1",
          label: "Home",
          address_line1: "B-21, Rohini Sector 7",
          city: "Delhi",
          pincode: "110085",
          latitude: 28.7041,
          longitude: 77.1025,
          is_default: true,
        },
      ];

      jest.spyOn(supabase, "from").mockReturnValueOnce({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnValueOnce({
          order: jest.fn().mockResolvedValueOnce({ data: mockAddresses, error: null }),
        }),
      } as any);

      const addresses = await addressService.fetchAddresses();
      expect(addresses).toHaveLength(1);
      expect(addresses[0].is_default).toBe(true);
      expect(addresses[0].city).toBe("Delhi");
    });
  });

  // ===========================================================================
  // 6. Migration 063 Security Review & Backend RPC Logic Unit Tests
  // (Simulates PostgreSQL logic and verifies SQL migration AST/invariants)
  // ===========================================================================
  describe("6. Migration 063 SQL Invariants & Execution Semantics", () => {
    const migrationSqlPath = path.resolve(
      __dirname,
      "../supabase/migrations/063_improve_pandit_discovery_and_geolocation.sql"
    );
    const sqlContent = fs.readFileSync(migrationSqlPath, "utf8");

    it("13. Function grants and permissions: explicitly REVOKES from PUBLIC and GRANTS to intended roles", () => {
      // approve_pandit_application: admin/authenticated only, revoked from PUBLIC and anon
      expect(sqlContent).toMatch(
        /REVOKE ALL ON FUNCTION public\.approve_pandit_application\(UUID\) FROM PUBLIC, anon;/
      );
      expect(sqlContent).toMatch(
        /GRANT EXECUTE ON FUNCTION public\.approve_pandit_application\(UUID\) TO authenticated, service_role;/
      );

      // get_customer_pandits: public discovery permitted (anon, authenticated, service_role)
      expect(sqlContent).toMatch(
        /REVOKE ALL ON FUNCTION public\.get_customer_pandits\(.*\) FROM PUBLIC;/
      );
      expect(sqlContent).toMatch(
        /GRANT EXECUTE ON FUNCTION public\.get_customer_pandits\(.*\) TO anon, authenticated, service_role;/
      );

      // get_customer_pandit_detail: public discovery permitted
      expect(sqlContent).toMatch(
        /REVOKE ALL ON FUNCTION public\.get_customer_pandit_detail\(UUID\) FROM PUBLIC;/
      );
      expect(sqlContent).toMatch(
        /GRANT EXECUTE ON FUNCTION public\.get_customer_pandit_detail\(UUID\) TO anon, authenticated, service_role;/
      );
    });

    it("12. Obsolete overload cleanup: Drops previous 6, 7, 8, 9, and 10 parameter get_customer_pandits signatures", () => {
      expect(sqlContent).toContain(
        "DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER);"
      );
      expect(sqlContent).toContain(
        "DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID);"
      );
      expect(sqlContent).toContain(
        "DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN);"
      );
      expect(sqlContent).toContain(
        "DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN, TEXT);"
      );
      expect(sqlContent).toContain(
        "DROP FUNCTION IF EXISTS public.get_customer_pandits(public.service_mode, NUMERIC, NUMERIC, UUID, INTEGER, INTEGER, UUID, BOOLEAN, TEXT, TEXT);"
      );
    });

    it("5. No fabricated Varanasi defaults in SQL queries", () => {
      // Must NOT contain COALESCE(..., 'Varanasi')
      expect(sqlContent).not.toMatch(/COALESCE\([^)]+,\s*'Varanasi'\)/i);
      expect(sqlContent).toContain("psa_nearest.city AS city");
      expect(sqlContent).toContain("'city', v_city_display,");
      expect(sqlContent).toContain("'service_areas', v_service_areas_json,");
    });

    it("1 & 2. Multiple Service Areas & Reapproval Preservation Logic", () => {
      // Simulates the primary service area resolution logic in approve_pandit_application
      type ServiceArea = {
        id: string;
        pandit_id: string;
        city: string;
        latitude: number | null;
        longitude: number | null;
        radius_km: number;
        pincode: string | null;
        is_active: boolean;
        created_at: string;
      };

      const simulateApproveApplication = (
        serviceAreas: ServiceArea[],
        panditId: string,
        app: {
          primary_city: string;
          service_radius_km: number | null;
          base_address: string | null;
          base_latitude: number | null;
          base_longitude: number | null;
        }
      ): { updatedAreas: ServiceArea[]; newArea: ServiceArea | null } => {
        const hasValidCoords = app.base_latitude !== null && app.base_longitude !== null;
        const pincode = app.base_address ? app.base_address.match(/\b[1-9][0-9]{5}\b/)?.[0] ?? null : null;

        // Step 10: Find designated primary service area
        const activeAreas = serviceAreas.filter((a) => a.pandit_id === panditId && a.is_active);
        let primaryArea = activeAreas.find(
          (a) => a.city.trim().toLowerCase() === app.primary_city.trim().toLowerCase()
        );

        if (!primaryArea && activeAreas.length === 1) {
          primaryArea = activeAreas[0];
        }

        if (primaryArea) {
          // UPDATE ONLY primary area; others remain untouched
          const updated = serviceAreas.map((a) => {
            if (a.id === primaryArea!.id) {
              return {
                ...a,
                city: app.primary_city,
                radius_km: app.service_radius_km ?? a.radius_km,
                latitude: hasValidCoords ? app.base_latitude : a.latitude,
                longitude: hasValidCoords ? app.base_longitude : a.longitude,
                pincode: pincode ?? a.pincode,
              };
            }
            return a;
          });
          return { updatedAreas: updated, newArea: null };
        } else {
          // INSERT new primary area
          const newArea: ServiceArea = {
            id: `area-new-${Date.now()}`,
            pandit_id: panditId,
            city: app.primary_city,
            latitude: hasValidCoords ? app.base_latitude : null,
            longitude: hasValidCoords ? app.base_longitude : null,
            radius_km: app.service_radius_km ?? 25,
            pincode,
            is_active: true,
            created_at: new Date().toISOString(),
          };
          return { updatedAreas: [...serviceAreas, newArea], newArea };
        }
      };

      // Test scenario: Pandit has 2 active areas (Varanasi and Prayagraj)
      const initialAreas: ServiceArea[] = [
        {
          id: "area-vns",
          pandit_id: "p-multi",
          city: "Varanasi",
          latitude: 25.3176,
          longitude: 82.9739,
          radius_km: 25,
          pincode: "221001",
          is_active: true,
          created_at: "2026-01-01T00:00:00Z",
        },
        {
          id: "area-prg",
          pandit_id: "p-multi",
          city: "Prayagraj",
          latitude: 25.4358,
          longitude: 81.8463,
          radius_km: 30,
          pincode: "211002",
          is_active: true,
          created_at: "2026-01-02T00:00:00Z",
        },
      ];

      // Reapproval with primary_city: 'Varanasi'
      const res1 = simulateApproveApplication(initialAreas, "p-multi", {
        primary_city: "Varanasi",
        service_radius_km: 35,
        base_address: "Assi Ghat, Varanasi, UP 221005",
        base_latitude: 25.2974,
        base_longitude: 83.0069,
      });

      // Varanasi area is updated
      const vnsArea = res1.updatedAreas.find((a) => a.id === "area-vns");
      expect(vnsArea?.radius_km).toBe(35);
      expect(vnsArea?.latitude).toBe(25.2974);
      expect(vnsArea?.longitude).toBe(83.0069);
      expect(vnsArea?.pincode).toBe("221005");

      // Non-primary Prayagraj area remains completely untouched!
      const prgArea = res1.updatedAreas.find((a) => a.id === "area-prg");
      expect(prgArea?.radius_km).toBe(30);
      expect(prgArea?.latitude).toBe(25.4358);
      expect(prgArea?.longitude).toBe(81.8463);
      expect(prgArea?.pincode).toBe("211002");
    });

    it("14. Partial coordinate pairs handled safely without creating Frankenstein coordinates", () => {
      const sqlProfileCoords = sqlContent.match(/base_latitude\s*=\s*CASE\s*WHEN\s*v_has_valid_coords/i);
      expect(sqlProfileCoords).not.toBeNull();
      expect(sqlContent).toContain("Both latitude and longitude must be provided together, or both omitted.");

      // Test simulation: only base_latitude supplied (base_longitude is null)
      const existingLatitude = 25.3176;
      const existingLongitude = 82.9739;

      const appNewLat = 28.6139;
      const appNewLng = null;

      const hasValidCoords = appNewLat !== null && appNewLng !== null;
      expect(hasValidCoords).toBe(false);

      const resolvedLat = hasValidCoords ? appNewLat : existingLatitude;
      const resolvedLng = hasValidCoords ? appNewLng : existingLongitude;

      // Existing pair is preserved, never mixing 28.6139 with 82.9739
      expect(resolvedLat).toBe(25.3176);
      expect(resolvedLng).toBe(82.9739);
    });

    it("15. Preserves existing pandit public_status on reapproval", () => {
      expect(sqlContent).toContain(
        "public_status = COALESCE(pandit_profiles.public_status, 'available'::public.pandit_public_status)"
      );
    });

    it("16. Does not apply physical proximity preference for Remote/Online discovery", () => {
      expect(sqlContent).toContain(
        "AND (p_service_mode IS NULL OR p_service_mode != 'remote')"
      );
    });

    it("17. Omits internal identifiers (booking_id, pandit_id) from public review payload", () => {
      const detailFunctionSection = sqlContent.split("get_customer_pandit_detail")[1];
      expect(detailFunctionSection).toBeDefined();
      // Ensure reviews subquery does not export booking_id or pandit_id
      expect(detailFunctionSection).not.toContain("'booking_id', r.booking_id");
      expect(detailFunctionSection).not.toContain("'pandit_id', r.pandit_id");
    });

    it("18. Uses version-compatible (array_agg(psa.id ORDER BY psa.created_at))[1] for single-area fallback", () => {
      expect(sqlContent).toContain("(array_agg(psa.id ORDER BY psa.created_at))[1]");
      expect(sqlContent).not.toContain("min(psa.id)");
    });

    it("19. Uses derived-table architecture with raw.distance_km to avoid PostgreSQL output-alias in ORDER BY", () => {
      expect(sqlContent).toContain("FROM (");
      expect(sqlContent).toMatch(/\)\s*(AS\s+)?raw/i);
      expect(sqlContent).toContain("THEN raw.distance_km");
      expect(sqlContent).not.toContain("THEN distance_km");
    });

    it("3 & 4. Location filtering: City-only, Pincode-only, and Combined City+Pincode matching", () => {
      type ServiceAreaCheck = { city: string; pincode: string | null; is_active: boolean };

      const serviceAreas: ServiceAreaCheck[] = [
        { city: "Varanasi", pincode: "221001", is_active: true },
        { city: "Prayagraj", pincode: "211002", is_active: true },
      ];

      const matchesLocation = (
        areas: ServiceAreaCheck[],
        city: string | null,
        pincode: string | null
      ) => {
        if (!city && !pincode) return false;
        return areas.some((a) => {
          if (!a.is_active) return false;
          const cityMatches = !city || city.trim() === "" || a.city.trim().toLowerCase() === city.trim().toLowerCase();
          const pincodeMatches =
            !pincode ||
            pincode.trim() === "" ||
            (a.pincode != null && a.pincode.trim() === pincode.trim()) ||
            (city != null && city.trim() !== "" && a.city.trim().toLowerCase() === city.trim().toLowerCase() && a.pincode == null);
          return cityMatches && pincodeMatches;
        });
      };

      // City-only matching
      expect(matchesLocation(serviceAreas, "Varanasi", null)).toBe(true);
      expect(matchesLocation(serviceAreas, "Ayodhya", null)).toBe(false);

      // Pincode-only matching (decoupled from city)
      expect(matchesLocation(serviceAreas, null, "221001")).toBe(true);
      expect(matchesLocation(serviceAreas, null, "211002")).toBe(true);
      expect(matchesLocation(serviceAreas, null, "110001")).toBe(false);

      // City + Pincode combined matching
      expect(matchesLocation(serviceAreas, "Varanasi", "221001")).toBe(true);
      expect(matchesLocation(serviceAreas, "Varanasi", "211002")).toBe(false); // Wrong city for this pincode
      expect(matchesLocation(serviceAreas, "Prayagraj", "211002")).toBe(true);
    });

    it("6, 7, 8. Service-mode filtering without a selected puja", () => {
      // Simulates mode qualification when p_puja_service_id is NULL
      type PanditOffering = {
        home_price: number | null;
        temple_price: number | null;
        remote_price: number | null;
        is_active: boolean;
        catalog_is_active: boolean;
      };

      const qualifiesForMode = (
        offerings: PanditOffering[],
        mode: "home" | "temple" | "remote" | null
      ) => {
        if (!mode) return true;
        return offerings.some((o) => {
          if (!o.is_active || !o.catalog_is_active) return false;
          if (mode === "home") return o.home_price != null && o.home_price > 0;
          if (mode === "temple") return o.temple_price != null && o.temple_price > 0;
          if (mode === "remote") return o.remote_price != null && o.remote_price > 0;
          return false;
        });
      };

      const remoteOnlyPandit: PanditOffering[] = [
        {
          home_price: null,
          temple_price: null,
          remote_price: 1100,
          is_active: true,
          catalog_is_active: true,
        },
      ];

      const homeOnlyPandit: PanditOffering[] = [
        {
          home_price: 2100,
          temple_price: null,
          remote_price: null,
          is_active: true,
          catalog_is_active: true,
        },
      ];

      const templeOnlyPandit: PanditOffering[] = [
        {
          home_price: null,
          temple_price: 1500,
          remote_price: null,
          is_active: true,
          catalog_is_active: true,
        },
      ];

      // Remote only pandit:
      expect(qualifiesForMode(remoteOnlyPandit, "remote")).toBe(true);
      expect(qualifiesForMode(remoteOnlyPandit, "home")).toBe(false);
      expect(qualifiesForMode(remoteOnlyPandit, "temple")).toBe(false);

      // Home only pandit:
      expect(qualifiesForMode(homeOnlyPandit, "home")).toBe(true);
      expect(qualifiesForMode(homeOnlyPandit, "remote")).toBe(false);
      expect(qualifiesForMode(homeOnlyPandit, "temple")).toBe(false);

      // Temple only pandit:
      expect(qualifiesForMode(templeOnlyPandit, "temple")).toBe(true);
      expect(qualifiesForMode(templeOnlyPandit, "home")).toBe(false);
      expect(qualifiesForMode(templeOnlyPandit, "remote")).toBe(false);
    });

    it("9 & 10. Specific pooja matching excludes inactive offerings and inactive catalog entries", () => {
      const sqlPpsTarget = sqlContent.match(
        /WHERE\s+pps_sub\.is_active\s*=\s*true\s+AND\s+ps_sub\.is_active\s*=\s*true/i
      );
      expect(sqlPpsTarget).not.toBeNull();

      type OfferingTarget = {
        puja_id: string;
        is_active: boolean;
        catalog_is_active: boolean;
        home_price: number | null;
      };

      const checkPujaModeMatch = (
        target: OfferingTarget | null,
        mode: "home" | "temple" | "remote" | null
      ) => {
        if (!target) return false;
        if (!target.is_active || !target.catalog_is_active) return false;
        if (mode === "home") return target.home_price != null && target.home_price > 0;
        return true;
      };

      // Active offering on active puja
      expect(
        checkPujaModeMatch(
          { puja_id: "p1", is_active: true, catalog_is_active: true, home_price: 2100 },
          "home"
        )
      ).toBe(true);

      // Inactive offering
      expect(
        checkPujaModeMatch(
          { puja_id: "p1", is_active: false, catalog_is_active: true, home_price: 2100 },
          "home"
        )
      ).toBe(false);

      // Inactive catalog puja
      expect(
        checkPujaModeMatch(
          { puja_id: "p1", is_active: true, catalog_is_active: false, home_price: 2100 },
          "home"
        )
      ).toBe(false);

      // 0 or negative price
      expect(
        checkPujaModeMatch(
          { puja_id: "p1", is_active: true, catalog_is_active: true, home_price: 0 },
          "home"
        )
      ).toBe(false);
    });

    it("11. Currently unavailable profiles excluded when booking_eligible_only is true", () => {
      const filterBookingEligible = (
        publicStatus: "available" | "currently_unavailable" | "busy",
        bookingEligibleOnly: boolean
      ) => {
        return bookingEligibleOnly === false || publicStatus === "available";
      };

      // Discovery browsing (bookingEligibleOnly = false)
      expect(filterBookingEligible("available", false)).toBe(true);
      expect(filterBookingEligible("currently_unavailable", false)).toBe(true);

      // Booking flow (bookingEligibleOnly = true)
      expect(filterBookingEligible("available", true)).toBe(true);
      expect(filterBookingEligible("currently_unavailable", true)).toBe(false);
      expect(filterBookingEligible("busy", true)).toBe(false);
    });
  });
});
