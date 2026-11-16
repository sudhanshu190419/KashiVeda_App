// src/features/pandit/components/PanditTemplePujasModal.tsx
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  TouchableOpacity,
  View,
} from "react-native";
import { Button, Card, Input, Text } from "../../../shared/components/ui/index.ts";
import { colors, radius, spacing } from "../../../shared/theme/index.ts";
import { formatCurrency } from "../../../shared/utils/formatters.ts";
import { Temple } from "../../booking/types/booking.types.ts";
import { panditTempleService } from "../services/panditTempleService.ts";
import {
  PanditTempleAssociation,
  PanditTempleEligiblePuja,
  PanditTemplePujaOffering,
} from "../types/temple.types.ts";

export interface PanditTemplePujasModalProps {
  visible: boolean;
  temple: Temple | null;
  association: PanditTempleAssociation | null;
  panditId: string;
  onClose: () => void;
  onSaved?: () => void;
}

interface PujaFormState {
  priceStr: string;
  isActive: boolean;
  saving: boolean;
  error: string | null;
  success: boolean;
}

export const PanditTemplePujasModal: React.FC<PanditTemplePujasModalProps> = ({
  visible,
  temple,
  association,
  panditId,
  onClose,
  onSaved,
}) => {
  const [loading, setLoading] = useState<boolean>(true);
  const [eligiblePujas, setEligiblePujas] = useState<PanditTempleEligiblePuja[]>([]);
  const [offeringsMap, setOfferingsMap] = useState<Record<string, PanditTemplePujaOffering>>({});
  const [formState, setFormState] = useState<Record<string, PujaFormState>>({});
  const [globalError, setGlobalError] = useState<string | null>(null);

  const isAssociationEligible =
    association?.status === "approved" && association?.is_active === true;

  const loadData = async () => {
    if (!visible || !temple?.id || !panditId) return;

    setLoading(true);
    setGlobalError(null);

    try {
      const [pujas, existingOfferings] = await Promise.all([
        panditTempleService.fetchTempleEligibleBasePujas(panditId),
        panditTempleService.fetchTemplePujaOfferings(panditId, temple.id),
      ]);

      setEligiblePujas(pujas);

      const offMap: Record<string, PanditTemplePujaOffering> = {};
      const initialForms: Record<string, PujaFormState> = {};

      for (const off of existingOfferings) {
        offMap[off.puja_service_id] = off;
      }

      for (const p of pujas) {
        const existing = offMap[p.puja_service_id];
        initialForms[p.puja_service_id] = {
          priceStr: existing?.temple_price != null ? String(existing.temple_price) : "",
          isActive: existing?.is_active ?? true,
          saving: false,
          error: null,
          success: false,
        };
      }

      setOfferingsMap(offMap);
      setFormState(initialForms);
    } catch (err: any) {
      setGlobalError(err?.message || "Failed to load temple ritual pricing.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (visible && temple?.id) {
      // Immediately reset local state to prevent showing previous Temple's stale prices
      setEligiblePujas([]);
      setOfferingsMap({});
      setFormState({});
      setGlobalError(null);
      loadData();
    } else if (!visible) {
      setEligiblePujas([]);
      setOfferingsMap({});
      setFormState({});
      setGlobalError(null);
    }
  }, [visible, temple?.id, panditId]);

  const updateField = (pujaServiceId: string, updates: Partial<PujaFormState>) => {
    setFormState((prev) => ({
      ...prev,
      [pujaServiceId]: {
        ...(prev[pujaServiceId] || {
          priceStr: "",
          isActive: true,
          saving: false,
          error: null,
          success: false,
        }),
        ...updates,
      },
    }));
  };

  const handleSavePujaPrice = async (pujaServiceId: string) => {
    if (!temple?.id) return;

    if (!isAssociationEligible) {
      updateField(pujaServiceId, {
        error: "Cannot configure: Temple association is pending or inactive.",
        success: false,
      });
      return;
    }

    const state = formState[pujaServiceId];
    const priceVal = parseFloat(state?.priceStr || "");

    if (isNaN(priceVal) || priceVal <= 0) {
      updateField(pujaServiceId, {
        error: "Dakshina must be strictly greater than zero.",
        success: false,
      });
      return;
    }

    updateField(pujaServiceId, { saving: true, error: null, success: false });

    try {
      const saved = await panditTempleService.upsertTemplePujaOffering({
        panditId,
        templeId: temple.id,
        pujaServiceId,
        templePrice: priceVal,
        isActive: state?.isActive ?? true,
      });

      // Update UI to show Active ONLY after database persistence is confirmed
      setOfferingsMap((prev) => ({
        ...prev,
        [pujaServiceId]: saved,
      }));

      updateField(pujaServiceId, {
        saving: false,
        success: true,
        priceStr: String(saved.temple_price),
        isActive: saved.is_active,
        error: null,
      });

      if (onSaved) onSaved();

      // Clear success indicator after 3 seconds
      setTimeout(() => {
        setFormState((prev) => {
          if (!prev[pujaServiceId]) return prev;
          return {
            ...prev,
            [pujaServiceId]: { ...prev[pujaServiceId], success: false },
          };
        });
      }, 3000);
    } catch (err: any) {
      // Database operation failed: DO NOT mark as saved, DO NOT update offeringsMap
      updateField(pujaServiceId, {
        saving: false,
        error: err?.message || "Failed to save temple price.",
        success: false,
      });
    }
  };

  const handleToggleActive = async (pujaServiceId: string, val: boolean) => {
    const existing = offeringsMap[pujaServiceId];

    if (!isAssociationEligible) {
      updateField(pujaServiceId, {
        error: "Cannot toggle: Temple association is not approved or active.",
        success: false,
      });
      return;
    }

    // If already saved in database, persist toggle immediately and verify
    if (existing?.id) {
      updateField(pujaServiceId, { saving: true, error: null });
      try {
        const updated = await panditTempleService.toggleTemplePujaOfferingActive(
          existing.id,
          val
        );
        setOfferingsMap((prev) => ({
          ...prev,
          [pujaServiceId]: updated,
        }));
        updateField(pujaServiceId, {
          isActive: updated.is_active,
          saving: false,
          success: true,
          error: null,
        });
        if (onSaved) onSaved();
      } catch (err: any) {
        updateField(pujaServiceId, {
          isActive: existing.is_active, // Rollback to confirmed DB state
          saving: false,
          error: err?.message || "Failed to update active status.",
          success: false,
        });
      }
    } else {
      updateField(pujaServiceId, { isActive: val, error: null });
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View style={styles.modalBox}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerInfo}>
              <View style={styles.headerTitleRow}>
                <Text style={{ fontSize: 20, marginRight: 8 }}>🏛️</Text>
                <Text variant="h3" style={styles.templeName}>
                  {temple?.name || "Sanctum Rituals"}
                </Text>
              </View>
              <Text variant="caption" color={colors.textSecondary}>
                {temple?.address ? `${temple.address}, ` : ""}
                {temple?.city || "Varanasi"} • Individual Temple Dakshina
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn} activeOpacity={0.7}>
              <Text variant="bodyMedium" color={colors.textSecondary}>
                ✕
              </Text>
            </TouchableOpacity>
          </View>

          {/* Association Warning if not approved */}
          {!isAssociationEligible && (
            <View style={styles.warningBanner}>
              <Text variant="captionMedium" color={colors.warning}>
                ⚠️ Your association with this temple is not approved or active. You cannot publish or update temple pricing until administrative approval is granted.
              </Text>
            </View>
          )}

          {/* Guidance Banner */}
          {isAssociationEligible && (
            <View style={styles.infoBanner}>
              <Text variant="caption" color={colors.textSecondary}>
                Configure separate Dakshina for rituals performed inside this sanctum. Unconfigured rituals will not be offered to devotees at this temple.
              </Text>
            </View>
          )}

          {/* Content Body */}
          {loading ? (
            <View style={styles.loaderWrap}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text variant="caption" color={colors.textSecondary} style={{ marginTop: 12 }}>
                Loading temple rituals and prices...
              </Text>
            </View>
          ) : globalError ? (
            <View style={styles.errorWrap}>
              <Text variant="bodyMedium" color={colors.error} style={{ textAlign: "center" }}>
                {globalError}
              </Text>
              <Button
                title="Retry"
                variant="outline"
                size="sm"
                onPress={loadData}
                style={{ marginTop: 12 }}
              />
            </View>
          ) : eligiblePujas.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Text variant="bodyMedium" color={colors.textSecondary} style={{ textAlign: "center" }}>
                No active Temple-capable rituals found in your profile offerings.
              </Text>
              <Text variant="caption" color={colors.textTertiary} style={{ textAlign: "center", marginTop: 6 }}>
                Make sure you have added Temple-capable rituals in your Profile offerings first.
              </Text>
            </View>
          ) : (
            <ScrollView style={styles.pujaList} contentContainerStyle={{ paddingBottom: 24 }}>
              {eligiblePujas.map((item) => {
                const pujaId = item.puja_service_id;
                const puja = item.puja_service;
                const existing = offeringsMap[pujaId];
                const state = formState[pujaId] || {
                  priceStr: "",
                  isActive: true,
                  saving: false,
                  error: null,
                  success: false,
                };

                const isConfigured = existing?.temple_price != null && existing.temple_price > 0;

                return (
                  <Card
                    key={item.id}
                    variant="outlined"
                    style={[
                      styles.pujaCard,
                      isConfigured && styles.pujaCardConfigured,
                    ]}
                  >
                    {/* Ritual Title & Status Badge */}
                    <View style={styles.cardTopRow}>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <Text variant="bodyMedium" style={{ fontWeight: "700" }}>
                          {puja.name}
                        </Text>
                        <Text variant="caption" color={colors.textSecondary}>
                          Standard Duration: {puja.default_duration_minutes || 60} mins
                        </Text>
                      </View>

                      {/* Configured / Unconfigured Badge */}
                      <View
                        style={[
                          styles.statusBadge,
                          isConfigured
                            ? existing.is_active
                              ? styles.badgeActive
                              : styles.badgeInactive
                            : styles.badgeUnconfigured,
                        ]}
                      >
                        <Text
                          variant="captionMedium"
                          style={{
                            color: isConfigured
                              ? existing.is_active
                                ? colors.success
                                : colors.textSecondary
                              : colors.warning,
                            fontSize: 11,
                          }}
                        >
                          {isConfigured
                            ? existing.is_active
                              ? `Active: ${formatCurrency(existing.temple_price)}`
                              : `Paused (${formatCurrency(existing.temple_price)})`
                            : "Not Configured"}
                        </Text>
                      </View>
                    </View>

                    {/* Price Input & Active Toggle */}
                    <View style={styles.inputSection}>
                      <View style={styles.inputCol}>
                        <Text variant="caption" color={colors.textSecondary} style={styles.inputLabel}>
                          Temple Dakshina (INR ₹)
                        </Text>
                        <Input
                          value={state.priceStr}
                          onChangeText={(val) =>
                            updateField(pujaId, {
                              priceStr: val.replace(/[^0-9.]/g, ""),
                              error: null,
                              success: false,
                            })
                          }
                          placeholder="e.g. 1500"
                          keyboardType="numeric"
                          editable={isAssociationEligible && !state.saving}
                          style={styles.priceInput}
                        />
                      </View>

                      {isConfigured && (
                        <View style={styles.toggleCol}>
                          <Text variant="caption" color={colors.textSecondary} style={styles.inputLabel}>
                            {state.isActive ? "Offer at Temple" : "Paused"}
                          </Text>
                          <Switch
                            value={state.isActive}
                            onValueChange={(val) => handleToggleActive(pujaId, val)}
                            disabled={!isAssociationEligible || state.saving}
                            trackColor={{ false: colors.borderLight, true: colors.primaryLight }}
                            thumbColor={state.isActive ? colors.primary : colors.surface}
                          />
                        </View>
                      )}
                    </View>

                    {/* Errors or Success Feedback */}
                    {state.error ? (
                      <Text variant="caption" color={colors.error} style={styles.fieldError}>
                        {state.error}
                      </Text>
                    ) : null}

                    {state.success ? (
                      <Text variant="captionMedium" color={colors.success} style={styles.fieldSuccess}>
                        ✓ Dakshina successfully saved for {temple?.name}
                      </Text>
                    ) : null}

                    {/* Action Button */}
                    <View style={styles.cardActions}>
                      <Button
                        title={
                          state.saving
                            ? "Saving..."
                            : isConfigured
                            ? "Update Temple Dakshina"
                            : "Offer at this Temple"
                        }
                        variant={isConfigured ? "outline" : "primary"}
                        size="sm"
                        onPress={() => handleSavePujaPrice(pujaId)}
                        disabled={
                          !isAssociationEligible ||
                          state.saving ||
                          !state.priceStr.trim()
                        }
                        style={styles.saveBtn}
                      />
                    </View>
                  </Card>
                );
              })}
            </ScrollView>
          )}

          {/* Footer */}
          <View style={styles.footer}>
            <Button
              title="Done"
              variant="primary"
              size="md"
              onPress={onClose}
              style={{ width: "100%" }}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "flex-end",
  },
  modalBox: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxHeight: "90%",
    paddingTop: spacing.md,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  headerInfo: {
    flex: 1,
    marginRight: spacing.sm,
  },
  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  templeName: {
    fontSize: 17,
    fontWeight: "700",
  },
  closeBtn: {
    padding: spacing.xs,
  },
  warningBanner: {
    margin: spacing.sm,
    padding: spacing.sm,
    backgroundColor: "rgba(245, 158, 11, 0.12)",
    borderRadius: radius.xs,
    borderLeftWidth: 3,
    borderLeftColor: colors.warning,
  },
  infoBanner: {
    marginHorizontal: spacing.md,
    marginTop: spacing.xs,
    marginBottom: spacing.xs,
    padding: spacing.xs,
    backgroundColor: colors.surfaceSubtle,
    borderRadius: radius.xs,
  },
  loaderWrap: {
    padding: spacing.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  errorWrap: {
    padding: spacing.xl,
    alignItems: "center",
  },
  emptyWrap: {
    padding: spacing.xl,
    alignItems: "center",
  },
  pujaList: {
    paddingHorizontal: spacing.md,
    marginTop: spacing.xs,
  },
  pujaCard: {
    marginBottom: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.sm,
  },
  pujaCardConfigured: {
    borderColor: colors.primaryLight,
    borderWidth: 1.5,
  },
  cardTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: spacing.xs,
  },
  statusBadge: {
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    borderRadius: radius.xs,
  },
  badgeActive: {
    backgroundColor: "rgba(16, 185, 129, 0.1)",
  },
  badgeInactive: {
    backgroundColor: "rgba(107, 114, 128, 0.1)",
  },
  badgeUnconfigured: {
    backgroundColor: "rgba(245, 158, 11, 0.1)",
  },
  inputSection: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.xxs,
  },
  inputCol: {
    flex: 1,
  },
  toggleCol: {
    alignItems: "center",
    paddingLeft: spacing.xs,
  },
  inputLabel: {
    marginBottom: 2,
  },
  priceInput: {
    height: 40,
  },
  fieldError: {
    marginTop: 4,
  },
  fieldSuccess: {
    marginTop: 4,
  },
  cardActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginTop: spacing.xs,
  },
  saveBtn: {
    alignSelf: "flex-end",
  },
  footer: {
    padding: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
    backgroundColor: colors.surface,
  },
});

