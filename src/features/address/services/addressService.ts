// src/features/address/services/addressService.ts
import { supabase } from "../../../infrastructure/supabase/client.ts";
import { CustomerAddress } from "../../booking/types/booking.types.ts";

export interface SaveAddressInput {
  label: string;
  address_line1: string;
  address_line2?: string;
  city: string;
  state?: string;
  pincode?: string;
  latitude?: number;
  longitude?: number;
  is_default?: boolean;
}

/**
 * Calculates the great-circle distance between two geographic coordinates
 * in meters using the Haversine formula.
 */
export function calculateHaversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000; // Earth radius in meters
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Normalizes text for comparison by removing extra whitespace and lowercasing.
 */
export function normalizeText(text?: string | null): string {
  if (!text) return "";
  return text
    .toLowerCase()
    .replace(/[^\w\s\u0900-\u097F]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Checks if an address label represents the generic default "Home"
 */
export function isGenericHomeLabel(label?: string | null): boolean {
  if (!label) return true;
  const trimmed = label.trim().toLowerCase();
  return trimmed === "home" || trimmed === "घर" || trimmed === "";
}

/**
 * Determines whether two address representations identify the same physical location.
 * Accounts for minor GPS coordinate variations (up to 150m for same building/neighborhood)
 * and normalized address text components.
 */
export function isSamePhysicalLocation(
  a: {
    latitude?: number | null;
    longitude?: number | null;
    address_line1?: string | null;
    city?: string | null;
    pincode?: string | null;
  },
  b: {
    latitude?: number | null;
    longitude?: number | null;
    address_line1?: string | null;
    city?: string | null;
    pincode?: string | null;
  }
): boolean {
  const hasCoordsA =
    typeof a.latitude === "number" &&
    Number.isFinite(a.latitude) &&
    typeof a.longitude === "number" &&
    Number.isFinite(a.longitude);
  const hasCoordsB =
    typeof b.latitude === "number" &&
    Number.isFinite(b.latitude) &&
    typeof b.longitude === "number" &&
    Number.isFinite(b.longitude);

  if (hasCoordsA && hasCoordsB) {
    const distMeters = calculateHaversineDistanceMeters(
      a.latitude!,
      a.longitude!,
      b.latitude!,
      b.longitude!
    );

    // Tight proximity: within 50 meters is unconditionally the same physical spot (e.g. within same house/room)
    if (distMeters <= 50) {
      return true;
    }

    // Nearby proximity: within 150 meters (typical residential parcel/Wi-Fi drift) if city or pincode matches
    const normCityA = normalizeText(a.city);
    const normCityB = normalizeText(b.city);
    const normPinA = normalizeText(a.pincode);
    const normPinB = normalizeText(b.pincode);

    const cityMatches = normCityA && normCityB && normCityA === normCityB;
    const pinMatches = normPinA && normPinB && normPinA === normPinB;

    if (distMeters <= 150 && (cityMatches || pinMatches)) {
      return true;
    }
  }

  // Text component matching (for manual entries or when coordinates are unavailable)
  const normLineA = normalizeText(a.address_line1);
  const normLineB = normalizeText(b.address_line1);
  const normCityA = normalizeText(a.city);
  const normCityB = normalizeText(b.city);
  const normPinA = normalizeText(a.pincode);
  const normPinB = normalizeText(b.pincode);

  if (normLineA && normLineB && normLineA === normLineB) {
    if (normCityA && normCityB && normCityA === normCityB) {
      return true;
    }
    if (normPinA && normPinB && normPinA === normPinB) {
      return true;
    }
  }

  return false;
}

let activeSaveQueue: Promise<any> = Promise.resolve();

export function _resetAddressServiceQueueForTesting(): void {
  activeSaveQueue = Promise.resolve();
}

export const addressService = {
  /**
   * Fetch all saved addresses for the authenticated customer.
   */
  async fetchAddresses(): Promise<CustomerAddress[]> {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return [];

    const { data, error } = await supabase
      .from("customer_addresses")
      .select(
        "id, customer_id, label, address_line1, address_line2, city, state, pincode, latitude, longitude, is_default, created_at"
      )
      .eq("customer_id", user.id)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: false });

    if (error) {
      throw new Error(`Failed to load addresses: ${error.message}`);
    }

    return (data as CustomerAddress[]) || [];
  },

  /**
   * Save an address for the authenticated customer.
   * If a matching address already exists for this physical location:
   * - Reuses that record instead of inserting another duplicate.
   * - Sets it as the default address (if requested).
   * - If already default, it is effectively a NO-OP.
   *
   * Serialized through a promise queue to guarantee zero duplicate records
   * even under rapid concurrent calls.
   */
  async saveAddress(input: SaveAddressInput): Promise<CustomerAddress> {
    const execute = () => this._internalSaveAddress(input);
    const nextPromise = activeSaveQueue.then(execute, execute);
    activeSaveQueue = nextPromise.catch(() => {});
    return nextPromise;
  },

  async _internalSaveAddress(input: SaveAddressInput): Promise<CustomerAddress> {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      throw new Error("Authentication required to save address.");
    }

    // 1. Check existing saved addresses to detect if this physical location was already saved
    const { data: existingAddresses, error: fetchErr } = await supabase
      .from("customer_addresses")
      .select(
        "id, customer_id, label, address_line1, address_line2, city, state, pincode, latitude, longitude, is_default, created_at"
      )
      .eq("customer_id", user.id);

    if (fetchErr) {
      throw new Error(`Failed to check existing addresses: ${fetchErr.message}`);
    }

    const existingMatch = (Array.isArray(existingAddresses) ? existingAddresses : []).find((addr) =>
      isSamePhysicalLocation(addr, input)
    );

    if (existingMatch) {
      // Physical location already exists!
      if (input.is_default) {
        if (existingMatch.is_default) {
          // Already default - effectively a NO-OP, no database mutation needed
          return existingMatch;
        }

        // Set existing record as default
        await this.setDefaultAddress(existingMatch.id);
        return {
          ...existingMatch,
          is_default: true,
        };
      }

      // Not requesting default, return existing record
      return existingMatch;
    }

    // 2. Genuinely new location: Insert exactly one new address record
    if (input.is_default) {
      // Unset previous default before inserting new default to maintain single-default invariant
      await supabase
        .from("customer_addresses")
        .update({ is_default: false })
        .eq("customer_id", user.id)
        .eq("is_default", true);
    }

    const { data, error } = await supabase
      .from("customer_addresses")
      .insert({
        customer_id: user.id,
        label: input.label || "Home",
        address_line1: input.address_line1,
        address_line2: input.address_line2 || null,
        city: input.city,
        state: input.state || null,
        pincode: input.pincode || null,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        is_default: input.is_default || false,
      })
      .select()
      .single();

    if (error) {
      throw new Error(`Failed to save address: ${error.message}`);
    }

    return data as CustomerAddress;
  },

  /**
   * Update an existing address for the authenticated customer.
   */
  async updateAddress(
    addressId: string,
    input: SaveAddressInput
  ): Promise<CustomerAddress> {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      throw new Error("Authentication required to update address.");
    }

    if (input.is_default) {
      await supabase
        .from("customer_addresses")
        .update({ is_default: false })
        .eq("customer_id", user.id)
        .eq("is_default", true)
        .neq("id", addressId);
    }

    const { data, error } = await supabase
      .from("customer_addresses")
      .update({
        label: input.label,
        address_line1: input.address_line1,
        address_line2: input.address_line2 || null,
        city: input.city,
        state: input.state || null,
        pincode: input.pincode || null,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
        is_default: input.is_default || false,
      })
      .eq("id", addressId)
      .eq("customer_id", user.id)
      .select()
      .single();

    if (error) {
      throw new Error(`Failed to update address: ${error.message}`);
    }

    return data as CustomerAddress;
  },

  /**
   * Set an address as the default for the authenticated customer.
   */
  async setDefaultAddress(addressId: string): Promise<void> {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      throw new Error("Authentication required.");
    }

    // Unset current default on other addresses
    await supabase
      .from("customer_addresses")
      .update({ is_default: false })
      .eq("customer_id", user.id)
      .eq("is_default", true)
      .neq("id", addressId);

    // Set new default on target address
    const { error } = await supabase
      .from("customer_addresses")
      .update({ is_default: true })
      .eq("id", addressId)
      .eq("customer_id", user.id);

    if (error) {
      throw new Error(`Failed to set default address: ${error.message}`);
    }
  },

  /**
   * Delete a saved address for the authenticated customer.
   */
  async deleteAddress(addressId: string): Promise<void> {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      throw new Error("Authentication required to delete address.");
    }

    const { error } = await supabase
      .from("customer_addresses")
      .delete()
      .eq("id", addressId)
      .eq("customer_id", user.id);

    if (error) {
      throw new Error(`Failed to delete address: ${error.message}`);
    }
  },
};
