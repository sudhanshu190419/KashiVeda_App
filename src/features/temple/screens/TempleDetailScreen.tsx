// src/features/temple/screens/TempleDetailScreen.tsx
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { RouteProp, useNavigation, useRoute } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  AppBar,
  VCard,
  VText,
  VBadge,
  VButton,
  VDivider,
  EmptyState,
} from "../../../shared/components/index.ts";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { Temple } from "../../booking/types/booking.types.ts";
import { PujaService } from "../../discovery/types/discovery.ts";
import { bookingService } from "../../booking/services/bookingService.ts";
import { VARANASI_GHATS } from "../../../shared/constants/vedic.ts";

type TempleDetailRouteProp = RouteProp<CustomerStackParamList, "TempleDetail">;
type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

export const TempleDetailScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const route = useRoute<TempleDetailRouteProp>();
  const { templeId, templeName: initialName } = route.params || {};

  const { colors, spacing, radii } = useTheme();
  const { language, pick } = useLanguage();
  const isHi = language === "hi";

  const [temple, setTemple] = useState<Temple | null>(null);
  const [pujas, setPujas] = useState<PujaService[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadTempleData = useCallback(async (isRefresh = false) => {
    if (!templeId) {
      setError("No temple ID provided.");
      setLoading(false);
      return;
    }

    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const [templeData, templePujas] = await Promise.all([
        bookingService.fetchTempleById(templeId),
        bookingService.fetchPujasByTemple(templeId),
      ]);

      if (!templeData) {
        throw new Error("Temple details could not be found.");
      }

      setTemple(templeData);
      setPujas(templePujas);
    } catch (err: any) {
      setError(err?.message || "Failed to load temple sanctum information.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [templeId]);

  useEffect(() => {
    loadTempleData();
  }, [loadTempleData]);

  // Match authentic Varanasi Ghat info if name matches
  const matchedGhat = useMemo(() => {
    if (!temple?.name) return null;
    const lowerName = temple.name.toLowerCase();
    return VARANASI_GHATS.find((g) => lowerName.includes(g.nameEn.toLowerCase()) || lowerName.includes(g.id)) || null;
  }, [temple?.name]);

  const handleBookPuja = (puja: PujaService) => {
    if (!temple) return;
    navigation.navigate("BookingWizard", {
      pujaId: puja.id,
      pujaName: puja.name,
      serviceMode: "temple",
      templeId: temple.id,
      templeName: temple.name,
    });
  };

  if (loading && !refreshing) {
    return (
      <ScreenWrapper safeArea="all" scrollable={false} contentContainerStyle={styles.centerContainer}>
        <ActivityIndicator size="large" color={colors.brandPrimary} />
        <VText variant="bodyMedium" color={colors.textMuted} style={{ marginTop: spacing.md }}>
          {pick("गर्भगृह विवरण लोड हो रहा है...", "Loading temple sanctum details...")}
        </VText>
      </ScreenWrapper>
    );
  }

  if (error || !temple) {
    return (
      <ScreenWrapper safeArea="all" scrollable={false} contentContainerStyle={styles.centerContainer}>
        <EmptyState
          title={pick("मंदिर विवरण अनुपलब्ध", "Temple Unavailable")}
          description={error || "Could not retrieve temple details."}
          actionTitle={pick("वापस जाएं", "Go Back")}
          onAction={() => navigation.goBack()}
        />
      </ScreenWrapper>
    );
  }

  return (
    <ScreenWrapper
      safeArea="all"
      scrollable={true}
      refreshing={refreshing}
      onRefresh={() => loadTempleData(true)}
      headerComponent={
        <AppBar
          title={temple.name}
          subtitle={temple.city ? `${temple.city}, ${temple.state || "India"}` : undefined}
          showBrandGlyph={false}
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
        />
      }
      contentContainerStyle={[styles.container, { paddingBottom: spacing.xxl }]}
    >
      {/* Temple Sanctum Overview Card */}
      <VCard elevation={1} style={styles.overviewCard}>
        <View style={styles.headerRow}>
          <View style={[styles.templeHeroIconWrap, { backgroundColor: colors.surfaceSubtle }]}>
            <Ionicons name="business" size={32} color={colors.brandPrimary} />
          </View>
          <View style={styles.heroTextCol}>
            <VText variant="headlineSmall" style={styles.heroTempleName}>
              {temple.name}
            </VText>
            {temple.city && (
              <View style={styles.locationRow}>
                <Ionicons name="location" size={16} color={colors.brandPrimary} />
                <VText variant="bodyMedium" color={colors.textPrimary} style={{ marginLeft: 4 }}>
                  {temple.city}
                  {temple.state ? `, ${temple.state}` : ""}
                </VText>
              </View>
            )}
          </View>
        </View>

        {temple.address && (
          <View style={styles.addressBox}>
            <VText variant="caption" color={colors.textMuted} style={styles.addressLabel}>
              {pick("पवित्र स्थल पता", "Sanctum Address")}
            </VText>
            <VText variant="bodyMedium" color={colors.textPrimary}>
              {temple.address}
            </VText>
          </View>
        )}

        {matchedGhat && (
          <View style={[styles.ghatBadgeBox, { backgroundColor: colors.surfaceSubtle, borderColor: colors.borderDefault }]}>
            <Ionicons name="water-outline" size={18} color={colors.brandPrimary} style={{ marginRight: 8 }} />
            <View style={{ flex: 1 }}>
              <VText variant="labelMedium" color={colors.brandPrimary}>
                {isHi ? matchedGhat.nameHi : matchedGhat.nameEn}
              </VText>
              <VText variant="caption" color={colors.textMuted}>
                {isHi ? matchedGhat.significanceHi : matchedGhat.significanceEn}
              </VText>
            </View>
          </View>
        )}

        <View style={styles.badgeRow}>
          <VBadge
            variant="verified"
            color="success"
            label={pick("सत्यापित मंदिर ✓", "Verified Sanctum ✓")}
          />
          <VBadge
            variant="status"
            color="brand"
            label={pick("मंदिर दर्शन सेवा", "Temple Rituals Eligible")}
          />
        </View>
      </VCard>

      {/* Consecrated Rituals Section */}
      <View style={styles.ritualsSectionHeader}>
        <VText variant="titleMedium" style={styles.sectionTitle}>
          {pick("पवित्र अनुष्ठान एवं पूजाएं", "Consecrated Rituals & Pujas")}
        </VText>
        <VText variant="caption" color={colors.textMuted}>
          {pick(
            "इस मंदिर परिसर में स्वीकृत पुरोहितों द्वारा संपन्न होने वाली वैदिक पूजाएं",
            "Vedic ceremonies performed at this temple sanctum by consecrated priests"
          )}
        </VText>
      </View>

      {pujas.length === 0 ? (
        <VCard variant="outlined" style={styles.emptyRitualsCard}>
          <Ionicons name="flower-outline" size={36} color={colors.textMuted} style={{ marginBottom: 12 }} />
          <VText variant="titleMedium" align="center" style={{ marginBottom: 6 }}>
            {pick("कोई अनुष्ठान अभी उपलब्ध नहीं", "No Rituals Configured Yet")}
          </VText>
          <VText variant="caption" color={colors.textMuted} align="center" style={{ lineHeight: 20 }}>
            {pick(
              "वर्तमान में इस मंदिर परिसर में कोई अधिकृत पुरोहित अनुष्ठान सूचीबद्ध नहीं है। कृपया अन्य मंदिर देखें या गृह/ऑनलाइन पूजा का चयन करें।",
              "There are currently no approved priests offering rituals at this temple sanctum yet. Please explore other temples or choose Home/Online puja."
            )}
          </VText>
        </VCard>
      ) : (
        pujas.map((puja) => {
          return (
            <VCard key={puja.id} elevation={1} style={styles.pujaCard}>
              <View style={styles.pujaRow}>
                <View style={styles.pujaDetails}>
                  <VText variant="titleMedium" style={styles.pujaName}>
                    {puja.name}
                  </VText>
                  {puja.description && (
                    <VText variant="caption" color={colors.textMuted} numberOfLines={2} style={styles.pujaDesc}>
                      {puja.description}
                    </VText>
                  )}
                  <View style={styles.pujaMetaRow}>
                    {puja.default_duration_minutes && (
                      <View style={styles.metaItem}>
                        <Ionicons name="time-outline" size={14} color={colors.textMuted} />
                        <VText variant="caption" color={colors.textMuted} style={{ marginLeft: 4 }}>
                          {puja.default_duration_minutes} {pick("मिनट", "mins")}
                        </VText>
                      </View>
                    )}
                    {puja.category?.name && (
                      <View style={styles.metaItem}>
                        <Ionicons name="bookmark-outline" size={14} color={colors.textMuted} />
                        <VText variant="caption" color={colors.textMuted} style={{ marginLeft: 4 }}>
                          {puja.category.name}
                        </VText>
                      </View>
                    )}
                  </View>
                </View>

                <VButton
                  title="Book Ritual"
                  label={pick("बुक करें", "Book Ritual")}
                  variant="primary"
                  size="sm"
                  onPress={() => handleBookPuja(puja)}
                  style={styles.bookButton}
                  testID={`book-puja-btn-${puja.id}`}
                />
              </View>
            </VCard>
          );
        })
      )}
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  overviewCard: {
    padding: 20,
    marginBottom: 20,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 16,
  },
  templeHeroIconWrap: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 16,
  },
  heroTextCol: {
    flex: 1,
  },
  heroTempleName: {
    fontWeight: "700",
    marginBottom: 4,
  },
  locationRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  addressBox: {
    marginBottom: 14,
  },
  addressLabel: {
    marginBottom: 2,
  },
  ghatBadgeBox: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 16,
  },
  badgeRow: {
    flexDirection: "row",
    gap: 8,
  },
  ritualsSectionHeader: {
    marginBottom: 14,
  },
  sectionTitle: {
    fontWeight: "700",
    marginBottom: 4,
  },
  emptyRitualsCard: {
    padding: 24,
    alignItems: "center",
    borderRadius: 12,
  },
  pujaCard: {
    padding: 16,
    marginBottom: 12,
  },
  pujaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  pujaDetails: {
    flex: 1,
    marginRight: 12,
  },
  pujaName: {
    fontWeight: "600",
    marginBottom: 4,
  },
  pujaDesc: {
    marginBottom: 8,
    lineHeight: 18,
  },
  pujaMetaRow: {
    flexDirection: "row",
    gap: 12,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
  },
  bookButton: {
    minWidth: 100,
  },
});
