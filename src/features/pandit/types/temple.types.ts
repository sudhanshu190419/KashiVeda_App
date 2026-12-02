// src/features/pandit/types/temple.types.ts
import { ServiceMode } from "../../discovery/types/discovery.ts";

export type PanditTempleAssociationStatus = "pending" | "approved" | "rejected";

export interface PanditTempleAssociation {
  id: string;
  pandit_id: string;
  temple_id: string;
  status: PanditTempleAssociationStatus;
  is_active: boolean;
  rejection_reason?: string | null;
  reviewed_at?: string | null;
  created_at: string;
  originating_application_id?: string | null;
  staged_offerings?: Record<string, number> | null;
  temple?: {
    id: string;
    name: string;
    address?: string | null;
    city: string;
    state?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  } | null;
}

export interface RequestTempleAffiliationParams {
  templeId: string;
  stagedOfferings: Record<string, number>;
}

export interface RequestTempleAffiliationResponse {
  success: boolean;
  association_id: string;
  pandit_id: string;
  temple_id: string;
  status: string;
  is_resubmission: boolean;
  staged_offerings_count: number;
}

export interface TempleAdditionRequest {
  id: string;
  pandit_id: string;
  name: string;
  address?: string | null;
  city: string;
  state: string;
  status: PanditTempleAssociationStatus;
  rejection_reason?: string | null;
  created_temple_id?: string | null;
  created_at: string;
}

export interface RequestNewTempleParams {
  name: string;
  address?: string;
  city: string;
  state?: string;
}

export interface PanditTemplePujaOffering {
  id: string;
  pandit_id: string;
  temple_id: string;
  puja_service_id: string;
  temple_price: number;
  currency: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface PanditTempleEligiblePuja {
  id: string; // pandit_puja_services id
  pandit_id: string;
  puja_service_id: string;
  is_active: boolean;
  puja_service: {
    id: string;
    name: string;
    description: string | null;
    default_duration_minutes: number;
    is_active: boolean;
    allowed_modes: ServiceMode[];
  };
}

export interface UpsertTemplePujaOfferingParams {
  panditId: string;
  templeId: string;
  pujaServiceId: string;
  templePrice: number;
  isActive?: boolean;
}

