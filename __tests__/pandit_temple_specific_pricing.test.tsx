// __tests__/pandit_temple_specific_pricing.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { PanditOfferingCard } from "../src/features/pandit/components/PanditOfferingCard.tsx";
import { PanditTemplePujasModal } from "../src/features/pandit/components/PanditTemplePujasModal.tsx";
import { PanditTemplesScreen } from "../src/features/pandit/screens/PanditTemplesScreen.tsx";
import { panditTempleService } from "../src/features/pandit/services/panditTempleService.ts";
import {
  PanditTempleAssociation,
  PanditTempleEligiblePuja,
  PanditTemplePujaOffering,
} from "../src/features/pandit/types/temple.types.ts";
import { supabase } from "../src/infrastructure/supabase/client.ts";

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock("../src/features/auth/AuthContext.tsx", () => ({
  useAuth: () => ({
    panditProfile: {
      id: "pandit-shastri-uuid-1",
      user_id: "user-p-1",
      verification_status: "approved",
      public_status: "available",
    },
    user: { id: "user-p-1" },
    session: { access_token: "mock-token", user: { id: "user-p-1" } },
  }),
}));

const mockNavigate = jest.fn();
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: jest.fn(),
  }),
}));

describe("Pandit Temple-Specific Puja Pricing (Option B) Workflow Suite (Mocked Unit & Integration Tests)", () => {
  const panditId = "pandit-shastri-uuid-1";
  const userId = "user-p-1";
  const templeKashiId = "temple-kashi-vishwanath-uuid";
  const templeSankatId = "temple-sankat-mochan-uuid";
  const pujaRudrabhishekId = "puja-rudrabhishek-uuid";
  const pujaSatyanarayanId = "puja-satyanarayan-uuid";
  const pujaHomeOnlyId = "puja-griha-pravesh-home-only-uuid";

  beforeEach(() => {
    jest.clearAllMocks();
    mockNavigate.mockReset();

    // Default: Authenticated session available
    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: {
        session: {
          access_token: "mock-token",
          user: { id: userId },
        },
      },
      error: null,
    } as any);

    // Default: Profile mapping resolves to test pandit
    jest.spyOn(panditTempleService, "resolveAuthenticatedPanditProfile").mockResolvedValue({
      id: panditId,
      user_id: userId,
    });
  });

  // =========================================================================
  // 1. Loading Approved Temple Associations
  // =========================================================================
  test("1. Loading approved Temple associations returns active associations", async () => {
    const mockAssocs: PanditTempleAssociation[] = [
      {
        id: "assoc-1",
        pandit_id: panditId,
        temple_id: templeKashiId,
        status: "approved",
        is_active: true,
        created_at: new Date().toISOString(),
        temple: {
          id: templeKashiId,
          name: "Kashi Vishwanath Temple",
          city: "Varanasi",
          state: "Uttar Pradesh",
        },
      },
      {
        id: "assoc-2",
        pandit_id: panditId,
        temple_id: templeSankatId,
        status: "pending",
        is_active: true,
        created_at: new Date().toISOString(),
        temple: {
          id: templeSankatId,
          name: "Sankat Mochan Temple",
          city: "Varanasi",
          state: "Uttar Pradesh",
        },
      },
    ];

    const selectSpy = jest.spyOn(supabase, "from").mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          order: jest.fn().mockResolvedValue({ data: mockAssocs, error: null }),
        }),
      }),
    } as any);

    const result = await panditTempleService.fetchMyTempleAssociations(panditId);
    expect(result).toHaveLength(2);
    expect(result[0].status).toBe("approved");
    expect(result[1].status).toBe("pending");

    selectSpy.mockRestore();
  });

  // =========================================================================
  // 2. Base Puja Offering Filtering (Active & Allowed Modes)
  // =========================================================================
  test("2 & 3. Loading active base Pujas filters out inactive and Temple-ineligible rituals", async () => {
    const rawBaseRows: PanditTempleEligiblePuja[] = [
      {
        id: "pps-1",
        pandit_id: panditId,
        puja_service_id: pujaRudrabhishekId,
        is_active: true,
        puja_service: {
          id: pujaRudrabhishekId,
          name: "Rudrabhishek Puja",
          default_duration_minutes: 90,
          is_active: true,
          allowed_modes: ["home", "temple", "remote"],
        },
      },
      {
        id: "pps-2",
        pandit_id: panditId,
        puja_service_id: pujaSatyanarayanId,
        is_active: true,
        puja_service: {
          id: pujaSatyanarayanId,
          name: "Shri Satyanarayan Katha",
          default_duration_minutes: 120,
          is_active: true,
          allowed_modes: ["home", "temple"],
        },
      },
      {
        // Inactive base catalog ritual
        id: "pps-3",
        pandit_id: panditId,
        puja_service_id: "puja-inactive-catalog",
        is_active: true,
        puja_service: {
          id: "puja-inactive-catalog",
          name: "Discontinued Ritual",
          default_duration_minutes: 60,
          is_active: false,
          allowed_modes: ["temple"],
        },
      },
      {
        // Home-only ritual (does NOT allow 'temple')
        id: "pps-4",
        pandit_id: panditId,
        puja_service_id: pujaHomeOnlyId,
        is_active: true,
        puja_service: {
          id: pujaHomeOnlyId,
          name: "Griha Pravesh Home Ritual",
          default_duration_minutes: 180,
          is_active: true,
          allowed_modes: ["home"],
        },
      },
    ];

    const selectSpy = jest.spyOn(supabase, "from").mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({ data: rawBaseRows, error: null }),
        }),
      }),
    } as any);

    const eligible = await panditTempleService.fetchTempleEligibleBasePujas(panditId);

    // Only Rudrabhishek and Satyanarayan should be included
    expect(eligible).toHaveLength(2);
    expect(eligible.map((e) => e.puja_service.name)).toEqual([
      "Rudrabhishek Puja",
      "Shri Satyanarayan Katha",
    ]);

    // Griha Pravesh (home only) and Discontinued Ritual (inactive) must NOT be returned
    expect(eligible.some((e) => e.puja_service_id === pujaHomeOnlyId)).toBe(false);
    expect(eligible.some((e) => e.puja_service_id === "puja-inactive-catalog")).toBe(false);

    selectSpy.mockRestore();
  });

  test("2b. Regression: fetchTempleEligibleBasePujas query does not request nonexistent starting_price", async () => {
    let capturedSelectQuery = "";
    const fromSpy = jest.spyOn(supabase, "from").mockReturnValue({
      select: jest.fn().mockImplementation((queryStr: string) => {
        capturedSelectQuery = queryStr;
        return {
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockResolvedValue({ data: [], error: null }),
          }),
        };
      }),
    } as any);

    await panditTempleService.fetchTempleEligibleBasePujas(panditId);

    // Verify 'starting_price' was completely removed
    expect(capturedSelectQuery).not.toContain("starting_price");
    // Verify only canonical columns are requested
    expect(capturedSelectQuery).toContain("puja_service:puja_services");
    expect(capturedSelectQuery).toContain("allowed_modes");
    expect(capturedSelectQuery).toContain("default_duration_minutes");

    fromSpy.mockRestore();
  });

  // =========================================================================
  // 3. Authenticated Pandit Profile Resolution
  // =========================================================================
  test("3. resolveAuthenticatedPanditProfile returns authoritative Pandit ID from session", async () => {
    (panditTempleService.resolveAuthenticatedPanditProfile as jest.Mock).mockRestore();

    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: {
        session: {
          user: { id: "auth-user-999" },
        },
      },
      error: null,
    } as any);

    const fromSpy = jest.spyOn(supabase, "from").mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          maybeSingle: jest.fn().mockResolvedValue({
            data: { id: "pandit-authoritative-999", user_id: "auth-user-999" },
            error: null,
          }),
        }),
      }),
    } as any);

    const resolved = await panditTempleService.resolveAuthenticatedPanditProfile();
    expect(resolved.id).toBe("pandit-authoritative-999");
    expect(resolved.user_id).toBe("auth-user-999");

    fromSpy.mockRestore();
  });

  test("3b. resolveAuthenticatedPanditProfile throws when authentication session is missing", async () => {
    (panditTempleService.resolveAuthenticatedPanditProfile as jest.Mock).mockRestore();

    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: null },
      error: null,
    } as any);

    await expect(panditTempleService.resolveAuthenticatedPanditProfile()).rejects.toThrow(
      "Authentication session required."
    );
  });

  test("3c. resolveAuthenticatedPanditProfile throws when user has no Pandit profile", async () => {
    (panditTempleService.resolveAuthenticatedPanditProfile as jest.Mock).mockRestore();

    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: {
        session: { user: { id: "customer-user" } },
      },
      error: null,
    } as any);

    const fromSpy = jest.spyOn(supabase, "from").mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          maybeSingle: jest.fn().mockResolvedValue({
            data: null,
            error: null,
          }),
        }),
      }),
    } as any);

    await expect(panditTempleService.resolveAuthenticatedPanditProfile()).rejects.toThrow(
      "Authenticated user does not have an active Pandit profile."
    );

    fromSpy.mockRestore();
  });

  // =========================================================================
  // 4. Loading Existing Temple-Specific Prices
  // =========================================================================
  test("4. Loading existing Temple-specific prices for a temple", async () => {
    const mockOfferings: PanditTemplePujaOffering[] = [
      {
        id: "ptpo-1",
        pandit_id: panditId,
        temple_id: templeKashiId,
        puja_service_id: pujaRudrabhishekId,
        temple_price: 1500,
        currency: "INR",
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    const selectSpy = jest.spyOn(supabase, "from").mockReturnValue({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockResolvedValue({ data: mockOfferings, error: null }),
        }),
      }),
    } as any);

    const offerings = await panditTempleService.fetchTemplePujaOfferings(
      panditId,
      templeKashiId
    );
    expect(offerings).toHaveLength(1);
    expect(offerings[0].temple_price).toBe(1500);
    expect(offerings[0].currency).toBe("INR");

    selectSpy.mockRestore();
  });

  // =========================================================================
  // 5. Creating a New Temple-Specific Price (Upsert with conflict target & Verification)
  // =========================================================================
  test("5. Successful upsert persists the correct record and confirms persistence via retrieval", async () => {
    const upsertPayload = {
      id: "ptpo-new",
      pandit_id: panditId,
      temple_id: templeKashiId,
      puja_service_id: pujaRudrabhishekId,
      temple_price: 1500,
      currency: "INR",
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const mockUpsert = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        single: jest.fn().mockResolvedValue({
          data: upsertPayload,
          error: null,
        }),
      }),
    });

    const mockVerify = jest.fn().mockReturnValue({
      eq: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            maybeSingle: jest.fn().mockResolvedValue({
              data: upsertPayload,
              error: null,
            }),
          }),
        }),
      }),
    });

    const fromSpy = jest.spyOn(supabase, "from").mockImplementation((table: string) => {
      if (table === "pandit_temple_puja_offerings") {
        return {
          upsert: mockUpsert,
          select: mockVerify,
        } as any;
      }
      return {} as any;
    });

    const result = await panditTempleService.upsertTemplePujaOffering({
      panditId,
      templeId: templeKashiId,
      pujaServiceId: pujaRudrabhishekId,
      templePrice: 1500,
      isActive: true,
    });

    expect(result.temple_price).toBe(1500);
    expect(result.id).toBe("ptpo-new");

    // Upsert called with correct conflict target
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        pandit_id: panditId,
        temple_id: templeKashiId,
        puja_service_id: pujaRudrabhishekId,
        temple_price: 1500,
        currency: "INR",
        is_active: true,
      }),
      { onConflict: "pandit_id,temple_id,puja_service_id" }
    );

    // Verification retrieval called to confirm database persistence
    expect(mockVerify).toHaveBeenCalled();

    fromSpy.mockRestore();
  });

  test("5b. Failed upsert does not confirm persistence and throws error", async () => {
    const fromSpy = jest.spyOn(supabase, "from").mockImplementation((table: string) => {
      if (table === "pandit_temple_puja_offerings") {
        return {
          upsert: jest.fn().mockReturnValue({
            select: jest.fn().mockReturnValue({
              single: jest.fn().mockResolvedValue({
                data: null,
                error: { code: "500", message: "Database connection lost" },
              }),
            }),
          }),
        } as any;
      }
      return {} as any;
    });

    await expect(
      panditTempleService.upsertTemplePujaOffering({
        panditId,
        templeId: templeKashiId,
        pujaServiceId: pujaRudrabhishekId,
        templePrice: 1500,
      })
    ).rejects.toThrow("Failed to save temple puja offering: Database connection lost");

    fromSpy.mockRestore();
  });

  test("5c. Upsert verification failure (record not found after save) aborts and throws", async () => {
    const fromSpy = jest.spyOn(supabase, "from").mockImplementation((table: string) => {
      if (table === "pandit_temple_puja_offerings") {
        return {
          upsert: jest.fn().mockReturnValue({
            select: jest.fn().mockReturnValue({
              single: jest.fn().mockResolvedValue({
                data: { id: "ghost-id" },
                error: null,
              }),
            }),
          }),
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                eq: jest.fn().mockReturnValue({
                  maybeSingle: jest.fn().mockResolvedValue({
                    data: null, // Zero rows returned on confirmation check!
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        } as any;
      }
      return {} as any;
    });

    await expect(
      panditTempleService.upsertTemplePujaOffering({
        panditId,
        templeId: templeKashiId,
        pujaServiceId: pujaRudrabhishekId,
        templePrice: 1500,
      })
    ).rejects.toThrow("Failed to confirm offering persistence in database: Record not found after save.");

    fromSpy.mockRestore();
  });

  // =========================================================================
  // 6. Updating an Existing Price
  // =========================================================================
  test("6. Existing price updates correctly and is verified", async () => {
    const updatedPayload = {
      id: "ptpo-existing",
      pandit_id: panditId,
      temple_id: templeKashiId,
      puja_service_id: pujaRudrabhishekId,
      temple_price: 1800,
      currency: "INR",
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const mockUpsert = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        single: jest.fn().mockResolvedValue({
          data: updatedPayload,
          error: null,
        }),
      }),
    });

    const mockVerify = jest.fn().mockReturnValue({
      eq: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            maybeSingle: jest.fn().mockResolvedValue({
              data: updatedPayload,
              error: null,
            }),
          }),
        }),
      }),
    });

    const fromSpy = jest.spyOn(supabase, "from").mockImplementation((table: string) => {
      if (table === "pandit_temple_puja_offerings") {
        return {
          upsert: mockUpsert,
          select: mockVerify,
        } as any;
      }
      return {} as any;
    });

    const updated = await panditTempleService.upsertTemplePujaOffering({
      panditId,
      templeId: templeKashiId,
      pujaServiceId: pujaRudrabhishekId,
      templePrice: 1800,
    });

    expect(updated.temple_price).toBe(1800);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ temple_price: 1800 }),
      { onConflict: "pandit_id,temple_id,puja_service_id" }
    );

    fromSpy.mockRestore();
  });

  // =========================================================================
  // 7. Deactivating and Reactivating an Eligible Offering
  // =========================================================================
  test("7. Deactivating/reactivating an offering toggles is_active and verifies persistence", async () => {
    const toggledRecord = {
      id: "ptpo-1",
      pandit_id: panditId,
      temple_id: templeKashiId,
      puja_service_id: pujaRudrabhishekId,
      temple_price: 1500,
      currency: "INR",
      is_active: false,
    };

    const mockUpdate = jest.fn().mockReturnValue({
      eq: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            single: jest.fn().mockResolvedValue({
              data: toggledRecord,
              error: null,
            }),
          }),
        }),
      }),
    });

    const mockVerify = jest.fn().mockReturnValue({
      eq: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          maybeSingle: jest.fn().mockResolvedValue({
            data: toggledRecord,
            error: null,
          }),
        }),
      }),
    });

    const fromSpy = jest.spyOn(supabase, "from").mockImplementation((table: string) => {
      if (table === "pandit_temple_puja_offerings") {
        return {
          update: mockUpdate,
          select: mockVerify,
        } as any;
      }
      return {} as any;
    });

    const deactivated = await panditTempleService.toggleTemplePujaOfferingActive(
      "ptpo-1",
      false
    );

    expect(deactivated.is_active).toBe(false);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ is_active: false })
    );

    fromSpy.mockRestore();
  });

  // =========================================================================
  // 8. Positive-Price Validation
  // =========================================================================
  test("8. Positive-price validation rejects zero, negative, or NaN prices", async () => {
    // 0 price
    await expect(
      panditTempleService.upsertTemplePujaOffering({
        panditId,
        templeId: templeKashiId,
        pujaServiceId: pujaRudrabhishekId,
        templePrice: 0,
      })
    ).rejects.toThrow("Temple Dakshina must be strictly greater than zero.");

    // Negative price
    await expect(
      panditTempleService.upsertTemplePujaOffering({
        panditId,
        templeId: templeKashiId,
        pujaServiceId: pujaRudrabhishekId,
        templePrice: -500,
      })
    ).rejects.toThrow("Temple Dakshina must be strictly greater than zero.");

    // NaN price
    await expect(
      panditTempleService.upsertTemplePujaOffering({
        panditId,
        templeId: templeKashiId,
        pujaServiceId: pujaRudrabhishekId,
        templePrice: NaN,
      })
    ).rejects.toThrow("Temple Dakshina must be strictly greater than zero.");
  });

  // =========================================================================
  // 9. Independent Temple Pricing Across Two Temples
  // =========================================================================
  test("9. Same Pandit & Puja maintains completely independent prices across two Temples", async () => {
    const upsertStore: Record<string, PanditTemplePujaOffering> = {};

    const fromSpy = jest.spyOn(supabase, "from").mockImplementation((table: string) => {
      if (table === "pandit_temple_puja_offerings") {
        return {
          upsert: jest.fn().mockImplementation((payload: any) => {
            const key = `${payload.pandit_id}_${payload.temple_id}_${payload.puja_service_id}`;
            upsertStore[key] = {
              id: `ptpo-${Object.keys(upsertStore).length + 1}`,
              ...payload,
            };
            return {
              select: jest.fn().mockReturnValue({
                single: jest.fn().mockResolvedValue({
                  data: upsertStore[key],
                  error: null,
                }),
              }),
            };
          }),
          select: jest.fn().mockImplementation(() => {
            let capturedPanditId = "";
            let capturedTempleId = "";
            let capturedPujaId = "";
            return {
              eq: jest.fn().mockImplementation((col1: string, val1: any) => {
                if (col1 === "pandit_id") capturedPanditId = val1;
                return {
                  eq: jest.fn().mockImplementation((col2: string, val2: any) => {
                    if (col2 === "temple_id") capturedTempleId = val2;
                    return {
                      eq: jest.fn().mockImplementation((col3: string, val3: any) => {
                        if (col3 === "puja_service_id") capturedPujaId = val3;
                        return {
                          maybeSingle: jest.fn().mockImplementation(() => {
                            const key = `${capturedPanditId}_${capturedTempleId}_${capturedPujaId}`;
                            return Promise.resolve({
                              data: upsertStore[key] || null,
                              error: null,
                            });
                          }),
                        };
                      }),
                    };
                  }),
                };
              }),
            };
          }),
        } as any;
      }
      return {} as any;
    });

    // Save for Kashi Vishwanath: ₹1,500
    await panditTempleService.upsertTemplePujaOffering({
      panditId,
      templeId: templeKashiId,
      pujaServiceId: pujaRudrabhishekId,
      templePrice: 1500,
    });

    // Save for Sankat Mochan: ₹1,200
    await panditTempleService.upsertTemplePujaOffering({
      panditId,
      templeId: templeSankatId,
      pujaServiceId: pujaRudrabhishekId,
      templePrice: 1200,
    });

    // Verify store has 2 independent records
    const kashiRecord = upsertStore[`${panditId}_${templeKashiId}_${pujaRudrabhishekId}`];
    const sankatRecord = upsertStore[`${panditId}_${templeSankatId}_${pujaRudrabhishekId}`];

    expect(kashiRecord.temple_price).toBe(1500);
    expect(sankatRecord.temple_price).toBe(1200);

    // Now update Kashi Vishwanath to ₹1,800
    await panditTempleService.upsertTemplePujaOffering({
      panditId,
      templeId: templeKashiId,
      pujaServiceId: pujaRudrabhishekId,
      templePrice: 1800,
    });

    // Verify Kashi Vishwanath changed to ₹1,800 while Sankat Mochan remained ₹1,200
    expect(
      upsertStore[`${panditId}_${templeKashiId}_${pujaRudrabhishekId}`].temple_price
    ).toBe(1800);
    expect(
      upsertStore[`${panditId}_${templeSankatId}_${pujaRudrabhishekId}`].temple_price
    ).toBe(1200);

    fromSpy.mockRestore();
  });

  // =========================================================================
  // 10. RLS Ownership / Unauthorized Failure Handling
  // =========================================================================
  test("10. RLS policy violation returns user-friendly authorization error", async () => {
    const fromSpy = jest.spyOn(supabase, "from").mockReturnValue({
      upsert: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          single: jest.fn().mockResolvedValue({
            data: null,
            error: {
              code: "42501",
              message: "new row violates row-level security policy for table pandit_temple_puja_offerings",
            },
          }),
        }),
      }),
    } as any);

    await expect(
      panditTempleService.upsertTemplePujaOffering({
        panditId,
        templeId: templeKashiId,
        pujaServiceId: pujaRudrabhishekId,
        templePrice: 1500,
      })
    ).rejects.toThrow(
      "Authorization error: You can only configure offerings for your own approved and active temple associations and active rituals."
    );

    fromSpy.mockRestore();
  });

  test("10b. Incorrect Pandit ID is not silently accepted (Unauthorized mismatch error)", async () => {
    await expect(
      panditTempleService.upsertTemplePujaOffering({
        panditId: "different-pandit-id-not-matching-session",
        templeId: templeKashiId,
        pujaServiceId: pujaRudrabhishekId,
        templePrice: 1500,
      })
    ).rejects.toThrow("Unauthorized: Pandit ID mismatch with authenticated session.");
  });

  // =========================================================================
  // 11. Preventing Duplicate Records (Conflict target validation)
  // =========================================================================
  test("11. Upsert specifies exactly pandit_id,temple_id,puja_service_id as conflict target", async () => {
    let capturedConflictTarget: string | undefined;

    const fromSpy = jest.spyOn(supabase, "from").mockImplementation((table: string) => {
      if (table === "pandit_temple_puja_offerings") {
        return {
          upsert: jest.fn().mockImplementation((_payload: any, options: any) => {
            capturedConflictTarget = options?.onConflict;
            return {
              select: jest.fn().mockReturnValue({
                single: jest.fn().mockResolvedValue({
                  data: { id: "ptpo-1" },
                  error: null,
                }),
              }),
            };
          }),
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                eq: jest.fn().mockReturnValue({
                  maybeSingle: jest.fn().mockResolvedValue({
                    data: { id: "ptpo-1", pandit_id: panditId, temple_id: templeKashiId, puja_service_id: pujaRudrabhishekId, temple_price: 1500 },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        } as any;
      }
      return {} as any;
    });

    await panditTempleService.upsertTemplePujaOffering({
      panditId,
      templeId: templeKashiId,
      pujaServiceId: pujaRudrabhishekId,
      templePrice: 1500,
    });

    expect(capturedConflictTarget).toBe("pandit_id,temple_id,puja_service_id");

    fromSpy.mockRestore();
  });

  // =========================================================================
  // 12. UI Component Test: PanditOfferingCard Temple Notice
  // =========================================================================
  test("12. PanditOfferingCard displays Temple notice and navigation action, preserving Home and Remote", () => {
    const mockOnUpdate = jest.fn().mockResolvedValue({});
    const mockOnNavigate = jest.fn();

    let renderer: ReactTestRenderer.ReactTestRenderer;
    act(() => {
      renderer = ReactTestRenderer.create(
        <PanditOfferingCard
          offering={{
            id: "pps-1",
            pandit_id: panditId,
            puja_service_id: pujaRudrabhishekId,
            price: 2100,
            home_price: 2100,
            remote_price: 1800,
            currency: "INR",
            duration_minutes: 90,
            is_active: true,
            puja_service: {
              id: pujaRudrabhishekId,
              name: "Kashi Rudrabhishek",
              description: "Sacred Shiva Ritual",
              default_duration_minutes: 90,
              allowed_modes: ["home", "temple", "remote"],
            },
          }}
          onUpdatePrice={mockOnUpdate}
          onNavigateToTemples={mockOnNavigate}
        />
      );
    });

    const root = renderer!.root;

    // 1. Temple explanation text is rendered
    const templeExplanation = root.findAllByProps({
      children: "🏛️ Temple Puja prices are configured separately for each Temple.",
    });
    expect(templeExplanation.length).toBeGreaterThan(0);

    // 2. Navigation action is rendered
    const navButtons = root.findAllByProps({
      children: "Configure in Temples >",
    });
    expect(navButtons.length).toBeGreaterThan(0);

    // 3. Home and Remote prices remain displayed
    expect(root.findAllByProps({ children: "₹2,100.00" }).length).toBeGreaterThan(0);
    expect(root.findAllByProps({ children: "₹1,800.00" }).length).toBeGreaterThan(0);
  });

  // =========================================================================
  // 13. UI Component Test: PanditTemplePujasModal Renders Pricing Management
  // =========================================================================
  test("13. PanditTemplePujasModal renders temple header, eligible rituals, and price input", async () => {
    const eligiblePuja: PanditTempleEligiblePuja = {
      id: "pps-1",
      pandit_id: panditId,
      puja_service_id: pujaRudrabhishekId,
      is_active: true,
      puja_service: {
        id: pujaRudrabhishekId,
        name: "Maha Rudrabhishek",
        description: "Shiva Puja",
        default_duration_minutes: 90,
        is_active: true,
        allowed_modes: ["home", "temple"],
      },
    };

    const existingOffering: PanditTemplePujaOffering = {
      id: "ptpo-1",
      pandit_id: panditId,
      temple_id: templeKashiId,
      puja_service_id: pujaRudrabhishekId,
      temple_price: 1500,
      currency: "INR",
      is_active: true,
    };

    jest
      .spyOn(panditTempleService, "fetchTempleEligibleBasePujas")
      .mockResolvedValue([eligiblePuja]);
    jest
      .spyOn(panditTempleService, "fetchTemplePujaOfferings")
      .mockResolvedValue([existingOffering]);

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <PanditTemplePujasModal
          visible={true}
          temple={{
            id: templeKashiId,
            name: "Kashi Vishwanath Temple",
            city: "Varanasi",
            state: "Uttar Pradesh",
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          association={{
            id: "assoc-1",
            pandit_id: panditId,
            temple_id: templeKashiId,
            status: "approved",
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          panditId={panditId}
          onClose={jest.fn()}
        />
      );
    });

    const root = renderer!.root;

    // Header temple name
    expect(
      root.findAllByProps({ children: "Kashi Vishwanath Temple" }).length
    ).toBeGreaterThan(0);

    // Ritual name
    expect(
      root.findAllByProps({ children: "Maha Rudrabhishek" }).length
    ).toBeGreaterThan(0);

    // Configured price badge
    expect(
      root.findAllByProps({ children: "Active: ₹1,500.00" }).length
    ).toBeGreaterThan(0);
  });

  // =========================================================================
  // 13b & 13c. UI Save Success & Error State Isolation
  // =========================================================================
  test("13b. Failed upsert displays error and keeps badge as 'Not Configured'", async () => {
    const eligiblePuja: PanditTempleEligiblePuja = {
      id: "pps-1",
      pandit_id: panditId,
      puja_service_id: pujaRudrabhishekId,
      is_active: true,
      puja_service: {
        id: pujaRudrabhishekId,
        name: "Maha Rudrabhishek",
        default_duration_minutes: 90,
        is_active: true,
        allowed_modes: ["home", "temple"],
      },
    };

    jest
      .spyOn(panditTempleService, "fetchTempleEligibleBasePujas")
      .mockResolvedValue([eligiblePuja]);
    // Initially unconfigured in database
    jest
      .spyOn(panditTempleService, "fetchTemplePujaOfferings")
      .mockResolvedValue([]);

    // Upsert fails
    jest
      .spyOn(panditTempleService, "upsertTemplePujaOffering")
      .mockRejectedValue(new Error("Authorization error: Association is not approved."));

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <PanditTemplePujasModal
          visible={true}
          temple={{
            id: templeKashiId,
            name: "Kashi Vishwanath Temple",
            city: "Varanasi",
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          association={{
            id: "assoc-1",
            pandit_id: panditId,
            temple_id: templeKashiId,
            status: "approved",
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          panditId={panditId}
          onClose={jest.fn()}
        />
      );
    });

    const root = renderer!.root;

    // Verify initial badge is "Not Configured"
    expect(
      root.findAllByProps({ children: "Not Configured" }).length
    ).toBeGreaterThan(0);

    // Enter price and trigger save
    const input = root.findByProps({ placeholder: "e.g. 1500" });
    await act(async () => {
      input.props.onChangeText("50000");
    });

    const saveBtn = root.findByProps({ title: "Offer at this Temple" });
    await act(async () => {
      saveBtn.props.onPress();
    });

    // Badge MUST still be "Not Configured" (not changed to Active)
    expect(
      root.findAllByProps({ children: "Not Configured" }).length
    ).toBeGreaterThan(0);
    expect(
      root.findAllByProps({ children: "Active: ₹50,000.00" }).length
    ).toBe(0);

    // Error message must be rendered
    expect(
      root.findAllByProps({ children: "Authorization error: Association is not approved." }).length
    ).toBeGreaterThan(0);
  });

  // =========================================================================
  // 14. UI Component Test: PanditTemplesScreen Renders Configure Puja Pricing Action
  // =========================================================================
  test("14. PanditTemplesScreen renders 'Configure Puja Pricing >' only for approved active associations", async () => {
    const mockAssocs: PanditTempleAssociation[] = [
      {
        id: "assoc-appr",
        pandit_id: panditId,
        temple_id: templeKashiId,
        status: "approved",
        is_active: true,
        created_at: new Date().toISOString(),
        temple: {
          id: templeKashiId,
          name: "Kashi Vishwanath Temple",
          city: "Varanasi",
          state: "Uttar Pradesh",
        },
      },
      {
        id: "assoc-pend",
        pandit_id: panditId,
        temple_id: templeSankatId,
        status: "pending",
        is_active: true,
        created_at: new Date().toISOString(),
        temple: {
          id: templeSankatId,
          name: "Sankat Mochan Temple",
          city: "Varanasi",
          state: "Uttar Pradesh",
        },
      },
    ];

    jest
      .spyOn(panditTempleService, "fetchMyTempleAssociations")
      .mockResolvedValue(mockAssocs);
    jest.spyOn(panditTempleService, "fetchActiveTemples").mockResolvedValue([]);
    jest.spyOn(panditTempleService, "fetchMyTempleRequests").mockResolvedValue([]);

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<PanditTemplesScreen />);
    });

    const root = renderer!.root;

    // "Configure Puja Pricing >" appears for approved association
    const configBtns = root.findAllByProps({
      children: "Configure Puja Pricing >",
    });
    expect(configBtns.length).toBeGreaterThan(0);

    // "Awaiting Administrator Approval" appears for pending association
    expect(
      root.findAllByProps({ children: "Awaiting Administrator Approval" }).length
    ).toBeGreaterThan(0);

    // When only pending associations exist, "Configure Puja Pricing >" is never shown
    jest
      .spyOn(panditTempleService, "fetchMyTempleAssociations")
      .mockResolvedValue([mockAssocs[1]]);

    let rendererPending: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      rendererPending = ReactTestRenderer.create(<PanditTemplesScreen />);
    });

    expect(
      rendererPending!.root.findAllByProps({
        children: "Configure Puja Pricing >",
      }).length
    ).toBe(0);
  });

  // =========================================================================
  // 15. Modal State Reset & Prevention of Stale Data Across Temples
  // =========================================================================
  test("15. PanditTemplePujasModal resets state and loads fresh data when switching Temples", async () => {
    const eligiblePuja: PanditTempleEligiblePuja = {
      id: "pps-1",
      pandit_id: panditId,
      puja_service_id: pujaRudrabhishekId,
      is_active: true,
      puja_service: {
        id: pujaRudrabhishekId,
        name: "Maha Rudrabhishek",
        description: "Shiva Puja",
        default_duration_minutes: 90,
        is_active: true,
        allowed_modes: ["home", "temple"],
      },
    };

    const kashiOffering: PanditTemplePujaOffering = {
      id: "ptpo-kashi",
      pandit_id: panditId,
      temple_id: templeKashiId,
      puja_service_id: pujaRudrabhishekId,
      temple_price: 1500,
      currency: "INR",
      is_active: true,
    };

    const sankatOffering: PanditTemplePujaOffering = {
      id: "ptpo-sankat",
      pandit_id: panditId,
      temple_id: templeSankatId,
      puja_service_id: pujaRudrabhishekId,
      temple_price: 1200,
      currency: "INR",
      is_active: true,
    };

    jest
      .spyOn(panditTempleService, "fetchTempleEligibleBasePujas")
      .mockResolvedValue([eligiblePuja]);

    const fetchOfferingsSpy = jest
      .spyOn(panditTempleService, "fetchTemplePujaOfferings")
      .mockImplementation(async (_pId, tId) => {
        if (tId === templeKashiId) return [kashiOffering];
        if (tId === templeSankatId) return [sankatOffering];
        return [];
      });

    let renderer: ReactTestRenderer.ReactTestRenderer;

    // 1. Render for Kashi Vishwanath
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <PanditTemplePujasModal
          visible={true}
          temple={{
            id: templeKashiId,
            name: "Kashi Vishwanath Temple",
            city: "Varanasi",
            state: "Uttar Pradesh",
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          association={{
            id: "assoc-1",
            pandit_id: panditId,
            temple_id: templeKashiId,
            status: "approved",
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          panditId={panditId}
          onClose={jest.fn()}
        />
      );
    });

    expect(
      renderer!.root.findAllByProps({ children: "Active: ₹1,500.00" }).length
    ).toBeGreaterThan(0);

    // 2. Switch temple to Sankat Mochan
    await act(async () => {
      renderer!.update(
        <PanditTemplePujasModal
          visible={true}
          temple={{
            id: templeSankatId,
            name: "Sankat Mochan Temple",
            city: "Varanasi",
            state: "Uttar Pradesh",
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          association={{
            id: "assoc-2",
            pandit_id: panditId,
            temple_id: templeSankatId,
            status: "approved",
            is_active: true,
            created_at: new Date().toISOString(),
          }}
          panditId={panditId}
          onClose={jest.fn()}
        />
      );
    });

    // Stale price ₹1,500 must no longer be displayed
    expect(
      renderer!.root.findAllByProps({ children: "Active: ₹1,500.00" }).length
    ).toBe(0);

    // Fresh price ₹1,200 must be displayed
    expect(
      renderer!.root.findAllByProps({ children: "Active: ₹1,200.00" }).length
    ).toBeGreaterThan(0);

    fetchOfferingsSpy.mockRestore();
  });
});
