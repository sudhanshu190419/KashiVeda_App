// src/features/address/components/LocationSelectorModal.tsx
import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import {
  VBadge,
  VButton,
  VCard,
  VInput,
  VText,
} from "../../../shared/components/index.ts";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerAddress } from "../../booking/types/booking.types.ts";
import { DetectedLocation } from "../hooks/useCustomerLocation.ts";
import { isGenericHomeLabel } from "../services/addressService.ts";

export interface LocationSelectorModalProps {
  visible: boolean;
  onClose: () => void;
  savedAddresses: CustomerAddress[];
  currentAddress: CustomerAddress | null;
  onSelectAddress: (address: CustomerAddress) => Promise<void>;
  onRequestCurrentLocation: () => Promise<DetectedLocation | null>;
  onConfirmDetectedLocation: (detected: DetectedLocation, label: string) => Promise<CustomerAddress>;
  onSaveManualAddress: (input: {
    label: string;
    address_line1: string;
    city: string;
    state?: string;
    pincode?: string;
  }) => Promise<CustomerAddress>;
}

export const LocationSelectorModal: React.FC<LocationSelectorModalProps> = ({
  visible,
  onClose,
  savedAddresses,
  currentAddress,
  onSelectAddress,
  onRequestCurrentLocation,
  onConfirmDetectedLocation,
  onSaveManualAddress,
}) => {
  const { colors, radii, spacing } = useTheme();
  const { pick } = useLanguage();

  const [mode, setMode] = useState<"menu" | "confirm-detected" | "manual">("menu");
  const [loading, setLoading] = useState(false);
  const [detected, setDetected] = useState<DetectedLocation | null>(null);
  const isConfirmingRef = useRef(false);

  // Manual Form State
  const [flat, setFlat] = useState("");
  const [locality, setLocality] = useState("");
  const [city, setCity] = useState("");
  const [stateName, setStateName] = useState("");
  const [pincode, setPincode] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const resetModalState = () => {
    setMode("menu");
    setLoading(false);
    setDetected(null);
    setFlat("");
    setLocality("");
    setCity("");
    setStateName("");
    setPincode("");
    setFormError(null);
  };

  const handleClose = () => {
    resetModalState();
    onClose();
  };

  const handleUseCurrentLocation = async () => {
    if (typeof __DEV__ !== "undefined" && __DEV__) {
      console.log(
        "[KashiVedaLocation] [UI_USER_TAP]",
        JSON.stringify({
          tag: "KashiVedaLocation",
          timestamp: new Date().toISOString(),
          stage: "UI_USER_TAP",
          platform: Platform.OS,
          event: "User tapped Use Current Location in LocationSelectorModal",
        })
      );
    }
    setLoading(true);
    try {
      const loc = await onRequestCurrentLocation();
      if (loc) {
        if (typeof __DEV__ !== "undefined" && __DEV__) {
          console.log(
            "[KashiVedaLocation] [UI_MODAL_STATE]",
            JSON.stringify({
              tag: "KashiVedaLocation",
              timestamp: new Date().toISOString(),
              stage: "UI_MODAL_STATE",
              platform: Platform.OS,
              result: "LOCATION_RECEIVED_TRANSITIONING_TO_CONFIRM",
              city: loc.city,
            })
          );
        }
        setDetected(loc);
        setMode("confirm-detected");
      } else {
        if (typeof __DEV__ !== "undefined" && __DEV__) {
          console.log(
            "[KashiVedaLocation] [UI_MODAL_STATE]",
            JSON.stringify({
              tag: "KashiVedaLocation",
              timestamp: new Date().toISOString(),
              stage: "UI_MODAL_STATE",
              platform: Platform.OS,
              result: "NULL_LOCATION_MODAL_REMAINS_MENU",
            })
          );
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDetected = async () => {
    if (!detected || isConfirmingRef.current) return;
    isConfirmingRef.current = true;
    setLoading(true);
    try {
      await onConfirmDetectedLocation(detected, "Home");
      handleClose();
    } finally {
      setLoading(false);
      isConfirmingRef.current = false;
    }
  };

  const handleSaveManual = async () => {
    if (!flat.trim() && !locality.trim()) {
      setFormError(pick("कृपया अपना पता दर्ज करें।", "Please enter your address."));
      return;
    }
    if (!city.trim()) {
      setFormError(pick("कृपया शहर दर्ज करें।", "Please enter city."));
      return;
    }
    if (!pincode.trim() || pincode.trim().length !== 6) {
      setFormError(pick("कृपया वैध ६-अंकीय पिनकोड दर्ज करें।", "Please enter a valid 6-digit pincode."));
      return;
    }

    setLoading(true);
    setFormError(null);
    try {
      const fullAddress = flat.trim() ? `${flat.trim()}, ${locality.trim()}` : locality.trim();
      await onSaveManualAddress({
        label: "Home",
        address_line1: fullAddress,
        city: city.trim(),
        state: stateName.trim() || "Uttar Pradesh",
        pincode: pincode.trim(),
      });
      handleClose();
    } catch (err: any) {
      setFormError(err?.message || pick("सहेजने में विफल।", "Failed to save address."));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      <View style={styles.overlay}>
        <Pressable style={styles.backdrop} onPress={handleClose} />
        <View style={[styles.sheetContainer, { backgroundColor: colors.surfaceCard || "#FFFDF8" }]}>
          {/* Header */}
          <View style={styles.sheetHeader}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="location" size={20} color="#C85A17" style={{ marginRight: 6 }} />
              <VText variant="titleMedium" weight="700" color="textPrimary">
                {mode === "menu"
                  ? pick("स्थान चुनें", "Select Your Location")
                  : mode === "confirm-detected"
                  ? pick("पहचाने गए पते की पुष्टि करें", "Confirm Detected Address")
                  : pick("मैन्युअल स्थान दर्ज करें", "Enter Location Manually")}
              </VText>
            </View>
            <TouchableOpacity onPress={handleClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Ionicons name="close" size={24} color="#6B5E55" />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.sheetBody} showsVerticalScrollIndicator={false}>
            {mode === "menu" && (
              <>
                {/* 1. Use Current Location Button */}
                <TouchableOpacity
                  testID="use-current-location-btn"
                  accessibilityLabel="Use Current Location"
                  style={[styles.primaryActionCard, { borderColor: "#E8D8C4", backgroundColor: "#FFF8EE" }]}
                  activeOpacity={0.8}
                  onPress={handleUseCurrentLocation}
                  disabled={loading}
                >
                  <View style={styles.actionIconCircle}>
                    {loading ? (
                      <ActivityIndicator size="small" color="#C85A17" />
                    ) : (
                      <Ionicons name="navigate" size={20} color="#C85A17" />
                    )}
                  </View>
                  <View style={styles.actionTextCol}>
                    <VText variant="labelLarge" weight="700" color="brandPrimary">
                      {pick("वर्तमान स्थान का उपयोग करें", "Use Current Location")}
                    </VText>
                    <VText variant="caption" color="textMuted">
                      {pick(
                        "निकटतम वैदिक पुरोहितों हेतु जीपीएस स्थान का उपयोग करें",
                        "Use GPS to find nearby verified priests for Home Pooja"
                      )}
                    </VText>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color="#C85A17" />
                </TouchableOpacity>

                {/* 2. Enter Manually Button */}
                <TouchableOpacity
                  style={[styles.secondaryActionCard, { borderColor: colors.borderDefault || "#EDE4D5" }]}
                  activeOpacity={0.8}
                  onPress={() => setMode("manual")}
                  disabled={loading}
                >
                  <View style={[styles.actionIconCircle, { backgroundColor: "#F5EFE6" }]}>
                    <Ionicons name="create-outline" size={20} color="#6B5E55" />
                  </View>
                  <View style={styles.actionTextCol}>
                    <VText variant="labelLarge" weight="700" color="textPrimary">
                      {pick("मैन्युअल स्थान दर्ज करें", "Enter Location Manually")}
                    </VText>
                    <VText variant="caption" color="textMuted">
                      {pick("शहर, मोहल्ला एवं पिनकोड दर्ज करें", "Specify your city, locality, and pincode")}
                    </VText>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color="#8C7A6B" />
                </TouchableOpacity>

                {/* 3. Saved Addresses Section */}
                {savedAddresses.length > 0 ? (
                  <View style={styles.savedSection}>
                    <VText variant="caption" weight="700" color="textMuted" style={styles.sectionHeader}>
                      {pick("सहेजे गए पते", "SAVED ADDRESSES")}
                    </VText>
                    {savedAddresses.map((addr) => {
                      const isSelected = currentAddress?.id === addr.id;
                      const isHome = isGenericHomeLabel(addr.label);
                      return (
                        <TouchableOpacity
                          key={addr.id}
                          testID={`saved-address-${addr.id}`}
                          style={[
                            styles.savedAddressItem,
                            {
                              borderColor: isSelected ? "#C85A17" : "#EDE4D5",
                              backgroundColor: isSelected ? "#FFFBF6" : "#FFFFFF",
                            },
                          ]}
                          activeOpacity={0.7}
                          onPress={async () => {
                            await onSelectAddress(addr);
                            handleClose();
                          }}
                        >
                          <Ionicons
                            name={isSelected ? "radio-button-on" : "radio-button-off"}
                            size={18}
                            color={isSelected ? "#C85A17" : "#9C8E80"}
                            style={{ marginRight: 10 }}
                          />
                          <View style={{ flex: 1 }}>
                            {/* Render custom label header (e.g. Office, Temple, Parents) only when NOT generic Home */}
                            {!isHome ? (
                              <View style={styles.savedAddressLabelRow}>
                                <VText variant="labelMedium" weight="700" color="textPrimary">
                                  {addr.label}
                                </VText>
                                {addr.is_default && (
                                  <VBadge
                                    variant="status"
                                    color="brand"
                                    label={pick("प्राथमिक", "Default")}
                                    style={styles.defaultBadgeInline}
                                  />
                                )}
                              </View>
                            ) : null}

                            {/* Main address line */}
                            <View style={styles.savedAddressMainRow}>
                              <VText
                                variant={isHome ? "labelMedium" : "caption"}
                                weight={isHome ? "700" : "500"}
                                color="textPrimary"
                                numberOfLines={1}
                                style={{ flex: 1 }}
                              >
                                {addr.address_line1}
                              </VText>
                              {isHome && addr.is_default ? (
                                <VBadge
                                  variant="status"
                                  color="brand"
                                  label={pick("प्राथमिक", "Default")}
                                  style={styles.defaultBadgeInline}
                                />
                              ) : null}
                            </View>

                            {/* City, State, Pincode subline */}
                            <VText variant="caption" color="textSecondary" numberOfLines={1} style={{ marginTop: 2 }}>
                              {[
                                addr.address_line2,
                                addr.city,
                                addr.state && addr.state !== addr.city ? addr.state : null,
                                addr.pincode ? addr.pincode : null,
                              ]
                                .filter(Boolean)
                                .join(", ")}
                            </VText>
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ) : null}
              </>
            )}

            {mode === "confirm-detected" && detected && (
              <View style={styles.confirmContainer}>
                <VCard elevation={0} style={[styles.detectedCard, { borderColor: "#E8D8C4", backgroundColor: "#FFF8EE" }]}>
                  <View style={styles.detectedHeaderRow}>
                    <Ionicons name="checkmark-circle" size={20} color="#059669" style={{ marginRight: 6 }} />
                    <VText variant="labelLarge" weight="700" color="textPrimary">
                      {pick("सत्यापित स्थान विवरण", "Detected Service Location")}
                    </VText>
                  </View>
                  <VText variant="bodyMedium" weight="600" color="textPrimary" style={{ marginTop: 8 }}>
                    {detected.locality || (detected.city !== "Current Location" ? detected.city : pick("वर्तमान जीपीएस स्थान", "Current GPS Location"))}
                  </VText>
                  {detected.formattedAddress ? (
                    <VText variant="caption" color="textSecondary" style={{ marginTop: 4 }}>
                      {detected.formattedAddress}
                    </VText>
                  ) : null}
                  <VText variant="caption" color="brandPrimary" weight="600" style={{ marginTop: 6 }}>
                    {[
                      detected.city && detected.city !== "Current Location" ? `City: ${detected.city}` : null,
                      detected.pincode ? `Pincode: ${detected.pincode}` : null,
                      detected.accuracy != null
                        ? `Accuracy: ±${Math.round(detected.accuracy)}m${detected.isApproximate ? " (Approximate)" : ""}`
                        : (detected.isApproximate ? "Approximate Location" : null),
                    ]
                      .filter(Boolean)
                      .join(" • ") || (detected.city === "Current Location" ? pick("वर्तमान जीपीएस स्थान", "Current Location") : pick("सत्यापित निर्देशांक", "Verified Coordinates"))}
                  </VText>
                </VCard>

                <View style={styles.buttonRow}>
                  <VButton
                    label={pick("वापस", "Back")}
                    variant="secondary"
                    onPress={() => setMode("menu")}
                    style={{ flex: 1, marginRight: 8 }}
                  />
                  <VButton
                    label={pick("पुष्टि करें एवं सहेजें", "Confirm & Set Default")}
                    variant="primary"
                    loading={loading}
                    onPress={handleConfirmDetected}
                    style={{ flex: 2 }}
                  />
                </View>
              </View>
            )}

            {mode === "manual" && (
              <View style={styles.manualContainer}>
                {formError ? (
                  <View style={styles.errorBanner}>
                    <Ionicons name="alert-circle" size={16} color="#DC2626" style={{ marginRight: 6 }} />
                    <VText variant="caption" style={{ color: "#DC2626", flex: 1 }}>
                      {formError}
                    </VText>
                  </View>
                ) : null}

                <VInput
                  label={pick("भवन / फ्लैट / मोहल्ला", "Flat / House / Locality *")}
                  value={flat}
                  onChangeText={setFlat}
                  placeholder={pick("उदा. बी-१२, साकेत नगर", "e.g. B-12, Saket Nagar")}
                  containerStyle={{ marginBottom: 12 }}
                />

                <VInput
                  label={pick("शहर", "City *")}
                  value={city}
                  onChangeText={setCity}
                  placeholder={pick("उदा. वाराणसी", "e.g. Varanasi, Delhi")}
                  containerStyle={{ marginBottom: 12 }}
                />

                <VInput
                  label={pick("राज्य", "State")}
                  value={stateName}
                  onChangeText={setStateName}
                  placeholder={pick("उदा. उत्तर प्रदेश", "e.g. Uttar Pradesh, Delhi")}
                  containerStyle={{ marginBottom: 12 }}
                />

                <VInput
                  label={pick("पिनकोड (६ अंक)", "Pincode (6 digits) *")}
                  value={pincode}
                  onChangeText={setPincode}
                  placeholder="221001"
                  keyboardType="numeric"
                  maxLength={6}
                  containerStyle={{ marginBottom: 18 }}
                />

                <View style={styles.buttonRow}>
                  <VButton
                    label={pick("वापस", "Back")}
                    variant="secondary"
                    onPress={() => setMode("menu")}
                    style={{ flex: 1, marginRight: 8 }}
                  />
                  <VButton
                    label={pick("सहेजें एवं चुनें", "Save & Select")}
                    variant="primary"
                    loading={loading}
                    onPress={handleSaveManual}
                    style={{ flex: 2 }}
                  />
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
  backdrop: {
    flex: 1,
  },
  sheetContainer: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 16,
    paddingHorizontal: 20,
    paddingBottom: 34,
    maxHeight: "85%",
  },
  sheetHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#EDE4D5",
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  sheetBody: {
    marginTop: 16,
  },
  primaryActionCard: {
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    marginBottom: 12,
  },
  secondaryActionCard: {
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    backgroundColor: "#FFFFFF",
    marginBottom: 16,
  },
  actionIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#FED7AA",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  actionTextCol: {
    flex: 1,
  },
  savedSection: {
    marginTop: 8,
    marginBottom: 16,
  },
  sectionHeader: {
    fontSize: 11,
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  savedAddressItem: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 8,
  },
  savedAddressLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 2,
  },
  savedAddressMainRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  defaultBadgeInline: {
    marginLeft: 6,
    transform: [{ scale: 0.85 }],
  },
  confirmContainer: {
    paddingVertical: 8,
  },
  detectedCard: {
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 16,
  },
  detectedHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  buttonRow: {
    flexDirection: "row",
    marginTop: 12,
    marginBottom: 16,
  },
  manualContainer: {
    paddingVertical: 8,
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF2F2",
    borderRadius: 8,
    padding: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: "#FCA5A5",
  },
});

