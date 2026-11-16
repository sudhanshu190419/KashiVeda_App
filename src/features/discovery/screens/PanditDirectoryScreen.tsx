// src/features/discovery/screens/PanditDirectoryScreen.tsx
import React, { useEffect, useMemo, useState } from "react";
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { RouteProp, useNavigation, useRoute } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  AppBar,
  VInput,
  VTag,
  VCard,
  VAvatar,
  VText,
  VButton,
  RatingStars,
  VerificationBadge,
  VEmptyState as EmptyState,
} from "../../../shared/components/index.ts";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { formatCurrency } from "../../../shared/utils/formatters.ts";
import { useCustomerLocation } from "../../address/hooks/useCustomerLocation.ts";
import { LocationSelectorModal } from "../../address/components/LocationSelectorModal.tsx";
import { usePanditDirectory } from "../hooks/usePanditDirectory.ts";
import { ServiceMode } from "../types/discovery.ts";
import { PanditCard } from "../components/PanditCard.tsx";
import { sortPanditsCanonical } from "../utils/panditSorting.ts";

type PanditDirectoryRouteProp = RouteProp<CustomerStackParamList, "PanditDirectory">;
type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

export const PanditDirectoryScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const route = useRoute<PanditDirectoryRouteProp>();
  const { pujaServiceId, pujaName, serviceMode: initialMode } = route.params || {};

  const { colors, spacing, radii } = useTheme();
  const { language, pick } = useLanguage();
  const isHi = language === "hi";

  const [search, setSearch] = useState<string>("");
  const [selectedMode, setSelectedMode] = useState<ServiceMode | undefined>(initialMode);
  const [selectedInstitution, setSelectedInstitution] = useState<string>("all");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [locationModalVisible, setLocationModalVisible] = useState<boolean>(false);

  const {
    currentAddress,
    savedAddresses,
    locationLabel,
    coordinates: userCoords,
    city: userCity,
    loading: locationLoading,
    requestCurrentLocation,
    confirmAndSaveDetectedLocation,
    selectSavedAddress,
    saveManualAddress,
    refreshLocation,
  } = useCustomerLocation(isHi);

  const { pandits, loading, error, refresh } = usePanditDirectory({
    pujaServiceId,
    serviceMode: selectedMode,
    latitude: userCoords?.latitude,
    longitude: userCoords?.longitude,
    city: userCity || undefined,
    limit: 50,
    enabled: !locationLoading,
  });

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  const filteredPandits = useMemo(() => {
    const result = pandits.filter((p) => {
      // Institution filter
      if (selectedInstitution !== "all") {
        const bioLower = (p.bio || "").toLowerCase();
        if (selectedInstitution === "ssu" && !bioLower.includes("sampurnanand") && !bioLower.includes("ssu") && !bioLower.includes("सम्पूर्णानंद")) {
          return false;
        }
        if (selectedInstitution === "bhu" && !bioLower.includes("bhu") && !bioLower.includes("बीएचयू") && !bioLower.includes("काशी हिन्दू")) {
          return false;
        }
      }

      if (!search.trim()) return true;
      const query = search.toLowerCase();
      const nameMatch = p.display_name?.toLowerCase().includes(query);
      const langMatch = (p.languages || []).some((l) => l.toLowerCase().includes(query));
      const offeringMatch = (p.offering_names || []).some((o) => o.toLowerCase().includes(query));
      return nameMatch || langMatch || offeringMatch;
    });

    // Canonical distance-first sorting synchronized with Home and Migration 082
    return sortPanditsCanonical(result, userCoords);
  }, [pandits, selectedInstitution, search, userCoords]);

  const modes: { label: string; labelHi: string; value: ServiceMode | undefined }[] = [
    { label: "All Formats", labelHi: "सभी प्रारूप", value: undefined },
    { label: "Home", labelHi: "गृह पूजा", value: "home" },
    { label: "Temple", labelHi: "मंदिर", value: "temple" },
    { label: "Remote", labelHi: "ऑनलाइन", value: "remote" },
  ];

  const screenTitle = pujaName
    ? isHi
      ? `${pujaName} हेतु पुरोहित`
      : `Pandits for ${pujaName}`
    : isHi
    ? "वैदिक पंडित जी निर्देशिका"
    : "Vedic Pandit Ji Directory";

  const screenSubtitle = isHi
    ? "काशी के सत्यापित विद्वान पुरोहित"
    : "Verified Pandit Ji with authentic ritual lineage in Kashi";

  return (
    <ScreenWrapper
      safeArea="top"
      background="surfaceBase"
      testID="c-04-pandit-directory"
    >
      <AppBar
        title={screenTitle}
        subtitle={screenSubtitle}
        showBackButton={true}
        onBackPress={() => navigation.goBack()}
        locationBadge={locationLabel}
        onLocationPress={() => setLocationModalVisible(true)}
        includeSafeArea={false}
      />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: spacing.md,
          paddingTop: spacing.sm,
          paddingBottom: spacing.xxl,
        }}
        refreshControl={
          typeof (globalThis as any).process !== "undefined" &&
          (globalThis as any).process?.env?.NODE_ENV === "test"
            ? undefined
            : (
              <RefreshControl
                refreshing={isRefreshing}
                onRefresh={handleRefresh}
                tintColor={colors.brandPrimary}
                colors={[colors.brandPrimary]}
              />
            )
        }
      >
        {/* Search Input Bar */}
        <View style={{ marginBottom: spacing.sm }}>
          <VInput
            placeholder={
              isHi
                ? "पंडित जी का नाम, भाषा (हिंदी, संस्कृत) या अनुष्ठान खोजें..."
                : "Search by Pandit Ji name, language (Hindi, Sanskrit)..."
            }
            value={search}
            onChangeText={setSearch}
            leadingIcon={
              <Ionicons name="search" size={20} color={colors.textMuted} />
            }
            allowClear={true}
            onClear={() => setSearch("")}
          />
        </View>

        {/* Service Mode Filter Chips */}
        <View style={{ marginBottom: spacing.xs }}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: spacing.xs, paddingVertical: spacing.xxs }}
          >
            {modes.map((m) => {
              const isSelected = selectedMode === m.value;
              return (
                <VTag
                  key={m.label}
                  label={isHi ? m.labelHi : m.label}
                  variant="filter"
                  selected={isSelected}
                  onPress={() => setSelectedMode(m.value)}
                />
              );
            })}
          </ScrollView>
        </View>

        {/* Varanasi Institution Filter Chips */}
        <View style={{ marginBottom: spacing.md }}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: spacing.xs, paddingVertical: spacing.xxs }}
          >
            <VTag
              label={isHi ? "सभी संस्थान" : "All Institutions"}
              variant="filter"
              selected={selectedInstitution === "all"}
              onPress={() => setSelectedInstitution("all")}
            />
            <VTag
              label="संपूर्णानंद संस्कृत (SSU)"
              variant="filter"
              selected={selectedInstitution === "ssu"}
              onPress={() => setSelectedInstitution(selectedInstitution === "ssu" ? "all" : "ssu")}
            />
            <VTag
              label="BHU धर्म विज्ञान (SVDV)"
              variant="filter"
              selected={selectedInstitution === "bhu"}
              onPress={() => setSelectedInstitution(selectedInstitution === "bhu" ? "all" : "bhu")}
            />
          </ScrollView>
        </View>

        {/* Results Counter */}
        <View style={{ marginBottom: spacing.sm, flexDirection: "row", justifyContent: "space-between" }}>
          <VText variant="labelMedium" color="textMuted">
            {isHi
              ? `${filteredPandits.length} विद्वान पुरोहित उपलब्ध`
              : `${filteredPandits.length} verified scholars available`}
          </VText>
        </View>

        {/* Pandit List */}
        {filteredPandits.length === 0 ? (
          <EmptyState
            icon="person-outline"
            title="No Pandits Found"
            titleHi="कोई पुरोहित नहीं मिले"
            description={
              search
                ? `No pandits found matching "${search}". Try clearing search filters.`
                : "No verified pandits are currently available for this selection."
            }
            descriptionHi={
              search
                ? `"${search}" हेतु कोई पुरोहित नहीं मिले। कृपया अन्य शब्द खोजें।`
                : "इस चयन हेतु वर्तमान में कोई पुरोहित उपलब्ध नहीं हैं।"
            }
            actionLabel="Reset Filters"
            actionLabelHi="फ़िल्टर रीसेट करें"
            onActionPress={() => {
              setSearch("");
              setSelectedMode(undefined);
              setSelectedInstitution("all");
              refresh();
            }}
          />
        ) : (
          <View style={{ gap: spacing.md }}>
            {filteredPandits.map((pandit) => (
              <PanditCard
                key={pandit.id}
                pandit={pandit}
                onPress={() =>
                  navigation.navigate("PanditDetail", {
                    panditId: pandit.id,
                    panditName: pandit.display_name,
                  })
                }
              />
            ))}
          </View>
        )}
      </ScrollView>

      {/* Authoritative Customer Location Selector */}
      <LocationSelectorModal
        visible={locationModalVisible}
        onClose={() => setLocationModalVisible(false)}
        savedAddresses={savedAddresses}
        currentAddress={currentAddress}
        onSelectAddress={selectSavedAddress}
        onRequestCurrentLocation={requestCurrentLocation}
        onConfirmDetectedLocation={confirmAndSaveDetectedLocation}
        onSaveManualAddress={saveManualAddress}
      />
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerInfo: {
    flex: 1,
  },
  cardFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
});
