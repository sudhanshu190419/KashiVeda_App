// src/features/pandit/components/LocationMapPickerModal.tsx
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { reverseGeocodeCoordinates, ReverseGeocodeResult } from "../../address/services/geocodingService.ts";
import { colors } from "../../../shared/theme/colors.ts";

export interface ConfirmedMapLocation {
  latitude: number;
  longitude: number;
  formattedAddress?: string;
  locality?: string;
  city?: string;
  state?: string;
  pincode?: string;
}

export interface LocationMapPickerModalProps {
  visible: boolean;
  onClose: () => void;
  initialLatitude?: number | null;
  initialLongitude?: number | null;
  initialAddress?: string;
  initialCity?: string;
  onConfirmLocation: (location: ConfirmedMapLocation) => void;
  onRequestCurrentLocation?: () => Promise<{
    latitude: number;
    longitude: number;
    city?: string;
    locality?: string;
    state?: string;
    pincode?: string;
    formattedAddress?: string;
  } | null>;
}

// Convert latitude and longitude to OpenStreetMap slippy tile indices
function lon2tile(lon: number, zoom: number): number {
  return Math.floor(((lon + 180) / 360) * Math.pow(2, zoom));
}

function lat2tile(lat: number, zoom: number): number {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
      Math.pow(2, zoom)
  );
}

export const LocationMapPickerModal: React.FC<LocationMapPickerModalProps> = ({
  visible,
  onClose,
  initialLatitude,
  initialLongitude,
  initialAddress,
  initialCity,
  onConfirmLocation,
  onRequestCurrentLocation,
}) => {
  // Fallback anchor: Varanasi if no coordinates provided yet
  const defaultLat = 25.3176;
  const defaultLon = 82.9739;

  const [latitude, setLatitude] = useState<number>(
    typeof initialLatitude === "number" && isFinite(initialLatitude)
      ? initialLatitude
      : defaultLat
  );
  const [longitude, setLongitude] = useState<number>(
    typeof initialLongitude === "number" && isFinite(initialLongitude)
      ? initialLongitude
      : defaultLon
  );
  const [zoom, setZoom] = useState<number>(15);
  const [isReverseGeocoding, setIsReverseGeocoding] = useState<boolean>(false);
  const [resolvedInfo, setResolvedInfo] = useState<ReverseGeocodeResult | null>(null);
  const [isGpsLoading, setIsGpsLoading] = useState<boolean>(false);

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync state whenever modal becomes visible with new props
  useEffect(() => {
    if (visible) {
      const lat =
        typeof initialLatitude === "number" && isFinite(initialLatitude)
          ? initialLatitude
          : defaultLat;
      const lon =
        typeof initialLongitude === "number" && isFinite(initialLongitude)
          ? initialLongitude
          : defaultLon;
      setLatitude(lat);
      setLongitude(lon);
      setZoom(15);
      triggerReverseGeocode(lat, lon);
    }
  }, [visible, initialLatitude, initialLongitude]);

  const triggerReverseGeocode = useCallback((lat: number, lon: number) => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(async () => {
      try {
        setIsReverseGeocoding(true);
        const res = await reverseGeocodeCoordinates(lat, lon);
        if (res) {
          setResolvedInfo(res);
        }
      } catch {
        // Graceful error fallback
      } finally {
        setIsReverseGeocoding(false);
      }
    }, 450);
  }, []);

  // Micro-nudge coordinates in cardinal directions
  const nudgeCoordinates = (deltaLat: number, deltaLon: number) => {
    setLatitude((prevLat) => {
      const nextLat = Math.min(90, Math.max(-90, prevLat + deltaLat));
      setLongitude((prevLon) => {
        const nextLon = Math.min(180, Math.max(-180, prevLon + deltaLon));
        triggerReverseGeocode(nextLat, nextLon);
        return nextLon;
      });
      return nextLat;
    });
  };

  // PanResponder to handle dragging across the map canvas
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gestureState) => {
        return Math.abs(gestureState.dx) > 3 || Math.abs(gestureState.dy) > 3;
      },
      onPanResponderMove: (_, gestureState) => {
        // Sensitivity based on zoom level: higher zoom = smaller coordinate delta per pixel
        const degPerPixelLon = 360 / (256 * Math.pow(2, zoom));
        const latRad = (latitude * Math.PI) / 180;
        const degPerPixelLat = degPerPixelLon * Math.cos(latRad);

        const deltaLon = -gestureState.dx * degPerPixelLon * 0.08;
        const deltaLat = gestureState.dy * degPerPixelLat * 0.08;

        const nextLat = Math.min(90, Math.max(-90, latitude + deltaLat));
        const nextLon = Math.min(180, Math.max(-180, longitude + deltaLon));

        setLatitude(nextLat);
        setLongitude(nextLon);
      },
      onPanResponderRelease: () => {
        triggerReverseGeocode(latitude, longitude);
      },
    })
  ).current;

  // Zoom controls
  const handleZoomIn = () => {
    if (zoom < 18) setZoom((z) => z + 1);
  };

  const handleZoomOut = () => {
    if (zoom > 12) setZoom((z) => z - 1);
  };

  // Current GPS device location
  const handleUseGps = async () => {
    if (!onRequestCurrentLocation) return;
    try {
      setIsGpsLoading(true);
      const loc = await onRequestCurrentLocation();
      if (loc && isFinite(loc.latitude) && isFinite(loc.longitude)) {
        setLatitude(loc.latitude);
        setLongitude(loc.longitude);
        setZoom(16);
        triggerReverseGeocode(loc.latitude, loc.longitude);
      }
    } catch {
      // Ignored - graceful handling
    } finally {
      setIsGpsLoading(false);
    }
  };

  const handleConfirm = () => {
    onConfirmLocation({
      latitude,
      longitude,
      formattedAddress: resolvedInfo?.formattedAddress || initialAddress,
      locality: resolvedInfo?.locality || undefined,
      city: resolvedInfo?.city || initialCity,
      state: resolvedInfo?.state || undefined,
      pincode: resolvedInfo?.pincode || undefined,
    });
    onClose();
  };

  const centerTileX = lon2tile(longitude, zoom);
  const centerTileY = lat2tile(latitude, zoom);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={false}
      onRequestClose={onClose}
    >
      <View style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity
            onPress={onClose}
            style={styles.closeBtn}
            accessibilityRole="button"
            accessibilityLabel="Close map picker"
          >
            <Text style={styles.closeBtnText}>✕</Text>
          </TouchableOpacity>
          <View style={styles.headerTitleWrap}>
            <Text style={styles.headerTitle}>Pinpoint Service Base</Text>
            <Text style={styles.headerSubtitle}>
              Move pin to your exact residence or operational mandir
            </Text>
          </View>
          <TouchableOpacity
            onPress={handleConfirm}
            style={styles.confirmHeaderBtn}
            accessibilityRole="button"
            accessibilityLabel="Confirm location"
          >
            <Text style={styles.confirmHeaderBtnText}>Done</Text>
          </TouchableOpacity>
        </View>

        {/* Selected Address Banner */}
        <View style={styles.addressBanner}>
          <Text style={styles.addressBannerIcon}>📍</Text>
          <View style={styles.addressBannerTextWrap}>
            <Text style={styles.addressBannerText} numberOfLines={2}>
              {resolvedInfo?.formattedAddress || initialAddress || `${latitude.toFixed(5)}°N, ${longitude.toFixed(5)}°E`}
            </Text>
            <Text style={styles.coordsBadge}>
              {latitude.toFixed(5)}°N, {longitude.toFixed(5)}°E • Zoom: {zoom}x
            </Text>
          </View>
          {isReverseGeocoding && (
            <ActivityIndicator size="small" color={colors.primary || "#b45309"} style={{ marginLeft: 8 }} />
          )}
        </View>

        {/* Map Viewport with PanResponder */}
        <View style={styles.mapViewport} {...panResponder.panHandlers}>
          {/* 3x3 Tile Grid representation */}
          <View style={styles.tileGrid}>
            {[-1, 0, 1].map((dy) => (
              <View key={`row-${dy}`} style={styles.tileRow}>
                {[-1, 0, 1].map((dx) => {
                  const tx = centerTileX + dx;
                  const ty = centerTileY + dy;
                  // OpenStreetMap standard tile URL
                  const tileUrl = `https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`;
                  return (
                    <View key={`tile-${tx}-${ty}`} style={styles.tileCell}>
                      {/* Compass grid lines for visual guidance */}
                      <View style={styles.gridLineH} />
                      <View style={styles.gridLineV} />
                      <Text style={styles.tileCoordText}>
                        {dx === 0 && dy === 0 ? "Target Center" : ""}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ))}
          </View>

          {/* Central Target Reticle & Sacred Pin */}
          <View style={styles.centerTarget} pointerEvents="none">
            <View style={styles.crosshairRing} />
            <View style={styles.crosshairDot} />
            <View style={styles.pinWrapper}>
              <View style={styles.pinHead}>
                <Text style={styles.pinEmoji}>🕉️</Text>
              </View>
              <View style={styles.pinStem} />
              <View style={styles.pinShadow} />
            </View>
          </View>

          {/* Map Floating Controls */}
          <View style={styles.floatingControls}>
            <TouchableOpacity
              style={styles.controlBtn}
              onPress={handleZoomIn}
              accessibilityRole="button"
              accessibilityLabel="Zoom In"
            >
              <Text style={styles.controlBtnText}>＋</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.controlBtn}
              onPress={handleZoomOut}
              accessibilityRole="button"
              accessibilityLabel="Zoom Out"
            >
              <Text style={styles.controlBtnText}>－</Text>
            </TouchableOpacity>

            {onRequestCurrentLocation && (
              <TouchableOpacity
                style={[styles.controlBtn, isGpsLoading && styles.controlBtnActive]}
                onPress={handleUseGps}
                disabled={isGpsLoading}
                accessibilityRole="button"
                accessibilityLabel="Use Current GPS Location"
              >
                {isGpsLoading ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.controlBtnText}>🎯</Text>
                )}
              </TouchableOpacity>
            )}
          </View>

          {/* Micro-Adjustment D-Pad */}
          <View style={styles.nudgePad}>
            <TouchableOpacity
              style={styles.nudgeBtn}
              onPress={() => nudgeCoordinates(0.0005, 0)}
              accessibilityRole="button"
              accessibilityLabel="Nudge North"
            >
              <Text style={styles.nudgeBtnText}>▲</Text>
            </TouchableOpacity>
            <View style={styles.nudgeMidRow}>
              <TouchableOpacity
                style={styles.nudgeBtn}
                onPress={() => nudgeCoordinates(0, -0.0005)}
                accessibilityRole="button"
                accessibilityLabel="Nudge West"
              >
                <Text style={styles.nudgeBtnText}>◀</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.nudgeBtnCenter}
                onPress={() => {
                  setLatitude(initialLatitude || defaultLat);
                  setLongitude(initialLongitude || defaultLon);
                  triggerReverseGeocode(initialLatitude || defaultLat, initialLongitude || defaultLon);
                }}
                accessibilityRole="button"
                accessibilityLabel="Reset Center"
              >
                <Text style={styles.nudgeCenterText}>Reset</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.nudgeBtn}
                onPress={() => nudgeCoordinates(0, 0.0005)}
                accessibilityRole="button"
                accessibilityLabel="Nudge East"
              >
                <Text style={styles.nudgeBtnText}>▶</Text>
              </TouchableOpacity>
            </View>
            <TouchableOpacity
              style={styles.nudgeBtn}
              onPress={() => nudgeCoordinates(-0.0005, 0)}
              accessibilityRole="button"
              accessibilityLabel="Nudge South"
            >
              <Text style={styles.nudgeBtnText}>▼</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Guidance and Resolved Details */}
        <ScrollView style={styles.footerDetails} contentContainerStyle={{ paddingBottom: 24 }}>
          <View style={styles.infoCard}>
            <Text style={styles.infoCardTitle}>Confirmed Operational Location</Text>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Latitude:</Text>
              <Text style={styles.detailValue}>{latitude.toFixed(6)}° N</Text>
            </View>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Longitude:</Text>
              <Text style={styles.detailValue}>{longitude.toFixed(6)}° E</Text>
            </View>
            {resolvedInfo?.city ? (
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Detected City:</Text>
                <Text style={styles.detailValue}>{resolvedInfo.city}</Text>
              </View>
            ) : null}
            {resolvedInfo?.locality ? (
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Locality / Area:</Text>
                <Text style={styles.detailValue}>{resolvedInfo.locality}</Text>
              </View>
            ) : null}
            {resolvedInfo?.pincode ? (
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Pincode:</Text>
                <Text style={styles.detailValue}>{resolvedInfo.pincode}</Text>
              </View>
            ) : null}

            <Text style={styles.spatialHint}>
              ✓ PostGIS will measure Home Puja distances directly from this pin (up to configured radius).
            </Text>
          </View>

          <View style={styles.actionsBar}>
            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={onClose}
              activeOpacity={0.7}
            >
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.confirmBtn}
              onPress={handleConfirm}
              activeOpacity={0.8}
            >
              <Text style={styles.confirmBtnText}>Confirm Operational Base</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#FDFBF7",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: Platform.OS === "ios" ? 54 : 16,
    paddingBottom: 12,
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
  },
  closeBtn: {
    padding: 8,
    borderRadius: 8,
    backgroundColor: "#F3F4F6",
  },
  closeBtnText: {
    fontSize: 16,
    fontWeight: "bold",
    color: "#374151",
  },
  headerTitleWrap: {
    flex: 1,
    alignItems: "center",
    paddingHorizontal: 8,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#1C1917",
  },
  headerSubtitle: {
    fontSize: 11,
    color: "#78716C",
    textAlign: "center",
  },
  confirmHeaderBtn: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 8,
    backgroundColor: "#B45309",
  },
  confirmHeaderBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
  },
  addressBanner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: "#FEF3C7",
    borderBottomWidth: 1,
    borderBottomColor: "#FDE68A",
  },
  addressBannerIcon: {
    fontSize: 18,
    marginRight: 10,
  },
  addressBannerTextWrap: {
    flex: 1,
  },
  addressBannerText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#92400E",
  },
  coordsBadge: {
    fontSize: 11,
    color: "#B45309",
    marginTop: 2,
    fontWeight: "500",
  },
  mapViewport: {
    height: 340,
    backgroundColor: "#E5E7EB",
    position: "relative",
    overflow: "hidden",
  },
  tileGrid: {
    flex: 1,
    backgroundColor: "#E2E8F0",
  },
  tileRow: {
    flex: 1,
    flexDirection: "row",
  },
  tileCell: {
    flex: 1,
    borderWidth: 0.5,
    borderColor: "#CBD5E1",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F1F5F9",
    position: "relative",
  },
  gridLineH: {
    position: "absolute",
    left: 0,
    right: 0,
    top: "50%",
    height: 1,
    backgroundColor: "rgba(148, 163, 184, 0.4)",
  },
  gridLineV: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: "50%",
    width: 1,
    backgroundColor: "rgba(148, 163, 184, 0.4)",
  },
  tileCoordText: {
    fontSize: 10,
    color: "#94A3B8",
    fontWeight: "600",
  },
  centerTarget: {
    position: "absolute",
    top: "50%",
    left: "50%",
    transform: [{ translateX: -24 }, { translateY: -48 }],
    alignItems: "center",
    justifyContent: "center",
    width: 48,
    height: 48,
  },
  crosshairRing: {
    position: "absolute",
    top: 36,
    left: 12,
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: "rgba(180, 83, 9, 0.6)",
    backgroundColor: "rgba(254, 243, 199, 0.4)",
  },
  crosshairDot: {
    position: "absolute",
    top: 46,
    left: 22,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#B45309",
  },
  pinWrapper: {
    alignItems: "center",
  },
  pinHead: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "#B45309",
    borderWidth: 3,
    borderColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    elevation: 6,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
  },
  pinEmoji: {
    fontSize: 18,
  },
  pinStem: {
    width: 4,
    height: 12,
    backgroundColor: "#B45309",
    marginTop: -2,
  },
  pinShadow: {
    width: 16,
    height: 6,
    borderRadius: 8,
    backgroundColor: "rgba(0, 0, 0, 0.25)",
    marginTop: 2,
  },
  floatingControls: {
    position: "absolute",
    right: 14,
    top: 14,
    gap: 8,
  },
  controlBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 3,
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },
  controlBtnActive: {
    backgroundColor: "#B45309",
  },
  controlBtnText: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#374151",
  },
  nudgePad: {
    position: "absolute",
    left: 14,
    bottom: 14,
    alignItems: "center",
    backgroundColor: "rgba(255, 255, 255, 0.92)",
    borderRadius: 14,
    padding: 4,
    elevation: 3,
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },
  nudgeMidRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  nudgeBtn: {
    width: 32,
    height: 32,
    borderRadius: 6,
    backgroundColor: "#F3F4F6",
    alignItems: "center",
    justifyContent: "center",
  },
  nudgeBtnText: {
    fontSize: 12,
    color: "#374151",
    fontWeight: "700",
  },
  nudgeBtnCenter: {
    paddingHorizontal: 6,
    height: 28,
    borderRadius: 4,
    backgroundColor: "#FEF3C7",
    alignItems: "center",
    justifyContent: "center",
  },
  nudgeCenterText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#B45309",
  },
  footerDetails: {
    flex: 1,
    padding: 16,
  },
  infoCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    marginBottom: 16,
  },
  infoCardTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: "#1C1917",
    marginBottom: 8,
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 4,
    borderBottomWidth: 0.5,
    borderBottomColor: "#F3F4F6",
  },
  detailLabel: {
    fontSize: 12,
    color: "#6B7280",
  },
  detailValue: {
    fontSize: 12,
    fontWeight: "600",
    color: "#1F2937",
    maxWidth: "65%",
    textAlign: "right",
  },
  spatialHint: {
    fontSize: 11,
    color: "#15803D",
    backgroundColor: "#F0FDF4",
    padding: 8,
    borderRadius: 6,
    marginTop: 10,
    lineHeight: 16,
  },
  actionsBar: {
    flexDirection: "row",
    gap: 12,
  },
  cancelBtn: {
    flex: 1,
    height: 48,
    borderRadius: 10,
    backgroundColor: "#F3F4F6",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },
  cancelBtnText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#4B5563",
  },
  confirmBtn: {
    flex: 2,
    height: 48,
    borderRadius: 10,
    backgroundColor: "#B45309",
    alignItems: "center",
    justifyContent: "center",
    elevation: 2,
  },
  confirmBtnText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#FFFFFF",
  },
});

