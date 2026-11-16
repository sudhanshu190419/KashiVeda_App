// src/features/temple/screens/TemplesScreen.tsx
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  AppBar,
  VCard,
  VText,
  VBadge,
  VButton,
  EmptyState,
} from "../../../shared/components/index.ts";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { Temple } from "../../booking/types/booking.types.ts";
import { bookingService } from "../../booking/services/bookingService.ts";

type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

export const TemplesScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const { colors, spacing, radii } = useTheme();
  const { language, pick } = useLanguage();
  const isHi = language === "hi";

  const [temples, setTemples] = useState<Temple[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedCity, setSelectedCity] = useState<string>("all");

  const loadTemples = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const data = await bookingService.fetchTemples();
      setTemples(data);
    } catch (err: any) {
      setError(err?.message || "Failed to load consecrated temples.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadTemples();
  }, [loadTemples]);

  // Derive distinct cities from actual database records
  const availableCities = useMemo(() => {
    const citiesSet = new Set<string>();
    temples.forEach((t) => {
      if (t.city && t.city.trim().length > 0) {
        citiesSet.add(t.city.trim());
      }
    });
    return ["all", ...Array.from(citiesSet).sort()];
  }, [temples]);

  // Filter temples by search query and selected city
  const filteredTemples = useMemo(() => {
    return temples.filter((temple) => {
      // City filter
      if (selectedCity !== "all") {
        if (!temple.city || temple.city.toLowerCase() !== selectedCity.toLowerCase()) {
          return false;
        }
      }

      // Search query filter
      if (searchQuery.trim().length > 0) {
        const query = searchQuery.trim().toLowerCase();
        const nameMatch = temple.name.toLowerCase().includes(query);
        const cityMatch = temple.city?.toLowerCase().includes(query) ?? false;
        const addressMatch = temple.address?.toLowerCase().includes(query) ?? false;
        if (!nameMatch && !cityMatch && !addressMatch) {
          return false;
        }
      }

      return true;
    });
  }, [temples, selectedCity, searchQuery]);

  const renderTempleCard = ({ item }: { item: Temple }) => {
    return (
      <VCard
        elevation={1}
        style={styles.templeCard}
        onPress={() =>
          navigation.navigate("TempleDetail", {
            templeId: item.id,
            templeName: item.name,
          })
        }
        testID={`temple-card-${item.id}`}
        accessible={true}
        accessibilityLabel={item.name}
      >
        <View style={styles.cardHeaderRow}>
          <View style={styles.titleWrap}>
            <View style={[styles.templeIconCircle, { backgroundColor: colors.surfaceSubtle }]}>
              <Ionicons name="business-outline" size={24} color={colors.brandPrimary} />
            </View>
            <View style={styles.nameContainer}>
              <VText variant="titleMedium" style={styles.templeName}>
                {item.name}
              </VText>
              {item.city && (
                <View style={styles.locationRow}>
                  <Ionicons name="location-outline" size={14} color={colors.textMuted} />
                  <VText variant="caption" color={colors.textMuted} style={styles.cityText}>
                    {item.city}
                    {item.state ? `, ${item.state}` : ""}
                  </VText>
                </View>
              )}
            </View>
          </View>
          <VBadge
            variant="status"
            color="success"
            label={pick("पवित्र धाम", "CONSECRATED")}
          />
        </View>

        {item.address && (
          <VText variant="caption" color={colors.textMuted} style={styles.addressText} numberOfLines={2}>
            {item.address}
          </VText>
        )}

        <View style={[styles.cardDivider, { backgroundColor: colors.borderDefault }]} />

        <View style={styles.cardFooterRow}>
          <VText variant="labelMedium" color={colors.brandPrimary} style={styles.actionPrompt}>
            {pick("दर्शन एवं अनुष्ठान देखें →", "View Sanctum & Rituals →")}
          </VText>
          <Ionicons name="chevron-forward" size={18} color={colors.brandPrimary} />
        </View>
      </VCard>
    );
  };

  return (
    <ScreenWrapper
      safeArea="all"
      scrollable={false}
      headerComponent={
        <AppBar
          title="Explore Temples"
          titleHi="पवित्र मंदिर दर्शन"
          subtitle={pick("प्रामाणिक तीर्थ एवं गर्भगृह अनुष्ठान", "Consecrated shrines, sanctums, and temple rituals")}
          showBrandGlyph={true}
        />
      }
      contentContainerStyle={styles.container}
    >
      {/* Search Bar */}
      <View style={[styles.searchBox, { backgroundColor: colors.surfaceCard, borderColor: colors.borderDefault }]}>
        <Ionicons name="search-outline" size={20} color={colors.textMuted} style={styles.searchIcon} />
        <TextInput
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder={pick("मंदिर या स्थान खोजें...", "Search temples by name or locality...")}
          placeholderTextColor={colors.textMuted}
          style={[styles.searchInput, { color: colors.textPrimary }]}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Search temples"
          testID="temple-search-input"
        />
        {searchQuery.length > 0 && (
          <Pressable onPress={() => setSearchQuery("")} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        )}
      </View>

      {/* City Filter Chips */}
      {availableCities.length > 2 && (
        <View style={styles.chipsContainer}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsScroll}
          >
            {availableCities.map((city) => {
              const isSelected = selectedCity.toLowerCase() === city.toLowerCase();
              const label = city === "all" ? pick("सभी शहर", "All Cities") : city;
              return (
                <Pressable
                  key={city}
                  onPress={() => setSelectedCity(city)}
                  style={[
                    styles.cityChip,
                    {
                      backgroundColor: isSelected ? colors.brandPrimary : colors.surfaceCard,
                      borderColor: isSelected ? colors.brandPrimary : colors.borderDefault,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`Filter by ${label}`}
                  accessibilityState={{ selected: isSelected }}
                >
                  <VText
                    variant="labelMedium"
                    color={isSelected ? colors.textOnPrimary : colors.textPrimary}
                  >
                    {label}
                  </VText>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* Content State: Loading, Error, Empty, or List */}
      {loading && !refreshing ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={colors.brandPrimary} />
          <VText variant="bodyMedium" color={colors.textMuted} style={{ marginTop: spacing.md }}>
            {pick("पवित्र मंदिर प्राप्त किए जा रहे हैं...", "Loading consecrated temples...")}
          </VText>
        </View>
      ) : error ? (
        <View style={styles.centerContainer}>
          <EmptyState
            title={pick("मंदिर लोड करने में त्रुटि", "Could not load temples")}
            description={error}
            actionTitle={pick("पुनः प्रयास करें", "Try Again")}
            onAction={() => loadTemples()}
          />
        </View>
      ) : filteredTemples.length === 0 ? (
        <View style={styles.centerContainer}>
          <EmptyState
            title={pick("कोई मंदिर नहीं मिला", "No Temples Found")}
            description={
              searchQuery.length > 0 || selectedCity !== "all"
                ? pick(
                    "आपके खोज मापदंड के अनुसार कोई मंदिर उपलब्ध नहीं है। कृपया फ़िल्टर बदलें।",
                    "No consecrated temples match your current search or city filter. Please adjust your filters."
                  )
                : pick(
                    "वर्तमान में कोई मंदिर सूचीबद्ध नहीं है।",
                    "There are currently no active consecrated temples in the directory."
                  )
            }
            actionTitle={
              searchQuery.length > 0 || selectedCity !== "all"
                ? pick("फ़िल्टर साफ़ करें", "Clear Filters")
                : pick("रीफ़्रेश करें", "Refresh")
            }
            onAction={() => {
              setSearchQuery("");
              setSelectedCity("all");
              loadTemples(true);
            }}
          />
        </View>
      ) : (
        <FlatList
          data={filteredTemples}
          keyExtractor={(item) => item.id}
          renderItem={renderTempleCard}
          contentContainerStyle={[styles.listContent, { paddingBottom: spacing.xxl }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadTemples(true)}
              tintColor={colors.brandPrimary}
              colors={[colors.brandPrimary]}
            />
          }
          showsVerticalScrollIndicator={false}
          testID="temples-flat-list"
        />
      )}
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 16,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 8,
    marginBottom: 10,
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    padding: 0,
  },
  chipsContainer: {
    marginBottom: 12,
  },
  chipsScroll: {
    flexDirection: "row",
    gap: 8,
  },
  cityChip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
  },
  listContent: {
    paddingTop: 4,
  },
  templeCard: {
    padding: 16,
    marginBottom: 14,
  },
  cardHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  titleWrap: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    marginRight: 10,
  },
  templeIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  nameContainer: {
    flex: 1,
  },
  templeName: {
    fontWeight: "700",
    marginBottom: 2,
  },
  locationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  cityText: {
    marginLeft: 2,
  },
  addressText: {
    marginTop: 10,
    lineHeight: 18,
  },
  cardDivider: {
    height: 1,
    marginVertical: 12,
  },
  cardFooterRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  actionPrompt: {
    fontWeight: "600",
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 20,
  },
});
