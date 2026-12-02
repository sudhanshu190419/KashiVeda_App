// src/features/pandit/services/panditTempleService.ts
import { supabase } from "../../../infrastructure/supabase/client.ts";
import { Temple } from "../../booking/types/booking.types.ts";
import {
  PanditTempleAssociation,
  PanditTempleEligiblePuja,
  PanditTemplePujaOffering,
  RequestNewTempleParams,
  TempleAdditionRequest,
  UpsertTemplePujaOfferingParams,
  RequestTempleAffiliationParams,
  RequestTempleAffiliationResponse,
} from "../types/temple.types.ts";

export const panditTempleService = {
  /**
   * Resolves the authenticated Pandit profile from Supabase session.
   * Ensures the caller is authenticated and maps to a valid public.pandit_profiles record.
   */
  async resolveAuthenticatedPanditProfile(): Promise<{ id: string; user_id: string }> {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();

    if (sessionError || !session?.user) {
      if (__DEV__) {
        console.error("[panditTempleService] Authentication required:", {
          error: sessionError?.message || "No active session",
        });
      }
      throw new Error("Authentication session required.");
    }

    const { data: panditProfile, error: profileErr } = await supabase
      .from("pandit_profiles")
      .select("id, user_id")
      .eq("user_id", session.user.id)
      .maybeSingle();

    if (profileErr) {
      if (__DEV__) {
        console.error("[panditTempleService] Error resolving Pandit profile:", {
          userId: session.user.id,
          error: { code: profileErr.code, message: profileErr.message },
        });
      }
      throw new Error(`Failed to resolve Pandit profile: ${profileErr.message}`);
    }

    if (!panditProfile?.id) {
      throw new Error("Authenticated user does not have an active Pandit profile.");
    }

    return panditProfile;
  },

  /**
   * Fetches all active temples from the central directory.
   */
  async fetchActiveTemples(): Promise<Temple[]> {
    const { data, error } = await supabase
      .from("temples")
      .select("id, name, address, city, state, latitude, longitude, is_active, created_at")
      .eq("is_active", true)
      .order("name", { ascending: true });

    if (error) {
      throw new Error(`Failed to fetch active temples: ${error.message}`);
    }

    return (data as Temple[]) || [];
  },

  /**
   * Fetches the current Pandit's requested and approved temple associations.
   * Includes originating_application_id and staged_offerings, and resolves
   * staged offerings for Path A onboarding associations where needed.
   */
  async fetchMyTempleAssociations(panditId: string): Promise<PanditTempleAssociation[]> {
    const { data, error } = await supabase
      .from("pandit_temples")
      .select(`
        id,
        pandit_id,
        temple_id,
        status,
        is_active,
        rejection_reason,
        reviewed_at,
        created_at,
        originating_application_id,
        staged_offerings,
        temple:temples(id, name, address, city, state, latitude, longitude)
      `)
      .eq("pandit_id", panditId)
      .order("created_at", { ascending: false });

    if (error) {
      throw new Error(`Failed to fetch temple associations: ${error.message}`);
    }

    const associations = (data as unknown as PanditTempleAssociation[]) || [];

    // Fallback for Path A onboarding requests where staged_offerings is empty
    // but originating_application_id is present
    const appIdsToFetch = Array.from(
      new Set(
        associations
          .filter(
            (a) =>
              a.originating_application_id &&
              (!a.staged_offerings || Object.keys(a.staged_offerings).length === 0)
          )
          .map((a) => a.originating_application_id as string)
      )
    );

    if (appIdsToFetch.length > 0) {
      try {
        const { data: apps } = await supabase
          .from("pandit_applications")
          .select("id, temple_offerings")
          .in("id", appIdsToFetch);

        if (apps && apps.length > 0) {
          const appMap = new Map<string, Record<string, any>>(
            apps.map((app: any) => [app.id, (app.temple_offerings as Record<string, any>) || {}])
          );

          associations.forEach((assoc) => {
            if (
              assoc.originating_application_id &&
              (!assoc.staged_offerings || Object.keys(assoc.staged_offerings).length === 0)
            ) {
              const allTempleOfferings = appMap.get(assoc.originating_application_id);
              if (allTempleOfferings && allTempleOfferings[assoc.temple_id]) {
                assoc.staged_offerings = allTempleOfferings[assoc.temple_id];
              }
            }
          });
        }
      } catch (err) {
        if (__DEV__) {
          console.warn("[panditTempleService] Could not resolve originating application temple_offerings:", err);
        }
      }
    }

    return associations;
  },

  /**
   * Requests or resubmits association with an active temple, staging proposed Pujas and Dakshina prices.
   * Calls the Migration 093 SECURITY DEFINER RPC: public.request_pandit_temple_affiliation.
   * Supports both initial post-onboarding requests and resubmitting rejected requests.
   */
  async requestTempleAffiliation(
    templeId: string,
    stagedOfferings: Record<string, number>
  ): Promise<RequestTempleAffiliationResponse> {
    if (!templeId) {
      throw new Error("Temple ID is mandatory.");
    }

    if (!stagedOfferings || typeof stagedOfferings !== "object" || Object.keys(stagedOfferings).length === 0) {
      throw new Error("At least one ritual offering with a positive Dakshina must be provided.");
    }

    // Client-side pre-validation: every price must be a number > 0
    for (const [pujaId, price] of Object.entries(stagedOfferings)) {
      if (typeof price !== "number" || isNaN(price) || price <= 0) {
        throw new Error("Proposed Dakshina for ritual must be greater than zero.");
      }
    }

    const { data, error } = await supabase.rpc("request_pandit_temple_affiliation", {
      p_temple_id: templeId,
      p_staged_offerings: stagedOfferings,
    });

    if (error) {
      if (__DEV__) {
        console.error("[panditTempleService] Error requesting temple affiliation:", {
          templeId,
          code: error.code,
          message: error.message,
        });
      }
      throw new Error(error.message || "Failed to submit temple affiliation request.");
    }

    return data as RequestTempleAffiliationResponse;
  },

  /**
   * Requests association with an active temple from the master catalog.
   * Uses requestTempleAffiliation RPC to stage proposed offerings and comply with Migration 093 RLS.
   */
  async requestTempleAssociation(
    panditId: string,
    templeId: string,
    stagedOfferings?: Record<string, number>
  ): Promise<PanditTempleAssociation> {
    if (!templeId) {
      throw new Error("Temple ID is mandatory.");
    }

    if (!stagedOfferings || Object.keys(stagedOfferings).length === 0) {
      throw new Error("At least one ritual offering with a positive Dakshina must be provided.");
    }

    const result = await this.requestTempleAffiliation(templeId, stagedOfferings);

    // Fetch the updated association record to return
    const { data, error } = await supabase
      .from("pandit_temples")
      .select(`
        id,
        pandit_id,
        temple_id,
        status,
        is_active,
        rejection_reason,
        reviewed_at,
        created_at,
        originating_application_id,
        staged_offerings,
        temple:temples(id, name, address, city, state, latitude, longitude)
      `)
      .eq("id", result.association_id)
      .single();

    if (error || !data) {
      return {
        id: result.association_id,
        pandit_id: result.pandit_id,
        temple_id: result.temple_id,
        status: "pending",
        is_active: true,
        created_at: new Date().toISOString(),
        staged_offerings: stagedOfferings,
      };
    }

    return data as unknown as PanditTempleAssociation;
  },

  /**
   * Fetches the current Pandit's suggestions for new temples.
   */
  async fetchMyTempleRequests(panditId: string): Promise<TempleAdditionRequest[]> {
    const { data, error } = await supabase
      .from("temple_addition_requests")
      .select("*")
      .eq("pandit_id", panditId)
      .order("created_at", { ascending: false });

    if (error) {
      throw new Error(`Failed to fetch temple requests: ${error.message}`);
    }

    return (data as TempleAdditionRequest[]) || [];
  },

  /**
   * Submits a suggestion for a new temple to be reviewed by administrators.
   */
  async requestNewTemple(
    panditId: string,
    params: RequestNewTempleParams
  ): Promise<TempleAdditionRequest> {
    if (!params.name.trim()) {
      throw new Error("Temple name is required.");
    }
    if (!params.city.trim()) {
      throw new Error("City is required.");
    }

    const { data, error } = await supabase
      .from("temple_addition_requests")
      .insert([
        {
          pandit_id: panditId,
          name: params.name.trim(),
          address: params.address?.trim() || null,
          city: params.city.trim(),
          state: params.state?.trim() || "Uttar Pradesh",
          status: "pending",
        },
      ])
      .select()
      .single();

    if (error) {
      throw new Error(`Failed to submit temple request: ${error.message}`);
    }

    return data as TempleAdditionRequest;
  },

  /**
   * Removes or cancels a pending or rejected association request.
   */
  async removeTempleAssociation(associationId: string): Promise<void> {
    const { error } = await supabase
      .from("pandit_temples")
      .delete()
      .eq("id", associationId);

    if (error) {
      throw new Error(`Failed to remove temple association: ${error.message}`);
    }
  },

  /**
   * Fetches active base Puja offerings for the Pandit that support Temple mode.
   * Enforces:
   *   1. pandit_puja_services.is_active = true
   *   2. puja_services.is_active = true
   *   3. 'temple' is included in puja_services.allowed_modes
   */
  async fetchTempleEligibleBasePujas(panditId: string): Promise<PanditTempleEligiblePuja[]> {
    if (!panditId) return [];

    const { data, error } = await supabase
      .from("pandit_puja_services")
      .select(`
        id,
        pandit_id,
        puja_service_id,
        is_active,
        puja_service:puja_services(
          id,
          name,
          description,
          default_duration_minutes,
          is_active,
          allowed_modes
        )
      `)
      .eq("pandit_id", panditId)
      .eq("is_active", true);

    if (error) {
      throw new Error(`Failed to fetch eligible base offerings: ${error.message}`);
    }

    const rawList = (data as unknown as PanditTempleEligiblePuja[]) || [];
    return rawList.filter(
      (item) =>
        item.puja_service &&
        item.puja_service.is_active === true &&
        Array.isArray(item.puja_service.allowed_modes) &&
        item.puja_service.allowed_modes.includes("temple")
    );
  },

  /**
   * Fetches configured Temple-specific Puja offerings for a specific Temple.
   */
  async fetchTemplePujaOfferings(
    panditId: string,
    templeId: string
  ): Promise<PanditTemplePujaOffering[]> {
    if (!templeId) return [];

    let targetPanditId = panditId;
    if (!targetPanditId) {
      try {
        const profile = await this.resolveAuthenticatedPanditProfile();
        targetPanditId = profile.id;
      } catch {
        return [];
      }
    }

    const { data, error } = await supabase
      .from("pandit_temple_puja_offerings")
      .select(`
        id,
        pandit_id,
        temple_id,
        puja_service_id,
        temple_price,
        currency,
        is_active,
        created_at,
        updated_at
      `)
      .eq("pandit_id", targetPanditId)
      .eq("temple_id", templeId);

    if (error) {
      if (__DEV__) {
        console.error("[panditTempleService] Error fetching temple offerings:", {
          operation: "fetchTemplePujaOfferings",
          panditId: targetPanditId,
          templeId,
          code: error.code,
          message: error.message,
        });
      }
      throw new Error(`Failed to fetch temple puja offerings: ${error.message}`);
    }

    return (data as PanditTemplePujaOffering[]) || [];
  },

  /**
   * Upserts a Temple-specific Puja price for an approved Pandit-Temple combination.
   * Enforces:
   *   1. Price validation (strictly positive > 0, currency INR)
   *   2. Pandit authentication and profile mapping resolution
   *   3. Strict validation of supplied panditId against authenticated session
   *   4. Awaited Supabase upsert with conflict target (pandit_id, temple_id, puja_service_id)
   *   5. Comprehensive Postgres/Supabase error classification & diagnostics
   *   6. Mandatory verification retrieval from Supabase to confirm persistence
   */
  async upsertTemplePujaOffering(
    params: UpsertTemplePujaOfferingParams
  ): Promise<PanditTemplePujaOffering> {
    const { panditId: suppliedPanditId, templeId, pujaServiceId, templePrice, isActive = true } = params;

    // 1. Validate the price
    if (isNaN(templePrice) || templePrice <= 0) {
      throw new Error("Temple Dakshina must be strictly greater than zero.");
    }

    if (!templeId || !pujaServiceId) {
      throw new Error("Missing required parameters for temple puja offering.");
    }

    // 2. Obtain the authenticated Pandit ID from the existing Pandit profile mapping
    const panditProfile = await this.resolveAuthenticatedPanditProfile();
    const authoritativePanditId = panditProfile.id;

    // Reject mismatch if suppliedPanditId was provided and does not match
    if (suppliedPanditId && suppliedPanditId !== authoritativePanditId) {
      if (__DEV__) {
        console.warn("[panditTempleService] Pandit ID mismatch:", {
          operation: "upsertTemplePujaOffering",
          suppliedPanditId,
          authoritativePanditId,
        });
      }
      throw new Error("Unauthorized: Pandit ID mismatch with authenticated session.");
    }

    // 3. Submit the correct Pandit, Temple and Puja IDs
    // 4. Await the Supabase upsert
    if (__DEV__) {
      console.log("[panditTempleService] Submitting upsert:", {
        operation: "upsertTemplePujaOffering",
        panditId: authoritativePanditId,
        templeId,
        pujaServiceId,
        templePrice,
        isActive,
      });
    }

    const { data: _upsertData, error: upsertError } = await supabase
      .from("pandit_temple_puja_offerings")
      .upsert(
        {
          pandit_id: authoritativePanditId,
          temple_id: templeId,
          puja_service_id: pujaServiceId,
          temple_price: templePrice,
          currency: "INR",
          is_active: isActive,
          updated_at: new Date().toISOString(),
        },
        {
          onConflict: "pandit_id,temple_id,puja_service_id",
        }
      )
      .select()
      .single();

    // 5. Handle every returned database error
    if (upsertError) {
      if (__DEV__) {
        console.error("[panditTempleService] Upsert error:", {
          operation: "upsertTemplePujaOffering",
          panditId: authoritativePanditId,
          templeId,
          pujaServiceId,
          code: upsertError.code,
          message: upsertError.message,
          details: upsertError.details,
          hint: upsertError.hint,
        });
      }

      if (upsertError.code === "42501" || upsertError.message?.toLowerCase().includes("policy")) {
        throw new Error(
          "Authorization error: You can only configure offerings for your own approved and active temple associations and active rituals."
        );
      }
      if (upsertError.code === "23514") {
        throw new Error("Temple Dakshina must be strictly positive and in INR currency.");
      }
      if (upsertError.code === "23503") {
        throw new Error("Integrity error: Temple association or base ritual offering does not exist.");
      }
      throw new Error(`Failed to save temple puja offering: ${upsertError.message}`);
    }

    // 6. Confirm the saved record by retrieving it from Supabase
    const { data: verified, error: verifyError } = await supabase
      .from("pandit_temple_puja_offerings")
      .select(`
        id,
        pandit_id,
        temple_id,
        puja_service_id,
        temple_price,
        currency,
        is_active,
        created_at,
        updated_at
      `)
      .eq("pandit_id", authoritativePanditId)
      .eq("temple_id", templeId)
      .eq("puja_service_id", pujaServiceId)
      .maybeSingle();

    if (verifyError || !verified) {
      if (__DEV__) {
        console.error("[panditTempleService] Verification retrieval failed after upsert:", {
          operation: "upsertTemplePujaOffering.verify",
          panditId: authoritativePanditId,
          templeId,
          pujaServiceId,
          error: verifyError,
        });
      }
      throw new Error(
        `Failed to confirm offering persistence in database: ${verifyError?.message || "Record not found after save."}`
      );
    }

    if (__DEV__) {
      console.log("[panditTempleService] Offering successfully verified:", {
        id: verified.id,
        panditId: verified.pandit_id,
        templeId: verified.temple_id,
        pujaServiceId: verified.puja_service_id,
        templePrice: verified.temple_price,
        isActive: verified.is_active,
      });
    }

    return verified as PanditTemplePujaOffering;
  },

  /**
   * Toggles the active status of an existing Temple-specific offering.
   */
  async toggleTemplePujaOfferingActive(
    offeringId: string,
    isActive: boolean
  ): Promise<PanditTemplePujaOffering> {
    if (!offeringId) {
      throw new Error("Offering ID required to toggle status.");
    }

    const panditProfile = await this.resolveAuthenticatedPanditProfile();
    const authoritativePanditId = panditProfile.id;

    if (__DEV__) {
      console.log("[panditTempleService] Submitting status toggle:", {
        operation: "toggleTemplePujaOfferingActive",
        offeringId,
        authoritativePanditId,
        isActive,
      });
    }

    const { error: updateError } = await supabase
      .from("pandit_temple_puja_offerings")
      .update({
        is_active: isActive,
        updated_at: new Date().toISOString(),
      })
      .eq("id", offeringId)
      .eq("pandit_id", authoritativePanditId)
      .select()
      .single();

    if (updateError) {
      if (__DEV__) {
        console.error("[panditTempleService] Toggle error:", {
          operation: "toggleTemplePujaOfferingActive",
          offeringId,
          authoritativePanditId,
          code: updateError.code,
          message: updateError.message,
        });
      }
      if (updateError.code === "42501" || updateError.message?.toLowerCase().includes("policy")) {
        throw new Error(
          "Authorization error: Cannot modify offering because temple association or base ritual is no longer eligible."
        );
      }
      throw new Error(`Failed to update offering status: ${updateError.message}`);
    }

    // Confirm persistence
    const { data: verified, error: verifyError } = await supabase
      .from("pandit_temple_puja_offerings")
      .select(`
        id,
        pandit_id,
        temple_id,
        puja_service_id,
        temple_price,
        currency,
        is_active,
        created_at,
        updated_at
      `)
      .eq("id", offeringId)
      .eq("pandit_id", authoritativePanditId)
      .maybeSingle();

    if (verifyError || !verified || verified.is_active !== isActive) {
      if (__DEV__) {
        console.error("[panditTempleService] Verification failed after toggle:", {
          operation: "toggleTemplePujaOfferingActive.verify",
          offeringId,
          authoritativePanditId,
          error: verifyError,
        });
      }
      throw new Error("Failed to confirm offering status update in database.");
    }

    return verified as PanditTemplePujaOffering;
  },
};
