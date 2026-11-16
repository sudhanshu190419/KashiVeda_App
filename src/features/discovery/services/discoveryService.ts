// src/features/discovery/services/discoveryService.ts
import { supabase } from "../../../infrastructure/supabase/client.ts";
import {
  PanditPujaOffering,
  PanditSummary,
  PujaCategory,
  PujaService,
  Review,
  SamagriPackage,
  ServiceMode,
} from "../types/discovery.ts";
import {
  logHomePujaTrace,
  maskPincode,
  roundCoord,
  shortenId,
} from "../../booking/utils/homePujaTrace.ts";

export interface FetchPujaServicesOptions {
  categoryId?: string;
  search?: string;
  serviceMode?: ServiceMode;
  limit?: number;
  offset?: number;
}

export interface FetchPanditsOptions {
  serviceMode?: ServiceMode;
  latitude?: number;
  longitude?: number;
  pujaServiceId?: string;
  templeId?: string;
  limit?: number;
  offset?: number;
  bookingEligibleOnly?: boolean;
  city?: string;
  pincode?: string;
  traceId?: string;
}

/**
 * Discovery service for querying categories, rituals, pandits, and reviews
 * via RLS-protected Supabase PostgREST queries and authoritative RPCs.
 */
export const discoveryService = {
  /**
   * Fetch all active puja categories ordered by display_order and name.
   */
  async fetchCategories(): Promise<PujaCategory[]> {
    const { data, error } = await supabase
      .from("puja_categories")
      .select("id, name, description, display_order, is_active")
      .eq("is_active", true)
      .order("display_order", { ascending: true })
      .order("name", { ascending: true });

    if (error) {
      throw new Error(`Failed to fetch puja categories: ${error.message}`);
    }

    return (data as PujaCategory[]) || [];
  },

  /**
   * Fetch active puja services with optional category filtering and search.
   */
  async fetchPujaServices(options: FetchPujaServicesOptions = {}): Promise<PujaService[]> {
    const { categoryId, search, serviceMode, limit = 50, offset = 0 } = options;

    let query = supabase
      .from("puja_services")
      .select(`
        id,
        category_id,
        name,
        description,
        default_duration_minutes,
        allowed_modes,
        is_active,
        created_at,
        category:puja_categories(id, name)
      `)
      .eq("is_active", true);

    if (categoryId) {
      query = query.eq("category_id", categoryId);
    }

    if (search && search.trim().length > 0) {
      query = query.ilike("name", `%${search.trim()}%`);
    }

    if (serviceMode) {
      query = query.contains("allowed_modes", [serviceMode]);
    }

    query = query
      .order("name", { ascending: true })
      .range(offset, offset + limit - 1);

    const { data, error } = await query;

    if (error) {
      throw new Error(`Failed to fetch puja services: ${error.message}`);
    }

    return (data as unknown as PujaService[]) || [];
  },

  /**
   * Fetch full details for a single puja service including samagri packages.
   */
  async fetchPujaDetail(pujaId: string): Promise<{
    puja: PujaService;
    samagriPackages: SamagriPackage[];
    offeringsCount: number;
    minPrice: number | null;
    modePrices?: {
      home: number | null;
      temple: number | null;
      remote: number | null;
    };
  }> {
    const { data: puja, error: pujaErr } = await supabase
      .from("puja_services")
      .select(`
        id,
        category_id,
        name,
        description,
        default_duration_minutes,
        allowed_modes,
        is_active,
        created_at,
        category:puja_categories(id, name)
      `)
      .eq("id", pujaId)
      .eq("is_active", true)
      .single();

    if (pujaErr || !puja) {
      throw new Error(pujaErr?.message || "Puja service not found");
    }

    // Fetch predefined samagri packages for this puja
    const { data: packagesData } = await supabase
      .from("samagri_packages")
      .select(`
        id,
        puja_service_id,
        name,
        description,
        is_active,
        items:samagri_package_items(
          quantity,
          item:samagri_items(id, name, description, unit, unit_price)
        )
      `)
      .eq("puja_service_id", pujaId)
      .eq("is_active", true);

    // Fetch pandit offering price summary for this puja
    const { data: offeringsData } = await supabase
      .from("pandit_puja_services")
      .select("price, home_price, temple_price, remote_price")
      .eq("puja_service_id", pujaId)
      .eq("is_active", true);

    let minPrice: number | null = null;
    let minHomePrice: number | null = null;
    let minTemplePrice: number | null = null;
    let minRemotePrice: number | null = null;

    const offeringsCount = offeringsData?.length || 0;
    if (offeringsData && offeringsData.length > 0) {
      const allPrices: number[] = [];
      const homePrices: number[] = [];
      const templePrices: number[] = [];
      const remotePrices: number[] = [];

      offeringsData.forEach((o: any) => {
        const hp = o.home_price != null ? Number(o.home_price) : null;
        const tp = o.temple_price != null ? Number(o.temple_price) : null;
        const rp = o.remote_price != null ? Number(o.remote_price) : null;
        const p = o.price != null ? Number(o.price) : null;

        if (hp != null && !isNaN(hp) && hp > 0) {
          homePrices.push(hp);
          allPrices.push(hp);
        }
        if (tp != null && !isNaN(tp) && tp > 0) {
          templePrices.push(tp);
          allPrices.push(tp);
        }
        if (rp != null && !isNaN(rp) && rp > 0) {
          remotePrices.push(rp);
          allPrices.push(rp);
        }
        if (p != null && !isNaN(p) && p > 0 && allPrices.length === 0) {
          allPrices.push(p);
        }
      });

      if (allPrices.length > 0) minPrice = Math.min(...allPrices);
      if (homePrices.length > 0) minHomePrice = Math.min(...homePrices);
      if (templePrices.length > 0) minTemplePrice = Math.min(...templePrices);
      if (remotePrices.length > 0) minRemotePrice = Math.min(...remotePrices);
    }

    return {
      puja: puja as unknown as PujaService,
      samagriPackages: (packagesData as unknown as SamagriPackage[]) || [],
      offeringsCount,
      minPrice,
      modePrices: {
        home: minHomePrice,
        temple: minTemplePrice,
        remote: minRemotePrice,
      },
    };
  },

  /**
   * Fetch pandit directory using authoritative get_customer_pandits RPC.
   */
  async fetchPandits(options: FetchPanditsOptions = {}): Promise<PanditSummary[]> {
    const {
      serviceMode,
      latitude,
      longitude,
      pujaServiceId,
      templeId,
      limit = 20,
      offset = 0,
      bookingEligibleOnly,
      city,
      pincode,
    } = options;

    const rpcParams: Record<string, any> = {
      p_service_mode: serviceMode || null,
      p_latitude: latitude || null,
      p_longitude: longitude || null,
      p_puja_service_id: pujaServiceId || null,
      p_limit: limit,
      p_offset: offset,
      p_temple_id: templeId || null,
    };

    if (bookingEligibleOnly !== undefined) {
      rpcParams.p_booking_eligible_only = bookingEligibleOnly;
    }
    if (city !== undefined) {
      rpcParams.p_city = city || null;
    }
    if (pincode !== undefined) {
      rpcParams.p_pincode = pincode || null;
    }

    const traceId = options.traceId || null;

    logHomePujaTrace("DISCOVERY_RPC_PRE_CALL", {
      traceId,
      rpcName: "get_customer_pandits",
      p_service_mode: rpcParams.p_service_mode,
      p_puja_service_id: shortenId(rpcParams.p_puja_service_id),
      p_latitude: roundCoord(rpcParams.p_latitude),
      p_longitude: roundCoord(rpcParams.p_longitude),
      p_city: rpcParams.p_city,
      hasPincode: !!rpcParams.p_pincode,
      p_pincode: maskPincode(rpcParams.p_pincode),
      p_limit: rpcParams.p_limit,
      p_offset: rpcParams.p_offset,
      p_temple_id: shortenId(rpcParams.p_temple_id),
      p_booking_eligible_only: rpcParams.p_booking_eligible_only ?? false,
    });

    const { data, error } = await supabase.rpc("get_customer_pandits", rpcParams);

    if (error) {
      logHomePujaTrace("DISCOVERY_RPC_ERROR", {
        traceId,
        rpcName: "get_customer_pandits",
        errorMessage: error.message,
        errorCode: (error as any).code || null,
        errorDetails: (error as any).details || null,
      });
      throw new Error(`Failed to fetch pandit directory: ${error.message}`);
    }

    const pandits = (data as PanditSummary[]) || [];

    logHomePujaTrace("DISCOVERY_RPC_SUCCESS", {
      traceId,
      rpcName: "get_customer_pandits",
      returnedCount: pandits.length,
      returnedPanditIds: pandits.map((p) => shortenId(p.id)),
      returnedCities: pandits.map((p) => p.city || "null"),
      returnedNames: pandits.map((p) => p.display_name),
      isListEmpty: pandits.length === 0,
    });

    return pandits;
  },

  /**
   * Fetch pandit details including their ritual offerings and published reviews.
   * Uses authoritative get_customer_pandit_detail RPC when available, falling back
   * seamlessly if running against a database before migration 063.
   *
   * Profile videos are intentionally NOT fetched here: they require storage
   * signing and must never delay the basic profile. Callers load them separately
   * via fetchPanditVideos().
   */
  async fetchPanditDetail(panditId: string): Promise<{
    pandit: PanditSummary | null;
    offerings: PanditPujaOffering[];
    reviews: Review[];
  }> {
    try {
      const { data, error } = await supabase.rpc("get_customer_pandit_detail", {
        p_pandit_id: panditId,
      });

      if (!error && data && data.pandit) {
        const panditObj = data.pandit as PanditSummary;
        return {
          pandit: panditObj,
          offerings: (data.offerings as unknown as PanditPujaOffering[]) || [],
          reviews: (data.reviews as unknown as Review[]) || [],
        };
      }
    } catch {
      // Gracefully fall back to multi-query approach
    }

    // Fallback: Fetch pandit summary via get_customer_pandits
    const pandits = await this.fetchPandits({ limit: 50 });
    const pandit = pandits.find((p) => p.id === panditId) || null;

    // Fetch specific puja offerings configured by this pandit
    const { data: offeringsData, error: offeringsErr } = await supabase
      .from("pandit_puja_services")
      .select(`
        id,
        pandit_id,
        puja_service_id,
        price,
        home_price,
        temple_price,
        remote_price,
        currency,
        duration_minutes,
        is_active,
        puja_service:puja_services(id, name, default_duration_minutes, allowed_modes)
      `)
      .eq("pandit_id", panditId)
      .eq("is_active", true);

    if (offeringsErr) {
      console.warn("Could not load pandit offerings:", offeringsErr.message);
    }

    // Fetch published reviews for this pandit
    let reviewsList: Review[] = [];
    try {
      const { data: rpcData, error: rpcErr } = await supabase.rpc("get_public_pandit_reviews", {
        p_pandit_id: panditId,
        p_limit: 20,
        p_offset: 0,
      });
      if (!rpcErr && rpcData) {
        reviewsList = rpcData as Review[];
      } else {
        // Fallback to table query
        const { data: reviewsData, error: reviewsErr } = await supabase
          .from("reviews")
          .select(`
            id,
            booking_id,
            pandit_id,
            rating,
            comment,
            visibility_status,
            created_at,
            booking:bookings(service_mode, puja_service:puja_services(name))
          `)
          .eq("pandit_id", panditId)
          .eq("visibility_status", "published")
          .order("created_at", { ascending: false })
          .limit(20);

        if (!reviewsErr && reviewsData) {
          reviewsList = (reviewsData as any[]).map((r) => ({
            id: r.id,
            booking_id: r.booking_id,
            pandit_id: r.pandit_id,
            rating: r.rating,
            comment: r.comment,
            visibility_status: r.visibility_status,
            created_at: r.created_at,
            reviewer_label: r.reviewer_label || "Verified Devotee",
            reviewer_name: r.reviewer_name || (r.reviewer_label && r.reviewer_label !== "Verified Devotee" ? r.reviewer_label : undefined),
            service_mode: r.booking?.service_mode,
            puja_name: r.booking?.puja_service?.name,
          }));
        }
      }
    } catch (err: any) {
      console.warn("Could not load pandit reviews:", err?.message);
    }

    return {
      pandit,
      offerings: (offeringsData as unknown as PanditPujaOffering[]) || [],
      reviews: reviewsList,
    };
  },

  /**
   * Fetch public profile videos for a Pandit, generating short-lived signed URLs from pandit-videos bucket.
   */
  async fetchPanditVideos(panditId: string): Promise<any[]> {
    if (!panditId) return [];

    try {
      // 1. Try authoritative RPC
      const { data, error } = await supabase.rpc("get_public_pandit_videos", {
        p_pandit_id: panditId,
      });

      let rawVideos = data;

      // 2. Fallback to direct table query if RPC not yet deployed or available
      if (error || !rawVideos) {
        const { data: tableData } = await supabase
          .from("pandit_profile_videos")
          .select("*")
          .eq("pandit_id", panditId)
          .order("display_order", { ascending: true })
          .order("created_at", { ascending: true });
        rawVideos = tableData;
      }

      if (!rawVideos || !Array.isArray(rawVideos) || rawVideos.length === 0) {
        return [];
      }

      // 3. Resolve signed URLs for private streaming
      const videoItems = await Promise.all(
        rawVideos.map(async (v: any) => {
          let signedUrl: string | undefined = undefined;
          if (v.storage_path) {
            try {
              const { data: signData } = await supabase.storage
                .from("pandit-videos")
                .createSignedUrl(v.storage_path, 3600);
              signedUrl = signData?.signedUrl || undefined;
            } catch {
              // ignore
            }
          }

          let posterUrl: string | undefined = undefined;
          if (v.poster_path) {
            try {
              const { data: signPoster } = await supabase.storage
                .from("pandit-videos")
                .createSignedUrl(v.poster_path, 3600);
              posterUrl = signPoster?.signedUrl || undefined;
            } catch {
              // ignore
            }
          }

          const durSecs = Math.round(Number(v.duration_seconds) || 0);
          const mins = Math.floor(durSecs / 60);
          const secs = durSecs % 60;
          const durationLabel = `${mins < 10 ? "0" : ""}${mins}:${secs < 10 ? "0" : ""}${secs}`;
          const hasPosterPath = Boolean(v.poster_path && String(v.poster_path).trim().length > 0);
          const posterSignError = hasPosterPath && !posterUrl;

          return {
            id: v.id,
            title: v.title || "Vedic Chanting",
            durationLabel,
            durationSeconds: durSecs,
            videoUrl: signedUrl,
            posterUrl,
            hasPosterPath,
            posterSignError,
          };
        })
      );

      return videoItems;
    } catch (err: any) {
      console.warn("Could not load pandit videos:", err?.message);
      return [];
    }
  },

  /**
   * Fetch published reviews for a pandit.
   */
  async fetchReviews(panditId: string, limit: number = 20): Promise<Review[]> {
    try {
      const { data: rpcData, error: rpcErr } = await supabase.rpc("get_public_pandit_reviews", {
        p_pandit_id: panditId,
        p_limit: limit,
        p_offset: 0,
      });

      if (!rpcErr && rpcData) {
        return rpcData as Review[];
      }
    } catch {
      // Fallback
    }

    const { data, error } = await supabase
      .from("reviews")
      .select(`
        id,
        booking_id,
        pandit_id,
        rating,
        comment,
        visibility_status,
        created_at,
        booking:bookings(service_mode, puja_service:puja_services(name))
      `)
      .eq("pandit_id", panditId)
      .eq("visibility_status", "published")
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`Failed to fetch reviews: ${error.message}`);
    }

    return ((data as any[]) || []).map((r) => ({
      id: r.id,
      booking_id: r.booking_id,
      pandit_id: r.pandit_id,
      rating: r.rating,
      comment: r.comment,
      visibility_status: r.visibility_status,
      created_at: r.created_at,
      reviewer_label: r.reviewer_label || "Verified Devotee",
      reviewer_name: r.reviewer_name || (r.reviewer_label && r.reviewer_label !== "Verified Devotee" ? r.reviewer_label : undefined),
      service_mode: r.booking?.service_mode,
      puja_name: r.booking?.puja_service?.name,
    }));
  },
};

