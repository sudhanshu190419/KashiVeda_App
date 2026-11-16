// __tests__/saved_address_deduplication_and_ui.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import {
  addressService,
  calculateHaversineDistanceMeters,
  isGenericHomeLabel,
  isSamePhysicalLocation,
  _resetAddressServiceQueueForTesting,
} from "../src/features/address/services/addressService.ts";
import { LocationSelectorModal } from "../src/features/address/components/LocationSelectorModal.tsx";
import { CustomerAddress } from "../src/features/booking/types/booking.types.ts";
import { supabase } from "../src/infrastructure/supabase/client.ts";

// Mock Supabase with an in-memory customer_addresses database
let mockAddressDb: CustomerAddress[] = [];
const mockUserId = "test-user-uuid-1234";

jest.mock("../src/infrastructure/supabase/client.ts", () => {
  return {
    supabase: {
      auth: {
        getUser: jest.fn(() =>
          Promise.resolve({
            data: { user: { id: "test-user-uuid-1234" } },
            error: null,
          })
        ),
      },
      from: jest.fn((table: string) => {
        if (table !== "customer_addresses") {
          throw new Error(`Unexpected table: ${table}`);
        }

        let pendingFilterCustomerId: string | null = null;
        let pendingFilterIsDefault: boolean | null = null;
        let pendingFilterId: string | null = null;
        let pendingNeqId: string | null = null;
        let isSingleRequested = false;

        const queryBuilder: any = {
          select: jest.fn((_columns?: string) => {
            return queryBuilder;
          }),
          eq: jest.fn((col: string, val: any) => {
            if (col === "customer_id") pendingFilterCustomerId = val;
            if (col === "is_default") pendingFilterIsDefault = val;
            if (col === "id") pendingFilterId = val;
            return queryBuilder;
          }),
          neq: jest.fn((col: string, val: any) => {
            if (col === "id") pendingNeqId = val;
            return queryBuilder;
          }),
          order: jest.fn(() => queryBuilder),
          single: jest.fn(() => {
            isSingleRequested = true;
            return queryBuilder;
          }),
          then: (resolve: any) => {
            let result = [...mockAddressDb];
            if (pendingFilterCustomerId) {
              result = result.filter((a) => a.customer_id === pendingFilterCustomerId);
            }
            if (pendingFilterIsDefault !== null) {
              result = result.filter((a) => a.is_default === pendingFilterIsDefault);
            }
            if (pendingFilterId) {
              result = result.filter((a) => a.id === pendingFilterId);
            }
            if (pendingNeqId) {
              result = result.filter((a) => a.id !== pendingNeqId);
            }
            const payload = isSingleRequested ? (result[0] || null) : result;
            return Promise.resolve({ data: payload, error: null }).then(resolve);
          },
          insert: jest.fn((row: any) => {
            const newRecord: CustomerAddress = {
              id: `addr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              customer_id: row.customer_id,
              label: row.label,
              address_line1: row.address_line1,
              address_line2: row.address_line2 || null,
              city: row.city,
              state: row.state || null,
              pincode: row.pincode || null,
              latitude: row.latitude,
              longitude: row.longitude,
              is_default: row.is_default || false,
              created_at: new Date().toISOString(),
            };
            mockAddressDb.push(newRecord);
            return {
              select: () => ({
                single: () => Promise.resolve({ data: newRecord, error: null }),
              }),
            };
          }),
          update: jest.fn((updates: any) => {
            const updateBuilder: any = {
              eq: (col: string, val: any) => {
                if (col === "customer_id") pendingFilterCustomerId = val;
                if (col === "is_default") pendingFilterIsDefault = val;
                if (col === "id") pendingFilterId = val;
                return updateBuilder;
              },
              neq: (col: string, val: any) => {
                if (col === "id") pendingNeqId = val;
                return updateBuilder;
              },
              select: () => ({
                single: () => {
                  const target = mockAddressDb.find((a) => a.id === pendingFilterId);
                  return Promise.resolve({ data: target, error: null });
                },
              }),
              then: (resolve: any) => {
                mockAddressDb.forEach((a, idx) => {
                  let match = true;
                  if (pendingFilterCustomerId && a.customer_id !== pendingFilterCustomerId) match = false;
                  if (pendingFilterIsDefault !== null && a.is_default !== pendingFilterIsDefault) match = false;
                  if (pendingFilterId && a.id !== pendingFilterId) match = false;
                  if (pendingNeqId && a.id === pendingNeqId) match = false;

                  if (match) {
                    mockAddressDb[idx] = { ...a, ...updates };
                  }
                });
                return Promise.resolve({ data: null, error: null }).then(resolve);
              },
            };
            return updateBuilder;
          }),
          delete: jest.fn(() => {
            const deleteBuilder: any = {
              eq: (col: string, val: any) => {
                if (col === "id") pendingFilterId = val;
                if (col === "customer_id") pendingFilterCustomerId = val;
                return deleteBuilder;
              },
              then: (resolve: any) => {
                mockAddressDb = mockAddressDb.filter((a) => a.id !== pendingFilterId);
                return Promise.resolve({ data: null, error: null }).then(resolve);
              },
            };
            return deleteBuilder;
          }),
        };

        return queryBuilder;
      }),
    },
  };
});

describe("KashiVeda Saved Address Deduplication & UI Fix Suite", () => {
  beforeEach(() => {
    mockAddressDb = [];
    _resetAddressServiceQueueForTesting();
    jest.clearAllMocks();
  });

  // ==========================================================================
  // SECTION 1: Spatial & Text Address Identity Logic
  // ==========================================================================
  describe("1. Spatial and Text Matching (isSamePhysicalLocation)", () => {
    it("identifies identical coordinates as the same physical location", () => {
      const a = { latitude: 28.6139, longitude: 77.209, city: "Delhi", address_line1: "Connaught Place" };
      const b = { latitude: 28.6139, longitude: 77.209, city: "Delhi", address_line1: "Connaught Place" };
      expect(isSamePhysicalLocation(a, b)).toBe(true);
    });

    it("identifies minor GPS variations within 50 meters as the same physical location", () => {
      // ~11 meters shift in latitude
      const a = { latitude: 28.61390, longitude: 77.2090, city: "Delhi", address_line1: "House 10" };
      const b = { latitude: 28.61400, longitude: 77.2090, city: "Delhi", address_line1: "House 10" };
      const dist = calculateHaversineDistanceMeters(a.latitude, a.longitude, b.latitude, b.longitude);
      expect(dist).toBeLessThan(50);
      expect(isSamePhysicalLocation(a, b)).toBe(true);
    });

    it("identifies minor GPS variations within 150 meters with matching city as same location", () => {
      // ~111 meters shift in latitude
      const a = { latitude: 25.3176, longitude: 82.9739, city: "Varanasi", pincode: "221001" };
      const b = { latitude: 25.3186, longitude: 82.9739, city: "Varanasi", pincode: "221001" };
      const dist = calculateHaversineDistanceMeters(a.latitude, a.longitude, b.latitude, b.longitude);
      expect(dist).toBeGreaterThan(50);
      expect(dist).toBeLessThan(150);
      expect(isSamePhysicalLocation(a, b)).toBe(true);
    });

    it("distinguishes genuinely different locations in different cities", () => {
      const varanasi = { latitude: 25.3176, longitude: 82.9739, city: "Varanasi" };
      const delhi = { latitude: 28.6139, longitude: 77.2090, city: "Delhi" };
      expect(isSamePhysicalLocation(varanasi, delhi)).toBe(false);
    });

    it("distinguishes different locations in the same city (> 200m apart)", () => {
      const connaughtPlace = { latitude: 28.6315, longitude: 77.2167, city: "Delhi", address_line1: "CP" };
      const saket = { latitude: 28.5245, longitude: 77.2066, city: "Delhi", address_line1: "Saket Mall" };
      expect(isSamePhysicalLocation(connaughtPlace, saket)).toBe(false);
    });

    it("matches manual addresses by normalized text when coordinates are null", () => {
      const a = { latitude: null, longitude: null, address_line1: "B-12, Saket Nagar", city: "Varanasi", pincode: "221005" };
      const b = { latitude: null, longitude: null, address_line1: "b-12,  saket nagar.", city: "Varanasi", pincode: "221005" };
      expect(isSamePhysicalLocation(a, b)).toBe(true);
    });
  });

  // ==========================================================================
  // SECTION 2: Sequential & Concurrent Deduplication (Issue 2)
  // ==========================================================================
  describe("2. Duplicate Address Prevention (Issue 2)", () => {
    it("saving the same location 7 times sequentially creates EXACTLY 1 database record", async () => {
      const loc = {
        label: "Home",
        address_line1: "Hshshjs",
        city: "Varanasi",
        pincode: "221001",
        latitude: 25.3176,
        longitude: 82.9739,
        is_default: true,
      };

      for (let i = 0; i < 7; i++) {
        // Minor GPS drift between attempts (1-5 meters)
        const driftedLat = 25.3176 + (i * 0.00001);
        const driftedLon = 82.9739 + (i * 0.00001);
        await addressService.saveAddress({
          ...loc,
          latitude: driftedLat,
          longitude: driftedLon,
        });
      }

      // Must be exactly 1 record in database, NOT 7!
      expect(mockAddressDb.length).toBe(1);
      expect(mockAddressDb[0].address_line1).toBe("Hshshjs");
      expect(mockAddressDb[0].city).toBe("Varanasi");
      expect(mockAddressDb[0].is_default).toBe(true);
    });

    it("saving the same location concurrently results in EXACTLY 1 database record", async () => {
      const loc = {
        label: "Home",
        address_line1: "C 319, Preet Vihar",
        city: "Delhi",
        pincode: "110092",
        latitude: 28.6358,
        longitude: 77.2947,
        is_default: true,
      };

      // 5 concurrent calls at the exact same instant
      const promises = [
        addressService.saveAddress({ ...loc }),
        addressService.saveAddress({ ...loc, latitude: 28.63581 }),
        addressService.saveAddress({ ...loc, latitude: 28.63582 }),
        addressService.saveAddress({ ...loc, latitude: 28.63580 }),
        addressService.saveAddress({ ...loc, latitude: 28.63579 }),
      ];

      const results = await Promise.all(promises);

      // All callers get a valid CustomerAddress with the same ID
      expect(results.length).toBe(5);
      const firstId = results[0].id;
      for (const res of results) {
        expect(res.id).toBe(firstId);
      }

      // Exactly 1 database record persisted
      expect(mockAddressDb.length).toBe(1);
      expect(mockAddressDb[0].is_default).toBe(true);
    });

    it("saving a genuinely different location creates one additional record and updates default", async () => {
      // 1. Save Varanasi
      const varanasi = await addressService.saveAddress({
        label: "Home",
        address_line1: "Assi Ghat",
        city: "Varanasi",
        pincode: "221005",
        latitude: 25.2974,
        longitude: 83.0064,
        is_default: true,
      });

      expect(mockAddressDb.length).toBe(1);
      expect(mockAddressDb[0].id).toBe(varanasi.id);
      expect(mockAddressDb[0].is_default).toBe(true);

      // 2. Save Delhi (genuinely different location)
      const delhi = await addressService.saveAddress({
        label: "Home",
        address_line1: "Connaught Place",
        city: "Delhi",
        pincode: "110001",
        latitude: 28.6315,
        longitude: 77.2167,
        is_default: true,
      });

      // Total records must now be 2
      expect(mockAddressDb.length).toBe(2);
      // Varanasi must now be is_default = false
      const varanasiInDb = mockAddressDb.find((a) => a.id === varanasi.id);
      expect(varanasiInDb?.is_default).toBe(false);
      // Delhi must be is_default = true
      const delhiInDb = mockAddressDb.find((a) => a.id === delhi.id);
      expect(delhiInDb?.is_default).toBe(true);

      // Exactly ONE address is default
      const defaultAddresses = mockAddressDb.filter((a) => a.is_default);
      expect(defaultAddresses.length).toBe(1);
    });

    it("switching default back to existing location updates default without creating a third record", async () => {
      // 1. Initial 2 addresses
      const addr1 = await addressService.saveAddress({
        label: "Home",
        address_line1: "Assi Ghat",
        city: "Varanasi",
        pincode: "221005",
        latitude: 25.2974,
        longitude: 83.0064,
        is_default: true,
      });

      const addr2 = await addressService.saveAddress({
        label: "Home",
        address_line1: "Connaught Place",
        city: "Delhi",
        pincode: "110001",
        latitude: 28.6315,
        longitude: 77.2167,
        is_default: true,
      });

      expect(mockAddressDb.length).toBe(2);
      expect(mockAddressDb.find((a) => a.id === addr1.id)?.is_default).toBe(false);
      expect(mockAddressDb.find((a) => a.id === addr2.id)?.is_default).toBe(true);

      // 3. User visits Varanasi again and saves current location
      const switchedBack = await addressService.saveAddress({
        label: "Home",
        address_line1: "Assi Ghat",
        city: "Varanasi",
        pincode: "221005",
        latitude: 25.29741, // ~1 meter variation
        longitude: 83.00641,
        is_default: true,
      });

      // Must NOT create a 3rd record
      expect(mockAddressDb.length).toBe(2);
      expect(switchedBack.id).toBe(addr1.id);
      expect(switchedBack.is_default).toBe(true);

      // In DB: addr1 is default, addr2 is not
      expect(mockAddressDb.find((a) => a.id === addr1.id)?.is_default).toBe(true);
      expect(mockAddressDb.find((a) => a.id === addr2.id)?.is_default).toBe(false);

      const defaultCount = mockAddressDb.filter((a) => a.is_default).length;
      expect(defaultCount).toBe(1);
    });
  });

  // ==========================================================================
  // SECTION 3: Saved Address UI (Issue 1)
  // ==========================================================================
  describe("3. Saved Address UI Rendering (Issue 1)", () => {
    it("isGenericHomeLabel correctly identifies generic Home labels", () => {
      expect(isGenericHomeLabel("Home")).toBe(true);
      expect(isGenericHomeLabel("home")).toBe(true);
      expect(isGenericHomeLabel(" घर ")).toBe(true);
      expect(isGenericHomeLabel(null)).toBe(true);
      expect(isGenericHomeLabel("")).toBe(true);
      expect(isGenericHomeLabel("Office")).toBe(false);
      expect(isGenericHomeLabel("Temple")).toBe(false);
      expect(isGenericHomeLabel("Parents")).toBe(false);
    });

    it("LocationSelectorModal does NOT render the generic 'Home' heading above saved addresses", async () => {
      const mockSavedAddresses: CustomerAddress[] = [
        {
          id: "addr-1",
          customer_id: mockUserId,
          label: "Home",
          address_line1: "Hshshjs",
          city: "Varanasi",
          pincode: "221001",
          latitude: 25.3176,
          longitude: 82.9739,
          is_default: true,
          created_at: new Date().toISOString(),
        },
        {
          id: "addr-2",
          customer_id: mockUserId,
          label: "Home",
          address_line1: "C 319",
          city: "Delhi",
          pincode: "110094",
          latitude: 28.6139,
          longitude: 77.209,
          is_default: false,
          created_at: new Date().toISOString(),
        },
      ];

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(
          <LocationSelectorModal
            visible={true}
            onClose={jest.fn()}
            savedAddresses={mockSavedAddresses}
            currentAddress={mockSavedAddresses[0]}
            onSelectAddress={jest.fn()}
            onRequestCurrentLocation={jest.fn()}
            onConfirmDetectedLocation={jest.fn()}
            onSaveManualAddress={jest.fn()}
          />
        );
      });

      const json = JSON.stringify(renderer!.toJSON());

      // Should render the addresses prominently without generic "Home" heading
      expect(json).toContain("Hshshjs");
      expect(json).toContain("Varanasi");
      expect(json).toContain("221001");
      expect(json).toContain("C 319");
      expect(json).toContain("Delhi");
      expect(json).toContain("110094");
      // Generic "Home" string must NOT appear as a heading in the rendered tree
      expect(json).not.toContain('"Home"');
    });

    it("LocationSelectorModal preserves custom labels (e.g. Office, Temple) as headings", async () => {
      const mockSavedAddresses: CustomerAddress[] = [
        {
          id: "addr-custom-1",
          customer_id: mockUserId,
          label: "Office",
          address_line1: "Tower B, Cyber City",
          city: "Gurugram",
          pincode: "122002",
          latitude: 28.4986,
          longitude: 77.0878,
          is_default: true,
          created_at: new Date().toISOString(),
        },
      ];

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(
          <LocationSelectorModal
            visible={true}
            onClose={jest.fn()}
            savedAddresses={mockSavedAddresses}
            currentAddress={mockSavedAddresses[0]}
            onSelectAddress={jest.fn()}
            onRequestCurrentLocation={jest.fn()}
            onConfirmDetectedLocation={jest.fn()}
            onSaveManualAddress={jest.fn()}
          />
        );
      });

      const json = JSON.stringify(renderer!.toJSON());

      // Meaningful custom label "Office" MUST be preserved
      expect(json).toContain("Office");
      expect(json).toContain("Tower B, Cyber City");
      expect(json).toContain("Gurugram");
    });

    it("preserves selection radio buttons and handles selection callback", async () => {
      const onSelectAddressMock = jest.fn();
      const onCloseMock = jest.fn();

      const mockSavedAddresses: CustomerAddress[] = [
        {
          id: "addr-1",
          customer_id: mockUserId,
          label: "Home",
          address_line1: "Hshshjs",
          city: "Varanasi",
          pincode: "221001",
          latitude: 25.3176,
          longitude: 82.9739,
          is_default: true,
          created_at: new Date().toISOString(),
        },
      ];

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(
          <LocationSelectorModal
            visible={true}
            onClose={onCloseMock}
            savedAddresses={mockSavedAddresses}
            currentAddress={mockSavedAddresses[0]}
            onSelectAddress={onSelectAddressMock}
            onRequestCurrentLocation={jest.fn()}
            onConfirmDetectedLocation={jest.fn()}
            onSaveManualAddress={jest.fn()}
          />
        );
      });

      const addrItem = renderer!.root.findByProps({ testID: "saved-address-addr-1" });
      await act(async () => {
        addrItem.props.onPress();
      });

      expect(onSelectAddressMock).toHaveBeenCalledWith(mockSavedAddresses[0]);
      expect(onCloseMock).toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // SECTION 4: Confirmation Workflow & In-Flight Guards
  // ==========================================================================
  describe("4. Current-Location Confirmation & Persistence Workflow", () => {
    it("fetching current location and previewing detected address performs ZERO database inserts", async () => {
      const mockDetected = {
        latitude: 28.6139,
        longitude: 77.209,
        city: "Delhi",
        locality: "Connaught Place",
        formattedAddress: "Connaught Place, Delhi",
        accuracy: 10,
        isApproximate: false,
        locationSource: "fused_gps" as const,
        positionTimestamp: Date.now(),
      };

      const onRequestCurrentLocationMock = jest.fn(() => Promise.resolve(mockDetected));
      const onConfirmDetectedLocationMock = jest.fn();

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(
          <LocationSelectorModal
            visible={true}
            onClose={jest.fn()}
            savedAddresses={[]}
            currentAddress={null}
            onSelectAddress={jest.fn()}
            onRequestCurrentLocation={onRequestCurrentLocationMock}
            onConfirmDetectedLocation={onConfirmDetectedLocationMock}
            onSaveManualAddress={jest.fn()}
          />
        );
      });

      // 1. User taps Use Current Location
      const useLocationBtn = renderer!.root.findByProps({ testID: "use-current-location-btn" });
      await act(async () => {
        await useLocationBtn.props.onPress();
      });

      expect(onRequestCurrentLocationMock).toHaveBeenCalledTimes(1);
      // Mode transitioned to confirm-detected, previewing address
      expect(onConfirmDetectedLocationMock).not.toHaveBeenCalled();
      // Zero database operations
      expect(mockAddressDb.length).toBe(0);
    });

    it("tapping Confirm & Set Default performs exactly ONE persistence operation and blocks rapid double taps", async () => {
      const mockDetected = {
        latitude: 28.6139,
        longitude: 77.209,
        city: "Delhi",
        locality: "Connaught Place",
        formattedAddress: "Connaught Place, Delhi",
        accuracy: 10,
        isApproximate: false,
        locationSource: "fused_gps" as const,
        positionTimestamp: Date.now(),
      };

      let resolveConfirm: any;
      const onConfirmDetectedLocationMock = jest.fn(() => {
        return new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        });
      });

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(
          <LocationSelectorModal
            visible={true}
            onClose={jest.fn()}
            savedAddresses={[]}
            currentAddress={null}
            onSelectAddress={jest.fn()}
            onRequestCurrentLocation={jest.fn(() => Promise.resolve(mockDetected))}
            onConfirmDetectedLocation={onConfirmDetectedLocationMock}
            onSaveManualAddress={jest.fn()}
          />
        );
      });

      // Transition to confirm-detected
      const useLocationBtn = renderer!.root.findByProps({ testID: "use-current-location-btn" });
      await act(async () => {
        await useLocationBtn.props.onPress();
      });

      // Find confirm button in confirm-detected mode
      const confirmBtn = renderer!.root.findByProps({ label: "Confirm & Set Default" });
      expect(confirmBtn).toBeDefined();

      // Rapidly trigger confirm multiple times while in-flight
      act(() => {
        confirmBtn.props.onPress();
        confirmBtn.props.onPress(); // Rapid second tap
      });

      // Verify onConfirmDetectedLocation called ONLY ONCE
      expect(onConfirmDetectedLocationMock).toHaveBeenCalledTimes(1);

      // Finish persistence
      await act(async () => {
        resolveConfirm();
      });
    });

    it("retrying after a failed save creates only 1 database record upon success", async () => {
      let shouldFail = true;
      const mockSaveWithRetry = async (input: any) => {
        if (shouldFail) {
          shouldFail = false;
          throw new Error("Temporary network timeout");
        }
        return addressService.saveAddress(input);
      };

      const locInput = {
        label: "Home",
        address_line1: "Ghat Road",
        city: "Varanasi",
        latitude: 25.3176,
        longitude: 82.9739,
        is_default: true,
      };

      // First attempt fails
      await expect(mockSaveWithRetry(locInput)).rejects.toThrow("Temporary network timeout");
      expect(mockAddressDb.length).toBe(0);

      // Second attempt succeeds
      const result = await mockSaveWithRetry(locInput);
      expect(result).toBeDefined();
      expect(mockAddressDb.length).toBe(1);
    });
  });
});
