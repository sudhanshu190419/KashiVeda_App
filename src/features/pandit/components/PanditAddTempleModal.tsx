// src/features/pandit/components/PanditAddTempleModal.tsx
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Button, Card, Text } from "../../../shared/components/ui/index.ts";
import { colors, radius, spacing, useTheme } from "../../../shared/theme/index.ts";
import { formatCurrency } from "../../../shared/utils/formatters.ts";
import { Temple } from "../../booking/types/booking.types.ts";
import { panditTempleService } from "../services/panditTempleService.ts";
import {
  PanditTempleAssociation,
  PanditTempleEligiblePuja,
} from "../types/temple.types.ts";

export interface PanditAddTempleModalProps {
  visible: boolean;
  activeCatalog: Temple[];
  eligiblePujas: PanditTempleEligiblePuja[];
  existingAssociations: PanditTempleAssociation[];
  existingAssociationForResubmit?: PanditTempleAssociation | null;
  initialTempleId?: string | null;
  onClose: () => void;
  onSuccess: () => void;
  onSuggestNewTemple?: () => void;
}

interface PujaSelectionState {
  selected: boolean;
  priceStr: string;
}

export const PanditAddTempleModal: React.FC<PanditAddTempleModalProps> = ({
  visible,
  activeCatalog,
  eligiblePujas,
  existingAssociations,
  existingAssociationForResubmit,
  initialTempleId,
  onClose,
  onSuccess,
  onSuggestNewTemple,
}) => {
  const { colors: themeColors, isDark } = useTheme();

  const isResubmission = Boolean(existingAssociationForResubmit);

  // Wizard Step: 1 = Select Temple, 2 = Select Pujas & Pricing, 3 = Review & Submit
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedTemple, setSelectedTemple] = useState<Temple | null>(null);
  const [pujasState, setPujasState] = useState<Record<string, PujaSelectionState>>({});
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Initialize or reset wizard when modal visibility or resubmit target changes
  useEffect(() => {
    if (!visible) {
      setStep(1);
      setSelectedTemple(null);
      setPujasState({});
      setFormError(null);
      setSubmitting(false);
      return;
    }

    if (existingAssociationForResubmit) {
      // Resubmission Mode:
      // Pre-select the rejected temple
      const targetTemple =
        activeCatalog.find((t) => t.id === existingAssociationForResubmit.temple_id) ||
        (existingAssociationForResubmit.temple as Temple) || {
          id: existingAssociationForResubmit.temple_id,
          name: existingAssociationForResubmit.temple?.name || "Temple",
          city: existingAssociationForResubmit.temple?.city || "Varanasi",
          state: existingAssociationForResubmit.temple?.state || "Uttar Pradesh",
          is_active: true,
          created_at: existingAssociationForResubmit.created_at,
        };

      setSelectedTemple(targetTemple);

      // Pre-populate previously submitted staged offerings
      const previousStaged = existingAssociationForResubmit.staged_offerings || {};
      const initialMap: Record<string, PujaSelectionState> = {};

      eligiblePujas.forEach((p) => {
        const prevPrice = previousStaged[p.puja_service_id];
        if (prevPrice !== undefined && prevPrice !== null) {
          initialMap[p.puja_service_id] = {
            selected: true,
            priceStr: String(prevPrice),
          };
        } else {
          initialMap[p.puja_service_id] = {
            selected: false,
            priceStr: "",
          };
        }
      });

      setPujasState(initialMap);
      setStep(2); // Jump directly to Step 2 for resubmission
    } else if (initialTempleId) {
      // Pre-selected Temple Mode (e.g. from an approved suggestion):
      const targetTemple = activeCatalog.find((t) => t.id === initialTempleId) || null;
      setSelectedTemple(targetTemple);

      const initialMap: Record<string, PujaSelectionState> = {};
      eligiblePujas.forEach((p) => {
        initialMap[p.puja_service_id] = {
          selected: false,
          priceStr: "",
        };
      });
      setPujasState(initialMap);

      if (targetTemple) {
        setStep(2); // Jump directly to Step 2 (Pujas & Pricing)
      } else {
        setStep(1);
      }
    } else {
      // Fresh Request Mode:
      setStep(1);
      setSelectedTemple(null);

      const initialMap: Record<string, PujaSelectionState> = {};
      eligiblePujas.forEach((p) => {
        initialMap[p.puja_service_id] = {
          selected: false,
          priceStr: "",
        };
      });
      setPujasState(initialMap);
    }
  }, [visible, existingAssociationForResubmit, initialTempleId, eligiblePujas, activeCatalog]);

  // Exclude temples that already have pending or approved associations
  // Rejected associations can be resubmitted via their card
  const pendingOrApprovedTempleIds = new Set(
    existingAssociations
      .filter((a) => a.status === "pending" || a.status === "approved")
      .map((a) => a.temple_id)
  );

  const availableTemples = activeCatalog.filter(
    (t) => !pendingOrApprovedTempleIds.has(t.id)
  );

  const togglePujaSelection = (pujaServiceId: string) => {
    setPujasState((prev) => {
      const current = prev[pujaServiceId] || { selected: false, priceStr: "" };
      return {
        ...prev,
        [pujaServiceId]: {
          ...current,
          selected: !current.selected,
        },
      };
    });
    setFormError(null);
  };

  const handlePriceChange = (pujaServiceId: string, text: string) => {
    // Allow digits only
    const cleanDigits = text.replace(/[^0-9]/g, "");
    setPujasState((prev) => {
      const current = prev[pujaServiceId] || { selected: true, priceStr: "" };
      return {
        ...prev,
        [pujaServiceId]: {
          ...current,
          selected: true, // typing price automatically selects the ritual
          priceStr: cleanDigits,
        },
      };
    });
    setFormError(null);
  };

  // Compute selected items and validation
  const selectedEntries = Object.entries(pujasState).filter(
    ([_, state]) => state.selected
  );

  const validateStep2 = (): boolean => {
    if (selectedEntries.length === 0) {
      setFormError("Please select at least one Puja ritual to offer at this temple.");
      return false;
    }

    for (const [pujaId, state] of selectedEntries) {
      const num = parseFloat(state.priceStr.trim());
      if (isNaN(num) || num <= 0) {
        const puja = eligiblePujas.find((p) => p.puja_service_id === pujaId);
        setFormError(
          `Please enter a valid Dakshina greater than ₹0 for "${puja?.puja_service?.name || "selected ritual"}".`
        );
        return false;
      }
    }

    setFormError(null);
    return true;
  };

  const handleProceedToReview = () => {
    if (validateStep2()) {
      setStep(3);
    }
  };

  const handleSubmit = async () => {
    if (!selectedTemple?.id) {
      Alert.alert("Error", "No temple selected.");
      return;
    }

    if (!validateStep2()) return;

    const stagedOfferings: Record<string, number> = {};
    for (const [pujaId, state] of selectedEntries) {
      const num = parseFloat(state.priceStr.trim());
      if (!isNaN(num) && num > 0) {
        stagedOfferings[pujaId] = num;
      }
    }

    setSubmitting(true);
    setFormError(null);

    try {
      await panditTempleService.requestTempleAffiliation(
        selectedTemple.id,
        stagedOfferings
      );

      const count = Object.keys(stagedOfferings).length;
      Alert.alert(
        isResubmission ? "Request Resubmitted" : "Request Submitted",
        isResubmission
          ? `Your revised affiliation request for ${selectedTemple.name} with ${count} ritual ${count === 1 ? "offering" : "offerings"} has been submitted for review.`
          : `Your affiliation request for ${selectedTemple.name} with ${count} proposed ritual ${count === 1 ? "offering" : "offerings"} has been submitted for administrative review.`
      );

      onSuccess();
      onClose();
    } catch (err: any) {
      setFormError(err?.message || "Failed to submit temple affiliation request.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.modalOverlay}>
        <View style={[styles.modalContent, { backgroundColor: themeColors.surfaceCard, borderColor: themeColors.borderDefault }]}>
          {/* Header & Step Indicator */}
          <View style={styles.headerRow}>
            <View style={{ flex: 1 }}>
              <Text variant="captionMedium" color={colors.primary} style={styles.stepBadge}>
                {isResubmission
                  ? `Resubmit Affiliation • Step ${step} of 3`
                  : `Additional Temple Request • Step ${step} of 3`}
              </Text>
              <Text variant="h3" color={themeColors.textPrimary} style={styles.modalTitle}>
                {step === 1 && "Select Consecrated Temple"}
                {step === 2 && (isResubmission ? "Update Rituals & Dakshina" : "Select Pujas & Dakshina")}
                {step === 3 && "Review & Submit Request"}
              </Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeBtn}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              testID="close-add-temple-modal"
            >
              <Text style={{ fontSize: 18, color: themeColors.textMuted }}>✕</Text>
            </TouchableOpacity>
          </View>

          {/* Form Error Banner */}
          {formError && (
            <View style={styles.errorBanner}>
              <Text variant="captionMedium" color={colors.error}>
                {formError}
              </Text>
            </View>
          )}

          {/* STEP 1: Select Temple */}
          {step === 1 && (
            <View style={styles.stepContainer}>
              <Text variant="caption" color={themeColors.textMuted} style={styles.stepSubtitle}>
                Choose an active temple in the kshetra where you wish to offer Temple Puja rituals.
              </Text>

              <ScrollView style={styles.templeList} contentContainerStyle={{ paddingBottom: spacing.md }}>
                {availableTemples.length === 0 ? (
                  <Card variant="outlined" style={styles.emptyTempleBox}>
                    <Text variant="body" color={themeColors.textMuted} style={{ textAlign: "center" }}>
                      No new active temples available to request. You have already requested or are associated with all verified temples.
                    </Text>
                    {onSuggestNewTemple && (
                      <Button
                        title="Suggest a Missing Temple"
                        variant="outline"
                        size="sm"
                        onPress={() => {
                          onClose();
                          onSuggestNewTemple();
                        }}
                        style={{ marginTop: spacing.md, alignSelf: "center" }}
                      />
                    )}
                  </Card>
                ) : (
                  availableTemples.map((t) => {
                    const isSelected = selectedTemple?.id === t.id;
                    return (
                      <TouchableOpacity
                        key={t.id}
                        style={[
                          styles.templeItem,
                          {
                            borderColor: isSelected ? colors.primary : themeColors.borderDefault,
                            backgroundColor: isSelected
                              ? isDark
                                ? "rgba(224, 86, 36, 0.12)"
                                : "#FFF5EE"
                              : themeColors.surfaceBase,
                          },
                        ]}
                        onPress={() => {
                          setSelectedTemple(t);
                          setFormError(null);
                        }}
                        activeOpacity={0.7}
                        testID={`temple-select-item-${t.id}`}
                      >
                        <Text style={styles.templeEmoji}>🏛️</Text>
                        <View style={{ flex: 1 }}>
                          <Text
                            variant="bodyMedium"
                            color={isSelected ? colors.primary : themeColors.textPrimary}
                            style={{ fontWeight: isSelected ? "700" : "500" }}
                          >
                            {t.name}
                          </Text>
                          <Text variant="caption" color={themeColors.textMuted}>
                            {t.address ? `${t.address}, ` : ""}{t.city}
                          </Text>
                        </View>
                        <View
                          style={[
                            styles.radioCircle,
                            { borderColor: isSelected ? colors.primary : themeColors.borderDefault },
                          ]}
                        >
                          {isSelected && <View style={[styles.radioInner, { backgroundColor: colors.primary }]} />}
                        </View>
                      </TouchableOpacity>
                    );
                  })
                )}
              </ScrollView>

              {/* Bottom Navigation */}
              <View style={styles.btnRow}>
                <Button
                  title="Cancel"
                  variant="outline"
                  size="sm"
                  onPress={onClose}
                  style={{ flex: 1, marginRight: spacing.sm }}
                />
                <Button
                  title="Next: Select Pujas →"
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    if (!selectedTemple) {
                      setFormError("Please select a temple from the list.");
                      return;
                    }
                    setStep(2);
                  }}
                  disabled={!selectedTemple}
                  style={{ flex: 1.4 }}
                  testID="btn-next-to-pujas"
                />
              </View>
            </View>
          )}

          {/* STEP 2: Select Pujas & Enter Dakshina */}
          {step === 2 && (
            <View style={styles.stepContainer}>
              <View style={styles.templeSummaryBar}>
                <Text style={{ fontSize: 16, marginRight: 8 }}>🏛️</Text>
                <View style={{ flex: 1 }}>
                  <Text variant="captionMedium" color={colors.primary} style={{ fontWeight: "700" }}>
                    {selectedTemple?.name}
                  </Text>
                  <Text variant="caption" color={themeColors.textMuted}>
                    {selectedTemple?.city}
                  </Text>
                </View>
                {!isResubmission && (
                  <TouchableOpacity
                    onPress={() => setStep(1)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Text variant="caption" color={colors.primary} style={{ textDecorationLine: "underline" }}>
                      Change
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              {/* Previous Rejection Reason Banner for Resubmissions */}
              {isResubmission && existingAssociationForResubmit?.rejection_reason ? (
                <View style={styles.rejectionNoticeBox}>
                  <Text variant="captionMedium" color={colors.error} style={{ fontWeight: "700" }}>
                    Previous Review Feedback:
                  </Text>
                  <Text variant="caption" color={colors.error}>
                    {existingAssociationForResubmit.rejection_reason}
                  </Text>
                  <Text variant="caption" color={colors.textSecondary} style={{ marginTop: 2 }}>
                    Please adjust your selected rituals and proposed Dakshina before resubmitting.
                  </Text>
                </View>
              ) : null}

              <Text variant="caption" color={themeColors.textMuted} style={styles.stepSubtitle}>
                Select the Vedic rituals you are authorized to offer at this temple and specify independent Dakshina for each.
              </Text>

              <ScrollView style={styles.pujaList} contentContainerStyle={{ paddingBottom: spacing.md }}>
                {eligiblePujas.length === 0 ? (
                  <Card variant="outlined" style={styles.emptyTempleBox}>
                    <Text variant="body" color={themeColors.textMuted} style={{ textAlign: "center" }}>
                      No Temple-eligible Pujas found in your authorized profile capabilities. Please ensure you have active base offerings with Temple mode enabled.
                    </Text>
                  </Card>
                ) : (
                  eligiblePujas.map((p) => {
                    const state = pujasState[p.puja_service_id] || { selected: false, priceStr: "" };
                    const isSelected = state.selected;

                    return (
                      <View
                        key={p.puja_service_id}
                        style={[
                          styles.pujaCard,
                          {
                            borderColor: isSelected ? colors.primary : themeColors.borderDefault,
                            backgroundColor: isSelected
                              ? isDark
                                ? "rgba(224, 86, 36, 0.08)"
                                : "#FFFDFB"
                              : themeColors.surfaceBase,
                          },
                        ]}
                      >
                        <TouchableOpacity
                          style={styles.pujaHeaderRow}
                          onPress={() => togglePujaSelection(p.puja_service_id)}
                          activeOpacity={0.7}
                          testID={`puja-select-toggle-${p.puja_service_id}`}
                        >
                          <View
                            style={[
                              styles.checkboxSquare,
                              {
                                borderColor: isSelected ? colors.primary : themeColors.borderDefault,
                                backgroundColor: isSelected ? colors.primary : "transparent",
                              },
                            ]}
                          >
                            {isSelected && <Text style={styles.checkmarkText}>✓</Text>}
                          </View>
                          <View style={{ flex: 1, marginLeft: 10 }}>
                            <Text
                              variant="bodyMedium"
                              color={isSelected ? themeColors.textPrimary : themeColors.textMuted}
                              style={{ fontWeight: isSelected ? "700" : "500" }}
                            >
                              {p.puja_service.name}
                            </Text>
                            <Text variant="caption" color={themeColors.textMuted}>
                              Duration: ~{p.puja_service.default_duration_minutes || 60} mins
                            </Text>
                          </View>
                        </TouchableOpacity>

                        {/* Dakshina Input (shown when selected) */}
                        {isSelected && (
                          <View style={styles.pricingInputRow}>
                            <Text variant="captionMedium" color={themeColors.textPrimary} style={styles.inputLabel}>
                              Proposed Dakshina (₹):
                            </Text>
                            <View style={[styles.priceInputWrap, { borderColor: themeColors.borderDefault, backgroundColor: themeColors.surfaceCard }]}>
                              <Text variant="bodyMedium" color={colors.primary} style={{ fontWeight: "700", marginRight: 4 }}>
                                ₹
                              </Text>
                              <TextInput
                                style={[styles.priceInput, { color: themeColors.textPrimary }]}
                                placeholder="e.g. 2100"
                                placeholderTextColor={themeColors.textMuted}
                                keyboardType="numeric"
                                value={state.priceStr}
                                onChangeText={(text) => handlePriceChange(p.puja_service_id, text)}
                                testID={`puja-price-input-${p.puja_service_id}`}
                              />
                            </View>
                          </View>
                        )}
                      </View>
                    );
                  })
                )}
              </ScrollView>

              {/* Bottom Navigation */}
              <View style={styles.btnRow}>
                <Button
                  title={isResubmission ? "Cancel" : "← Back"}
                  variant="outline"
                  size="sm"
                  onPress={() => {
                    if (isResubmission) {
                      onClose();
                    } else {
                      setStep(1);
                    }
                  }}
                  style={{ flex: 1, marginRight: spacing.sm }}
                />
                <Button
                  title="Next: Review →"
                  variant="primary"
                  size="sm"
                  onPress={handleProceedToReview}
                  style={{ flex: 1.4 }}
                  testID="btn-next-to-review"
                />
              </View>
            </View>
          )}

          {/* STEP 3: Review & Submit */}
          {step === 3 && (
            <View style={styles.stepContainer}>
              <Text variant="caption" color={themeColors.textMuted} style={styles.stepSubtitle}>
                Please verify your proposed ritual offerings and Dakshina prices before submitting for administrator approval.
              </Text>

              <ScrollView style={styles.reviewScroll} contentContainerStyle={{ paddingBottom: spacing.md }}>
                {/* Temple Details Card */}
                <Card variant="outlined" style={[styles.reviewCard, { backgroundColor: themeColors.surfaceBase, borderColor: themeColors.borderDefault }]}>
                  <Text variant="overline" color={colors.primary}>
                    Target Temple
                  </Text>
                  <Text variant="h3" color={themeColors.textPrimary} style={{ marginTop: 2 }}>
                    {selectedTemple?.name}
                  </Text>
                  <Text variant="caption" color={themeColors.textMuted}>
                    {selectedTemple?.address ? `${selectedTemple.address}, ` : ""}{selectedTemple?.city}, {selectedTemple?.state}
                  </Text>
                </Card>

                {/* Offerings Summary Table */}
                <Card variant="elevated" style={[styles.reviewCard, { backgroundColor: themeColors.surfaceCard, borderColor: themeColors.borderDefault }]}>
                  <View style={styles.reviewTableHeader}>
                    <Text variant="captionMedium" color={themeColors.textPrimary} style={{ fontWeight: "700" }}>
                      Selected Rituals ({selectedEntries.length})
                    </Text>
                    <Text variant="captionMedium" color={colors.primary} style={{ fontWeight: "700" }}>
                      Proposed Dakshina
                    </Text>
                  </View>

                  <View style={styles.reviewTableBody}>
                    {selectedEntries.map(([pujaId, state]) => {
                      const puja = eligiblePujas.find((p) => p.puja_service_id === pujaId);
                      const priceNum = parseFloat(state.priceStr.trim()) || 0;

                      return (
                        <View key={pujaId} style={styles.reviewTableRow}>
                          <Text variant="body" color={themeColors.textPrimary} style={{ flex: 1 }}>
                            {puja?.puja_service?.name || "Ritual"}
                          </Text>
                          <Text variant="body" color={colors.primary} style={{ fontWeight: "700", fontFamily: "monospace" }}>
                            {formatCurrency(priceNum)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  <View style={styles.reviewTableFooter}>
                    <Text variant="caption" color={themeColors.textMuted}>
                      Total Ritual Offerings
                    </Text>
                    <Text variant="captionMedium" color={themeColors.textPrimary} style={{ fontWeight: "700" }}>
                      {selectedEntries.length} {selectedEntries.length === 1 ? "Puja" : "Pujas"}
                    </Text>
                  </View>
                </Card>

                <View style={styles.reviewNoticeBox}>
                  <Text variant="caption" color={themeColors.textMuted}>
                    ℹ️ These offerings will remain staged pending administrator verification. Once approved, devotees will be able to book these Temple Pujas with you at your configured Dakshina.
                  </Text>
                </View>
              </ScrollView>

              {/* Bottom Submit Navigation */}
              <View style={styles.btnRow}>
                <Button
                  title="← Edit"
                  variant="outline"
                  size="sm"
                  onPress={() => setStep(2)}
                  disabled={submitting}
                  style={{ flex: 1, marginRight: spacing.sm }}
                />
                <Button
                  title={
                    submitting
                      ? "Submitting..."
                      : isResubmission
                      ? "Resubmit Request"
                      : "Submit Request"
                  }
                  variant="primary"
                  size="sm"
                  onPress={handleSubmit}
                  disabled={submitting}
                  style={{ flex: 1.6 }}
                  testID="btn-submit-temple-request"
                />
              </View>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.7)",
    justifyContent: "flex-end",
  },
  modalContent: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderTopWidth: 1,
    maxHeight: "90%",
    padding: spacing.lg,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  stepBadge: {
    textTransform: "uppercase",
    letterSpacing: 0.5,
    fontSize: 11,
    marginBottom: 2,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "700",
  },
  closeBtn: {
    padding: spacing.xs,
  },
  errorBanner: {
    backgroundColor: "rgba(239, 68, 68, 0.12)",
    borderColor: "rgba(239, 68, 68, 0.3)",
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    marginBottom: spacing.sm,
  },
  stepContainer: {
    marginTop: spacing.xs,
  },
  stepSubtitle: {
    marginBottom: spacing.md,
    lineHeight: 18,
  },
  templeList: {
    maxHeight: 340,
  },
  emptyTempleBox: {
    padding: spacing.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  templeItem: {
    flexDirection: "row",
    alignItems: "center",
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1.5,
    marginBottom: spacing.sm,
  },
  templeEmoji: {
    fontSize: 20,
    marginRight: spacing.md,
  },
  radioCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: spacing.sm,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  templeSummaryBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(224, 86, 36, 0.08)",
    padding: spacing.sm,
    borderRadius: radius.md,
    marginBottom: spacing.sm,
  },
  rejectionNoticeBox: {
    backgroundColor: "rgba(239, 68, 68, 0.08)",
    borderColor: "rgba(239, 68, 68, 0.25)",
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    marginBottom: spacing.sm,
  },
  pujaList: {
    maxHeight: 340,
  },
  pujaCard: {
    borderRadius: radius.md,
    borderWidth: 1.5,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  pujaHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  checkboxSquare: {
    width: 22,
    height: 22,
    borderRadius: radius.xs,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  checkmarkText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
  },
  pricingInputRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(150, 150, 150, 0.2)",
  },
  inputLabel: {
    fontSize: 12,
  },
  priceInputWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    width: 130,
    height: 38,
  },
  priceInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    paddingVertical: 0,
  },
  reviewScroll: {
    maxHeight: 360,
  },
  reviewCard: {
    padding: spacing.md,
    borderRadius: radius.md,
    marginBottom: spacing.sm,
  },
  reviewTableHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(150, 150, 150, 0.2)",
    paddingBottom: spacing.xs,
    marginBottom: spacing.xs,
  },
  reviewTableBody: {
    gap: spacing.xs,
  },
  reviewTableRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 4,
  },
  reviewTableFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "rgba(150, 150, 150, 0.2)",
    paddingTop: spacing.xs,
    marginTop: spacing.xs,
  },
  reviewNoticeBox: {
    padding: spacing.xs,
    marginBottom: spacing.sm,
  },
  btnRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: spacing.md,
  },
});
