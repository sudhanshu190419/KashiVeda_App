// src/features/pandit/screens/PanditTemplesScreen.tsx
import React, { useCallback, useEffect, useState } from "react";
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
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import {
  Button,
  Card,
  Header,
  ScreenContainer,
  Text,
} from "../../../shared/components/ui/index.ts";
import { colors, radius, spacing, useTheme } from "../../../shared/theme/index.ts";
import { useAuth } from "../../auth/AuthContext.tsx";
import { Temple } from "../../booking/types/booking.types.ts";
import { panditTempleService } from "../services/panditTempleService.ts";
import { PanditTemplePujasModal } from "../components/PanditTemplePujasModal.tsx";
import { PanditAddTempleModal } from "../components/PanditAddTempleModal.tsx";
import {
  PanditTempleAssociation,
  PanditTempleEligiblePuja,
  TempleAdditionRequest,
} from "../types/temple.types.ts";

export const PanditTemplesScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const { panditProfile } = useAuth();
  const { colors: themeColors, isDark } = useTheme();

  const [associations, setAssociations] = useState<PanditTempleAssociation[]>([]);
  const [activeCatalog, setActiveCatalog] = useState<Temple[]>([]);
  const [eligiblePujas, setEligiblePujas] = useState<PanditTempleEligiblePuja[]>([]);
  const [additionRequests, setAdditionRequests] = useState<TempleAdditionRequest[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  // Modals
  const [showAddTempleModal, setShowAddTempleModal] = useState<boolean>(false);
  const [resubmitAssoc, setResubmitAssoc] = useState<PanditTempleAssociation | null>(null);
  const [preselectedTempleId, setPreselectedTempleId] = useState<string | null>(null);
  const [showSuggestModal, setShowSuggestModal] = useState<boolean>(false);
  const [showPricingModal, setShowPricingModal] = useState<boolean>(false);
  const [pricingModalAssoc, setPricingModalAssoc] = useState<PanditTempleAssociation | null>(null);

  // Suggest New Temple Form State
  const [newName, setNewName] = useState<string>("");
  const [newAddress, setNewAddress] = useState<string>("");
  const [newCity, setNewCity] = useState<string>("Varanasi");
  const [newState, setNewState] = useState<string>("Uttar Pradesh");
  const [submittingSuggest, setSubmittingSuggest] = useState<boolean>(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);

  const loadAll = async () => {
    if (!panditProfile?.id) return;
    try {
      setLoading(true);
      const [assocRes, catalogRes, reqRes, pujasRes] = await Promise.all([
        panditTempleService.fetchMyTempleAssociations(panditProfile.id),
        panditTempleService.fetchActiveTemples(),
        panditTempleService.fetchMyTempleRequests(panditProfile.id),
        panditTempleService.fetchTempleEligibleBasePujas(panditProfile.id),
      ]);
      setAssociations(assocRes);
      setActiveCatalog(catalogRes);
      setAdditionRequests(reqRes);
      setEligiblePujas(pujasRes);
    } catch (err: any) {
      Alert.alert("Error", err?.message || "Failed to load temple data.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Re-fetch affiliations and catalog whenever screen comes into focus
  useFocusEffect(
    useCallback(() => {
      if (panditProfile?.id) {
        loadAll();
      }
    }, [panditProfile?.id])
  );

  const handleSuggestTemple = async () => {
    if (!panditProfile?.id) return;
    if (!newName.trim()) {
      setSuggestError("Temple name is required.");
      return;
    }
    if (!newCity.trim()) {
      setSuggestError("City is required.");
      return;
    }

    setSubmittingSuggest(true);
    setSuggestError(null);
    try {
      await panditTempleService.requestNewTemple(panditProfile.id, {
        name: newName.trim(),
        address: newAddress.trim() || undefined,
        city: newCity.trim(),
        state: newState.trim() || "Uttar Pradesh",
      });
      Alert.alert(
        "Temple Submitted",
        "Your temple addition suggestion has been submitted. Once verified by administrators, it will be added to the directory."
      );
      setShowSuggestModal(false);
      setNewName("");
      setNewAddress("");
      loadAll();
    } catch (err: any) {
      setSuggestError(err?.message || "Failed to submit temple suggestion.");
    } finally {
      setSubmittingSuggest(false);
    }
  };

  const handleRemoveAssociation = (assocId: string, templeName: string) => {
    Alert.alert(
      "Remove Affiliation Request",
      `Are you sure you want to remove your affiliation with ${templeName}?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: async () => {
            try {
              await panditTempleService.removeTempleAssociation(assocId);
              loadAll();
            } catch (err: any) {
              Alert.alert("Error", err?.message || "Failed to remove affiliation.");
            }
          },
        },
      ]
    );
  };

  return (
    <ScreenContainer scrollable padded>
      <Header
        title="Temples I Serve At"
        subtitle="Manage your consecrated temple affiliations for Temple Puja bookings"
        onBack={() => navigation.goBack()}
      />

      {/* Action Buttons */}
      <View style={styles.actionRow}>
        <Button
          title="+ Add Another Temple"
          variant="primary"
          size="sm"
          onPress={() => {
            setResubmitAssoc(null);
            setPreselectedTempleId(null);
            setShowAddTempleModal(true);
          }}
          style={styles.actionBtn}
          testID="btn-add-another-temple"
        />
        <Button
          title="Suggest New Temple"
          variant="outline"
          size="sm"
          onPress={() => setShowSuggestModal(true)}
          style={styles.actionBtn}
        />
      </View>

      {loading ? (
        <View style={styles.loaderWrap}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text variant="body" color={colors.textSecondary} style={{ marginTop: 12 }}>
            Loading temple sanctums...
          </Text>
        </View>
      ) : (
        <View style={styles.content}>
          {/* Active / Requested Affiliations */}
          <Text variant="h3" style={styles.sectionTitle}>
            My Temple Affiliations ({associations.length})
          </Text>

          {associations.length === 0 ? (
            <Card variant="outlined" style={styles.emptyCard}>
              <Text variant="bodyMedium" color={colors.textSecondary} style={styles.emptyText}>
                You have not registered any temple affiliations yet.
              </Text>
              <Text variant="caption" color={colors.textSecondary} style={styles.emptySubtext}>
                Tap &quot;+ Add Another Temple&quot; to choose from active temples in Varanasi, Ayodhya, and Kashi kshetra.
              </Text>
            </Card>
          ) : (
            associations.map((assoc) => {
              const templeName = assoc.temple?.name || "Consecrated Temple";
              const templeCity = assoc.temple?.city || "Varanasi";
              const templeAddr = assoc.temple?.address;

              let statusColor: string = colors.warning;
              let statusLabel = "Pending Review";
              let badgeBg = "rgba(245, 158, 11, 0.1)";

              if (assoc.status === "approved") {
                statusColor = colors.success;
                statusLabel = "Approved & Active";
                badgeBg = "rgba(16, 185, 129, 0.1)";
              } else if (assoc.status === "rejected") {
                statusColor = colors.error;
                statusLabel = "Rejected";
                badgeBg = "rgba(239, 68, 68, 0.1)";
              }

              return (
                <Card key={assoc.id} variant="elevated" style={styles.assocCard}>
                  <View style={styles.cardHeaderRow}>
                    <View style={styles.templeIconCircle}>
                      <Text style={{ fontSize: 18 }}>🏛️</Text>
                    </View>
                    <View style={styles.templeInfo}>
                      <Text variant="bodyMedium" style={styles.templeTitle}>
                        {templeName}
                      </Text>
                      <Text variant="caption" color={colors.textSecondary}>
                        {templeAddr ? `${templeAddr}, ` : ""}{templeCity}
                      </Text>
                    </View>
                    <View style={[styles.statusBadge, { backgroundColor: badgeBg }]}>
                      <Text variant="captionMedium" style={{ color: statusColor }}>
                        {statusLabel}
                      </Text>
                    </View>
                  </View>

                  {/* Approved Temple Action: Configure Pricing */}
                  {assoc.status === "approved" && assoc.is_active && (
                    <View style={styles.cardFooterRow}>
                      <Text variant="caption" color={colors.textSecondary}>
                        Sanctum Rituals &amp; Dakshina
                      </Text>
                      <TouchableOpacity
                        onPress={() => {
                          setPricingModalAssoc(assoc);
                          setShowPricingModal(true);
                        }}
                        style={styles.configurePricingBtn}
                        activeOpacity={0.7}
                      >
                        <Text variant="captionMedium" color={colors.primary} style={{ fontWeight: "700" }}>
                          Configure Puja Pricing &gt;
                        </Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {/* Proposed Rituals Preview (Pending or Rejected) */}
                  {(assoc.status === "pending" || assoc.status === "rejected") &&
                    assoc.staged_offerings &&
                    Object.keys(assoc.staged_offerings).length > 0 && (
                      <View style={styles.offeringsPreviewBox}>
                        <Text
                          variant="captionMedium"
                          color={assoc.status === "pending" ? colors.primary : themeColors.textMuted}
                          style={{ fontWeight: "700", marginBottom: 4 }}
                        >
                          {assoc.status === "pending" ? "Proposed Ritual Offerings" : "Previously Proposed"}{" "}
                          ({Object.keys(assoc.staged_offerings).length} {Object.keys(assoc.staged_offerings).length === 1 ? "Ritual" : "Rituals"}):
                        </Text>
                        {Object.entries(assoc.staged_offerings).map(([pujaId, price]) => {
                          const puja = eligiblePujas.find((p) => p.puja_service_id === pujaId);
                          return (
                            <View key={pujaId} style={styles.offeringPreviewRow}>
                              <Text
                                variant="caption"
                                color={assoc.status === "pending" ? themeColors.textPrimary : themeColors.textMuted}
                                style={{ flex: 1 }}
                              >
                                • {puja?.puja_service?.name || "Vedic Ritual"}
                              </Text>
                              <Text
                                variant="captionMedium"
                                color={assoc.status === "pending" ? colors.primary : themeColors.textMuted}
                                style={{ fontWeight: "700", fontFamily: "monospace" }}
                              >
                                ₹{Number(price).toLocaleString("en-IN")}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    )}

                  {/* Rejected State: Feedback + Resubmit Button */}
                  {assoc.status === "rejected" && (
                    <View style={styles.rejectedCardFooter}>
                      {assoc.rejection_reason && (
                        <View style={styles.rejectionBox}>
                          <Text variant="captionMedium" color={colors.error}>
                            Feedback: {assoc.rejection_reason}
                          </Text>
                        </View>
                      )}
                      <View style={styles.cardFooterRow}>
                        <TouchableOpacity
                          onPress={() => handleRemoveAssociation(assoc.id, templeName)}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                          <Text variant="captionMedium" color={colors.textSecondary}>
                            Dismiss Request
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => {
                            setResubmitAssoc(assoc);
                            setShowAddTempleModal(true);
                          }}
                          style={styles.resubmitBtn}
                          activeOpacity={0.7}
                          testID={`resubmit-temple-request-${assoc.id}`}
                        >
                          <Text variant="captionMedium" color="#FFFFFF" style={{ fontWeight: "700" }}>
                            Resubmit Request ↺
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}

                  {/* Pending State: Awaiting Approval + Cancel Option */}
                  {assoc.status === "pending" && (
                    <View style={styles.cardFooterRow}>
                      <Text variant="caption" color={colors.textSecondary}>
                        Awaiting Administrator Approval
                      </Text>
                      <TouchableOpacity
                        onPress={() => handleRemoveAssociation(assoc.id, templeName)}
                      >
                        <Text variant="captionMedium" color={colors.error}>
                          Cancel Request
                        </Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </Card>
              );
            })
          )}

          {/* Submitted Temple Addition Suggestions */}
          {additionRequests.length > 0 && (
            <View style={{ marginTop: spacing.lg }}>
              <Text variant="h3" style={styles.sectionTitle}>
                Suggested Temple Additions ({additionRequests.length})
              </Text>
              {additionRequests.map((req) => {
                const existingAssocForSuggested = req.created_temple_id
                  ? associations.find((a) => a.temple_id === req.created_temple_id)
                  : undefined;

                return (
                  <Card key={req.id} variant="outlined" style={styles.requestCard}>
                    <View style={styles.requestRow}>
                      <View style={{ flex: 1 }}>
                        <Text variant="bodyMedium">{req.name}</Text>
                        <Text variant="caption" color={colors.textSecondary}>
                          {req.address ? `${req.address}, ` : ""}{req.city}, {req.state}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.statusBadge,
                          {
                            backgroundColor:
                              req.status === "approved"
                                ? "rgba(16, 185, 129, 0.1)"
                                : req.status === "rejected"
                                ? "rgba(239, 68, 68, 0.1)"
                                : "rgba(245, 158, 11, 0.1)",
                          },
                        ]}
                      >
                        <Text
                          variant="captionMedium"
                          style={{
                            color:
                              req.status === "approved"
                                ? colors.success
                                : req.status === "rejected"
                                ? colors.error
                                : colors.warning,
                          }}
                        >
                          {req.status === "approved"
                            ? "Approved for Catalog"
                            : req.status === "rejected"
                            ? "Declined"
                            : "In Review"}
                        </Text>
                      </View>
                    </View>
                    {req.rejection_reason && (
                      <Text variant="caption" color={colors.error} style={{ marginTop: 4 }}>
                        Reason: {req.rejection_reason}
                      </Text>
                    )}
                    {req.status === "approved" && !existingAssocForSuggested && (
                      <View style={styles.approvedSuggestionActionRow}>
                        <Text variant="caption" color={colors.textSecondary} style={{ flex: 1, marginRight: spacing.xs }}>
                          Temple registered! Configure Pujas to request your affiliation.
                        </Text>
                        <TouchableOpacity
                          onPress={() => {
                            setResubmitAssoc(null);
                            setPreselectedTempleId(req.created_temple_id || null);
                            setShowAddTempleModal(true);
                          }}
                          style={styles.configureSuggestionBtn}
                          activeOpacity={0.7}
                          testID={`btn-configure-approved-temple-${req.id}`}
                        >
                          <Text variant="captionMedium" color="#FFFFFF" style={{ fontWeight: "700" }}>
                            Configure Offerings &amp; Request Affiliation →
                          </Text>
                        </TouchableOpacity>
                      </View>
                    )}
                    {req.status === "approved" && existingAssocForSuggested && (
                      <View style={{ marginTop: 6, paddingTop: 4, borderTopWidth: 1, borderTopColor: colors.border }}>
                        <Text variant="caption" color={colors.textSecondary}>
                          Affiliation Status:{" "}
                          <Text
                            variant="captionMedium"
                            style={{
                              color:
                                existingAssocForSuggested.status === "approved"
                                  ? colors.success
                                  : existingAssocForSuggested.status === "rejected"
                                  ? colors.error
                                  : colors.warning,
                              fontWeight: "700",
                            }}
                          >
                            {existingAssocForSuggested.status === "approved"
                              ? "Approved & Active"
                              : existingAssocForSuggested.status === "rejected"
                              ? "Rejected"
                              : "Pending Review"}
                          </Text>
                        </Text>
                      </View>
                    )}
                  </Card>
                );
              })}
            </View>
          )}
        </View>
      )}

      {/* Modal: Request Association or Resubmit Rejected Association */}
      <PanditAddTempleModal
        visible={showAddTempleModal}
        activeCatalog={activeCatalog}
        eligiblePujas={eligiblePujas}
        existingAssociations={associations}
        existingAssociationForResubmit={resubmitAssoc}
        initialTempleId={preselectedTempleId}
        onClose={() => {
          setShowAddTempleModal(false);
          setResubmitAssoc(null);
          setPreselectedTempleId(null);
        }}
        onSuccess={() => {
          setPreselectedTempleId(null);
          loadAll();
        }}
        onSuggestNewTemple={() => setShowSuggestModal(true)}
      />

      {/* Modal: Suggest New Temple */}
      <Modal
        visible={showSuggestModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowSuggestModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text variant="h3" style={styles.modalTitle}>
              Suggest New Temple
            </Text>
            <Text variant="caption" color={colors.textSecondary} style={styles.modalSubtitle}>
              If a consecrated temple is missing from the directory, submit its details for administrative verification.
            </Text>

            {suggestError && (
              <View style={styles.errorBox}>
                <Text variant="caption" color={colors.error}>
                  {suggestError}
                </Text>
              </View>
            )}

            <View style={styles.formGroup}>
              <Text variant="captionMedium" style={styles.fieldLabel}>
                Temple Name *
              </Text>
              <TextInput
                value={newName}
                onChangeText={setNewName}
                placeholder="e.g. Sankat Mochan Hanuman Temple"
                placeholderTextColor={colors.textSecondary}
                style={styles.textInput}
              />
            </View>

            <View style={styles.formGroup}>
              <Text variant="captionMedium" style={styles.fieldLabel}>
                Address / Ghat
              </Text>
              <TextInput
                value={newAddress}
                onChangeText={setNewAddress}
                placeholder="e.g. Saket Nagar, Nagwa"
                placeholderTextColor={colors.textSecondary}
                style={styles.textInput}
              />
            </View>

            <View style={styles.formRow}>
              <View style={[styles.formGroup, { flex: 1, marginRight: 8 }]}>
                <Text variant="captionMedium" style={styles.fieldLabel}>
                  City *
                </Text>
                <TextInput
                  value={newCity}
                  onChangeText={setNewCity}
                  placeholder="Varanasi"
                  placeholderTextColor={colors.textSecondary}
                  style={styles.textInput}
                />
              </View>
              <View style={[styles.formGroup, { flex: 1 }]}>
                <Text variant="captionMedium" style={styles.fieldLabel}>
                  State
                </Text>
                <TextInput
                  value={newState}
                  onChangeText={setNewState}
                  placeholder="Uttar Pradesh"
                  placeholderTextColor={colors.textSecondary}
                  style={styles.textInput}
                />
              </View>
            </View>

            <View style={styles.modalBtnRow}>
              <Button
                title="Cancel"
                variant="outline"
                size="sm"
                onPress={() => setShowSuggestModal(false)}
                style={{ flex: 1, marginRight: spacing.sm }}
              />
              <Button
                title={submittingSuggest ? "Submitting..." : "Submit Suggestion"}
                variant="primary"
                size="sm"
                onPress={handleSuggestTemple}
                disabled={submittingSuggest}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal: Configure Temple-Specific Puja Pricing */}
      {pricingModalAssoc && (
        <PanditTemplePujasModal
          visible={showPricingModal}
          temple={
            pricingModalAssoc.temple
              ? ({
                  id: pricingModalAssoc.temple_id,
                  name: pricingModalAssoc.temple.name,
                  address: pricingModalAssoc.temple.address || undefined,
                  city: pricingModalAssoc.temple.city,
                  state: pricingModalAssoc.temple.state || "Uttar Pradesh",
                  is_active: true,
                } as Temple)
              : null
          }
          association={pricingModalAssoc}
          panditId={panditProfile?.id || pricingModalAssoc.pandit_id || ""}
          onClose={() => {
            setShowPricingModal(false);
            setPricingModalAssoc(null);
          }}
          onSaved={() => {
            loadAll();
          }}
        />
      )}
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  actionRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  actionBtn: {
    flex: 1,
  },
  loaderWrap: {
    padding: spacing.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    paddingBottom: spacing.xxl,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
  emptyCard: {
    padding: spacing.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: {
    textAlign: "center",
    marginBottom: 4,
  },
  emptySubtext: {
    textAlign: "center",
  },
  assocCard: {
    marginBottom: spacing.sm,
    padding: spacing.md,
  },
  cardHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  templeIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(245, 158, 11, 0.1)",
    alignItems: "center",
    justifyContent: "center",
    marginRight: spacing.sm,
  },
  templeInfo: {
    flex: 1,
  },
  templeTitle: {
    fontWeight: "700",
    color: colors.textPrimary,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.full,
  },
  rejectionBox: {
    marginTop: spacing.sm,
    padding: spacing.xs,
    backgroundColor: "rgba(239, 68, 68, 0.08)",
    borderRadius: radius.sm,
  },
  cardFooterRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  configurePricingBtn: {
    paddingVertical: 4,
    paddingHorizontal: spacing.xs,
  },
  requestCard: {
    padding: spacing.sm,
    marginBottom: spacing.xs,
  },
  requestRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "flex-end",
  },
  modalContent: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.lg,
    maxHeight: "85%",
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "700",
    marginBottom: 4,
  },
  modalSubtitle: {
    marginBottom: spacing.md,
  },
  modalList: {
    marginVertical: spacing.sm,
  },
  templeSelectItem: {
    flexDirection: "row",
    alignItems: "center",
    padding: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.xs,
  },
  templeSelectItemSelected: {
    borderColor: colors.primary,
    backgroundColor: "rgba(245, 158, 11, 0.06)",
  },
  radioCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  radioCircleSelected: {
    borderColor: colors.primary,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.primary,
  },
  modalBtnRow: {
    flexDirection: "row",
    marginTop: spacing.md,
  },
  formGroup: {
    marginBottom: spacing.sm,
  },
  formRow: {
    flexDirection: "row",
  },
  fieldLabel: {
    marginBottom: 4,
    color: colors.textPrimary,
  },
  textInput: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    color: colors.textPrimary,
    backgroundColor: colors.background,
    fontSize: 14,
  },
  errorBox: {
    padding: spacing.xs,
    backgroundColor: "rgba(239, 68, 68, 0.1)",
    borderRadius: radius.sm,
    marginBottom: spacing.sm,
  },
  offeringsPreviewBox: {
    marginTop: spacing.sm,
    padding: spacing.sm,
    backgroundColor: "rgba(150, 150, 150, 0.08)",
    borderRadius: radius.sm,
  },
  offeringPreviewRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 2,
  },
  rejectedCardFooter: {
    marginTop: spacing.xs,
  },
  resubmitBtn: {
    backgroundColor: colors.primary,
    paddingVertical: 6,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  approvedSuggestionActionRow: {
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    flexDirection: "column",
    gap: 6,
  },
  configureSuggestionBtn: {
    backgroundColor: colors.primary,
    paddingVertical: 8,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
});
