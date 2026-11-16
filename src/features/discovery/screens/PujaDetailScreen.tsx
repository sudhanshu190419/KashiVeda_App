// src/features/discovery/screens/PujaDetailScreen.tsx
import React, { useMemo, useState } from "react";
import {
  Image,
  Platform,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { RouteProp, useNavigation, useRoute } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  AppBar,
  VText,
  VCard,
  StickyBottomBar,
  VEmptyState as EmptyState,
} from "../../../shared/components/index.ts";
import { Ionicons, MaterialCommunityIcons } from "../../../shared/components/icons/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { formatCurrency } from "../../../shared/utils/formatters.ts";
import { usePujaDetail } from "../hooks/usePujaDetail.ts";
import { ServiceMode } from "../types/discovery.ts";
import {
  DEFAULT_PUJA_BENEFITS,
  getPujaImageSource,
  resolvePujaBenefit,
  resolvePujaDuration,
} from "../components/PujaCard.tsx";

type PujaDetailRouteProp = RouteProp<CustomerStackParamList, "PujaDetail">;
type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

export const PujaDetailScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const route = useRoute<PujaDetailRouteProp>();
  const { pujaId, pujaName, serviceMode: initialMode } = route.params;

  const { colors, spacing, radii } = useTheme();
  const { language } = useLanguage();
  const isHi = language === "hi";

  const [selectedMode, setSelectedMode] = useState<ServiceMode | undefined>(initialMode);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [isFavorite, setIsFavorite] = useState(false);

  const {
    puja,
    samagriPackages,
    modePrices,
    loading,
    error,
    refresh,
  } = usePujaDetail(pujaId);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleShare = async () => {
    try {
      await Share.share({
        title: puja?.name || pujaName || "Kashi Veda Puja",
        message: isHi
          ? `${puja?.name || pujaName} • काशी वेदा पर वैदिक अनुष्ठान। विवरण देखें: https://kashiveda.org/pujas/${pujaId}`
          : `${puja?.name || pujaName} • Vedic Puja on Kashi Veda. View details: https://kashiveda.org/pujas/${pujaId}`,
      });
    } catch {
      // Ignored
    }
  };

  const duration = puja?.default_duration_minutes || resolvePujaDuration(puja || ({ name: pujaName } as any));
  const benefitText = useMemo(() => {
    const nameLower = (puja?.name || pujaName || "").toLowerCase();
    for (const [key, val] of Object.entries(DEFAULT_PUJA_BENEFITS)) {
      if (nameLower.includes(key)) {
        return isHi ? val.hi : val.en;
      }
    }
    return resolvePujaBenefit(puja || ({ name: pujaName } as any), isHi);
  }, [puja, pujaName, isHi]);
  const imageSource = getPujaImageSource(puja || ({ name: pujaName } as any), (puja as any)?.image_url);

  const auspiciousFor = useMemo(() => {
    const nameLower = (puja?.name || pujaName || "").toLowerCase();
    if (nameLower.includes("griha") || nameLower.includes("vastu")) return isHi ? "गृह एवं परिवार" : "Home & Family";
    if (nameLower.includes("rudra") || nameLower.includes("shiva")) return isHi ? "आरोग्य एवं सुरक्षा" : "Health & Protection";
    if (nameLower.includes("lakshmi") || nameLower.includes("dhan")) return isHi ? "धन एवं समृद्धि" : "Wealth & Growth";
    if (nameLower.includes("ganesh") || nameLower.includes("vinayak")) return isHi ? "नूतन कार्य सिद्धि" : "New Beginnings";
    if (nameLower.includes("satyanarayan") || nameLower.includes("katha")) return isHi ? "परिवार एवं सुख" : "Family Harmony";
    if (nameLower.includes("navgrah") || nameLower.includes("shanti")) return isHi ? "ग्रह दोष शांति" : "Planetary Peace";
    return isHi ? "गृह एवं परिवार" : "Home & Family";
  }, [puja?.name, pujaName, isHi]);

  const aboutDescription = useMemo(() => {
    if (puja?.description && puja.description.trim().length > 35) {
      return puja.description;
    }
    const name = puja?.name || pujaName || (isHi ? "यह पूजा" : "Griha Test");
    if (isHi) {
      return `${name} एक शास्त्रसम्मत वैदिक अनुष्ठान है, जो घर से नकारात्मक ऊर्जा को दूर कर सुख, शांति एवं सकारात्मकता का संचार करता है तथा परिवार के लिए उत्तम स्वास्थ्य एवं समृद्धि का वातावरण निर्मित करता है।`;
    }
    return `${name} is a Vedic ritual performed to remove negative energies from your home, bring peace, harmony, and positivity, and create a healthy and prosperous environment for your family.`;
  }, [puja?.description, puja?.name, pujaName, isHi]);

  const benefitsList = useMemo(() => {
    const nameLower = (puja?.name || pujaName || "").toLowerCase();
    if (nameLower.includes("rudra") || nameLower.includes("shiva")) {
      return [
        { id: "b1", icon: "shield-checkmark-outline", label: isHi ? "बाधा\nनिवारण" : "Removes\nObstacles" },
        { id: "b2", icon: "heart-outline", label: isHi ? "उत्तम\nस्वास्थ्य" : "Promotes\nGood Health" },
        { id: "b3", icon: "sparkles-outline", label: isHi ? "मानसिक\nशांति" : "Brings Peace\n& Harmony" },
        { id: "b4", icon: "flower-outline", label: isHi ? "शिव\nकृपा" : "Attracts\nProsperity" },
      ];
    }
    if (nameLower.includes("lakshmi")) {
      return [
        { id: "b1", icon: "flower-outline", label: isHi ? "समृद्धि\nआकर्षण" : "Attracts\nProsperity" },
        { id: "b2", icon: "trending-up-outline", label: isHi ? "आर्थिक\nवृद्धि" : "Financial\nGrowth" },
        { id: "b3", icon: "home-outline", label: isHi ? "गृह\nशांति" : "Brings Peace\n& Harmony" },
        { id: "b4", icon: "shield-checkmark-outline", label: isHi ? "दोष\nनिवारण" : "Removes\nHardships" },
      ];
    }
    return [
      { id: "b1", icon: "home-outline", label: isHi ? "वास्तु दोष\nनिवारण" : "Removes\nVastu Dosh" },
      { id: "b2", icon: "shield-checkmark-outline", label: isHi ? "शांति एवं\nसद्भाव" : "Brings Peace\n& Harmony" },
      { id: "b3", icon: "heart-outline", label: isHi ? "उत्तम\nस्वास्थ्य" : "Promotes\nGood Health" },
      { id: "b4", icon: "flower-outline", label: isHi ? "समृद्धि\nआकर्षण" : "Attracts\nProsperity" },
    ];
  }, [puja?.name, pujaName, isHi]);

  const pujaIncludesList = useMemo(() => {
    if (isHi) {
      return [
        "योग्य एवं सत्यापित पुरोहित द्वारा पूर्ण वैदिक अनुष्ठान",
        "समस्त आवश्यक पूजन सामग्री एवं शास्त्रोक्त व्यवस्था",
        "वैदिक परंपरानुसार मंत्रोच्चार एवं संकल्प विधान",
      ];
    }
    return [
      "Complete Vedic ritual by a qualified Pandit",
      "All essential puja samagri and arrangements",
      "Mantras and sankalp as per Vedic traditions",
    ];
  }, [isHi]);

  if (!puja && !loading) {
    return (
      <ScreenWrapper safeArea="top" background="surfaceBase">
        <AppBar
          title={isHi ? "पूजा विवरण" : "Puja Details"}
          titleHi="पूजा विवरण"
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
        />
        <EmptyState
          icon="alert-circle-outline"
          title={isHi ? "पूजा नहीं मिली" : "Puja Not Found"}
          titleHi="पूजा नहीं मिली"
          description={error || (isHi ? "इस पूजा का विवरण उपलब्ध नहीं है।" : "Could not find details for this puja.")}
          actionLabel={isHi ? "पुनः प्रयास करें" : "Retry"}
          actionLabelHi="पुनः प्रयास करें"
          onActionPress={refresh}
        />
      </ScreenWrapper>
    );
  }

  const effectiveMode =
    selectedMode && puja?.allowed_modes?.includes(selectedMode)
      ? selectedMode
      : initialMode && puja?.allowed_modes?.includes(initialMode)
      ? initialMode
      : puja?.allowed_modes?.length === 1
      ? puja.allowed_modes[0]
      : undefined;

  const buttonTitle =
    effectiveMode === "remote"
      ? (isHi ? "ऑनलाइन पूजा बुक करें" : "Schedule Online Puja")
      : effectiveMode === "home"
      ? (isHi ? "गृह पूजा बुक करें" : "Schedule Home Puja")
      : effectiveMode === "temple"
      ? (isHi ? "मंदिर पूजा बुक करें" : "Schedule Temple Puja")
      : (isHi ? "पूजा बुक करें" : "Schedule Puja");

  const effectivePrice =
    effectiveMode === "home"
      ? modePrices?.home
      : effectiveMode === "temple"
      ? modePrices?.temple
      : effectiveMode === "remote"
      ? modePrices?.remote
      : puja?.starting_price || undefined;

  return (
    <ScreenWrapper
      safeArea="top"
      background="surfaceBase"
      footerComponent={
        effectiveMode ? (
          <StickyBottomBar
            summarySlot={
              effectivePrice ? (
                <View style={styles.summaryRow}>
                  <View>
                    <VText variant="caption" style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: 0.8, fontWeight: "700", color: "#564338" }}>
                      {`${effectiveMode.toUpperCase()} SERVICE DAKSHINA`}
                    </VText>
                    <VText variant="titleMedium" weight="700" style={{ fontSize: 18, color: "#8B2500", marginTop: 2 }}>
                      {formatCurrency(effectivePrice)}
                    </VText>
                  </View>
                  <View
                    style={[
                      styles.escrowBadge,
                      {
                        backgroundColor: "#FAF2ED",
                        borderColor: "#EDE4D5",
                        borderWidth: 1,
                        borderRadius: radii.full,
                        paddingHorizontal: spacing.sm,
                        paddingVertical: 3,
                      },
                    ]}
                  >
                    <Ionicons name="shield-checkmark" size={12} color="#065F46" />
                    <VText variant="caption" weight="600" style={{ fontSize: 10, color: "#065F46", marginLeft: 4 }}>
                      {isHi ? "100% एस्क्रो सुरक्षित" : "100% Escrow Protected"}
                    </VText>
                  </View>
                </View>
              ) : (
                <View style={styles.summaryRow}>
                  <View>
                    <VText variant="caption" style={{ fontSize: 10, textTransform: "uppercase", letterSpacing: 0.8, fontWeight: "700", color: "#564338" }}>
                      {`${effectiveMode.toUpperCase()} SERVICE DAKSHINA`}
                    </VText>
                    <VText variant="titleMedium" weight="700" style={{ fontSize: 15, color: "#8B2500", marginTop: 2 }}>
                      {isHi ? "परामर्शानुसार दक्षिणा" : "Dakshina on booking"}
                    </VText>
                  </View>
                  <View
                    style={[
                      styles.escrowBadge,
                      {
                        backgroundColor: "#FAF2ED",
                        borderColor: "#EDE4D5",
                        borderWidth: 1,
                        borderRadius: radii.full,
                        paddingHorizontal: spacing.sm,
                        paddingVertical: 3,
                      },
                    ]}
                  >
                    <Ionicons name="shield-checkmark" size={12} color="#065F46" />
                    <VText variant="caption" weight="600" style={{ fontSize: 10, color: "#065F46", marginLeft: 4 }}>
                      {isHi ? "100% एस्क्रो सुरक्षित" : "100% Escrow Protected"}
                    </VText>
                  </View>
                </View>
              )
            }
            primaryLabel={buttonTitle}
            onPrimaryPress={() =>
              navigation.navigate("BookingWizard", {
                pujaId: puja?.id || pujaId,
                pujaName: puja?.name || pujaName,
                serviceMode: effectiveMode,
              })
            }
          />
        ) : undefined
      }
      testID="c-06-puja-detail"
    >
      <AppBar
        title={isHi ? "पूजा विवरण" : "Puja Details"}
        titleHi="पूजा विवरण"
        showBackButton={true}
        onBackPress={() => navigation.goBack()}
        rightComponent={
          <View style={styles.headerRightActions}>
            <TouchableOpacity
              onPress={() => setIsFavorite((prev) => !prev)}
              accessibilityRole="button"
              accessibilityLabel={isFavorite ? "Remove from favorites" : "Add to favorites"}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={styles.headerIconButton}
            >
              <Ionicons
                name={isFavorite ? "heart" : "heart-outline"}
                size={22}
                color={isFavorite ? "#DC2626" : "#1E1B18"}
              />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleShare}
              accessibilityRole="button"
              accessibilityLabel="Share puja details"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={styles.headerIconButton}
            >
              <Ionicons name="share-social-outline" size={22} color="#1E1B18" />
            </TouchableOpacity>
          </View>
        }
        includeSafeArea={false}
      />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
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
        {/* 1. Hero Image Banner Card */}
        <View style={styles.heroCardContainer}>
          {!imgFailed && imageSource ? (
            <Image
              source={imageSource}
              style={styles.heroImage}
              resizeMode="cover"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <View style={styles.heroFallback}>
              <MaterialCommunityIcons
                name="temple-hindu"
                size={48}
                color={colors.brandPrimary}
                style={{ opacity: 0.35 }}
              />
            </View>
          )}
        </View>

        {/* 2. Title & Subtitle */}
        <View style={styles.titleContainer}>
          <VText
            variant="headlineMedium"
            weight="700"
            style={styles.pujaTitle}
          >
            {puja?.name || pujaName || (isHi ? "गृह पूजा" : "Griha Test")}
          </VText>
          <VText style={styles.pujaSubtitle}>
            {benefitText}
          </VText>
        </View>

        {/* 3. Three-Stat Strip */}
        <View style={styles.statStrip}>
          <View style={styles.statCol}>
            <Ionicons name="time-outline" size={18} color="#C85A17" />
            <VText style={styles.statSingleText}>{`${duration} mins`}</VText>
          </View>

          <View style={styles.statDivider} />

          <View style={styles.statCol}>
            <Ionicons name="leaf-outline" size={18} color="#C85A17" />
            <View style={{ marginLeft: 6 }}>
              <VText style={styles.statLabel}>{isHi ? "शुभ फल" : "Auspicious for"}</VText>
              <VText style={styles.statValue}>{auspiciousFor}</VText>
            </View>
          </View>

          <View style={styles.statDivider} />

          <View style={styles.statCol}>
            <Ionicons name="people-outline" size={18} color="#C85A17" />
            <View style={{ marginLeft: 6 }}>
              <VText style={styles.statLabel}>{isHi ? "संपन्नकर्ता" : "Performed by"}</VText>
              <VText style={styles.statValue}>{isHi ? "अनुभवी पुरोहित" : "Experienced Pandits"}</VText>
            </View>
          </View>
        </View>

        {/* 4. About This Puja Card */}
        <View style={styles.aboutCard}>
          <View style={styles.aboutIconContainer}>
            <Ionicons name="flower-outline" size={30} color="#C85A17" />
          </View>
          <View style={{ flex: 1 }}>
            <VText style={styles.aboutTitle}>
              {isHi ? "इस पूजा के बारे में" : "About This Puja"}
            </VText>
            <VText style={styles.aboutDescription}>
              {aboutDescription}
            </VText>
          </View>
        </View>

        {/* 5. Benefits Section */}
        <View style={styles.sectionHeaderRow}>
          <VText style={styles.sectionTitle}>
            {isHi ? "लाभ एवं फल" : "Benefits"}
          </VText>
        </View>
        <View style={styles.benefitsRow}>
          {benefitsList.map((item) => (
            <View key={item.id} style={styles.benefitCard}>
              <Ionicons name={item.icon as any} size={24} color="#C85A17" style={{ marginBottom: 6 }} />
              <VText style={styles.benefitLabel}>{item.label}</VText>
            </View>
          ))}
        </View>

        {/* 6. Puja Includes Section */}
        <View style={styles.sectionHeaderRow}>
          <VText style={styles.sectionTitle}>
            {isHi ? "पूजा में सम्मिलित" : "Puja Includes"}
          </VText>
        </View>
        <View style={styles.includesCard}>
          {pujaIncludesList.map((item, idx) => (
            <View key={`include-${idx}`} style={[styles.includeItem, idx > 0 && { marginTop: 12 }]}>
              <Ionicons name="checkmark" size={16} color="#059669" style={{ marginTop: 2 }} />
              <VText style={styles.includeText}>{item}</VText>
            </View>
          ))}
        </View>

        {/* Available Service Formats (Selection-Gated) */}
        <View style={{ paddingHorizontal: spacing.md, gap: spacing.md }}>
          <View>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <VText
                variant="labelLarge"
                color="textPrimary"
                weight="700"
                style={{ textTransform: "uppercase", letterSpacing: 0.8, fontSize: 12, color: "#1E1B18" }}
              >
                {isHi ? "सेवा प्रारूप चुनें" : "Select Service Format"}
              </VText>
              <VText variant="caption" weight="600" style={{ fontSize: 10, color: "#B45309" }}>
                {isHi ? "प्रारूप चुनें" : "Tap format to book"}
              </VText>
            </View>

            <View style={{ gap: 8 }}>
              {puja?.allowed_modes && puja.allowed_modes.length > 0 ? (
                puja.allowed_modes.map((mode) => {
                  const modeTitle =
                    mode === "home"
                      ? (isHi ? "गृह पूजा" : "Home Puja")
                      : mode === "temple"
                      ? (isHi ? "मंदिर पूजा" : "Temple Puja")
                      : (isHi ? "ऑनलाइन पूजा" : "Online Puja");

                  const formatPrice =
                    mode === "home"
                      ? modePrices?.home
                      : mode === "temple"
                      ? modePrices?.temple
                      : modePrices?.remote;

                  const isModeSelected = effectiveMode === mode;

                  return (
                    <TouchableOpacity
                      key={mode}
                      activeOpacity={0.7}
                      onPress={() => setSelectedMode(mode)}
                      style={[
                        styles.modeItem,
                        {
                          backgroundColor: isModeSelected ? "#FAF2ED" : "#FFFFFF",
                          borderColor: isModeSelected ? "#B45309" : "#EDE4D5",
                          borderWidth: isModeSelected ? 2 : 1,
                          borderRadius: 12,
                          paddingHorizontal: 12,
                          paddingVertical: 10,
                          shadowColor: "#000",
                          shadowOffset: { width: 0, height: 1 },
                          shadowOpacity: 0.04,
                          shadowRadius: 2,
                          elevation: 1,
                        },
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isModeSelected }}
                      accessibilityLabel={`${modeTitle}, ${formatPrice ? formatCurrency(formatPrice) : ""}`}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}>
                        <View
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: 18,
                            backgroundColor: isModeSelected ? "#FFFFFF" : "#FAF2ED",
                            borderColor: "#EDE4D5",
                            borderWidth: 1,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          {mode === "home" ? (
                            <Ionicons name="home-outline" size={16} color={isModeSelected ? "#B45309" : "#564338"} />
                          ) : mode === "temple" ? (
                            <Ionicons name="business-outline" size={16} color={isModeSelected ? "#B45309" : "#564338"} />
                          ) : (
                            <Ionicons name="videocam-outline" size={16} color={isModeSelected ? "#B45309" : "#564338"} />
                          )}
                        </View>
                        <View style={{ flex: 1, justifyContent: "center" }}>
                          <VText variant="titleMedium" weight="700" style={{ fontSize: 12, lineHeight: 16, color: "#1E1B18" }}>
                            {modeTitle}
                          </VText>
                          <VText variant="labelMedium" weight="700" style={{ fontSize: 12, lineHeight: 16, color: "#B45309", marginTop: 1 }}>
                            {formatPrice
                              ? `${isHi ? "प्रारंभिक" : "Starting from"} ${formatCurrency(formatPrice)}`
                              : (isHi ? "परामर्शानुसार दक्षिणा" : "Dakshina on booking")}
                          </VText>
                        </View>
                      </View>
                      <View
                        style={[
                          styles.modeCheckCircle,
                          {
                            backgroundColor: isModeSelected ? "#B45309" : "transparent",
                            borderColor: isModeSelected ? "#B45309" : "#D6D3D1",
                            borderWidth: 1,
                          },
                        ]}
                      >
                        {isModeSelected ? (
                          <Ionicons name="checkmark" size={13} color="#FFFFFF" />
                        ) : null}
                      </View>
                    </TouchableOpacity>
                  );
                })
              ) : (
                <VCard style={{ padding: spacing.md, backgroundColor: colors.surfaceCard }}>
                  <VText variant="caption" color="textMuted">
                    {isHi ? "कोई सेवा प्रारूप उपलब्ध नहीं है।" : "No service formats currently configured for this puja."}
                  </VText>
                </VCard>
              )}
            </View>
          </View>

          {/* Itemized Samagri Inclusions (Clean Tags) */}
          {samagriPackages && samagriPackages.length > 0 ? (
            <VCard
              elevation={1}
              style={{
                backgroundColor: "#FFFFFF",
                borderColor: "#EDE4D5",
                borderWidth: 1,
                padding: 16,
                borderRadius: 16,
                shadowColor: "#000",
                shadowOffset: { width: 0, height: 1 },
                shadowOpacity: 0.04,
                shadowRadius: 2,
              }}
            >
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <VText
                  variant="labelLarge"
                  color="textPrimary"
                  weight="700"
                  style={{ textTransform: "uppercase", letterSpacing: 0.8, fontSize: 12 }}
                >
                  {isHi ? "पूजन सामग्री सम्मिलित" : "Samagri Included"}
                </VText>
                <View
                  style={{
                    backgroundColor: "#ECFDF5",
                    borderColor: "#A7F3D0",
                    borderWidth: 1,
                    borderRadius: radii.full,
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                  }}
                >
                  <VText variant="caption" weight="600" style={{ fontSize: 10, color: "#065F46" }}>
                    {isHi ? "पुरोहित द्वारा प्रदत्त" : "Provided by Priest"}
                  </VText>
                </View>
              </View>

              {samagriPackages[0].items && samagriPackages[0].items.length > 0 ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {samagriPackages[0].items.map((pkgItem, idx) => (
                    <View
                      key={pkgItem.item?.id || `samagri-${idx}`}
                      style={[
                        styles.samagriPill,
                        {
                          backgroundColor: "#FAF2ED",
                          borderColor: "#EDE4D5",
                          borderRadius: 8,
                        },
                      ]}
                    >
                      <VText variant="caption" weight="500" style={{ fontSize: 11, color: "#564338" }}>
                        {`${pkgItem.item?.name || "Samagri"}${pkgItem.quantity ? ` (${pkgItem.quantity} ${pkgItem.item?.unit || "unit"})` : ""}`}
                      </VText>
                    </View>
                  ))}
                </View>
              ) : null}
            </VCard>
          ) : null}

          {/* 100% Escrow Protection Card */}
          <View
            style={[
              styles.escrowRowCard,
              {
                backgroundColor: "#FAF2ED",
                borderColor: "#EDE4D5",
                borderRadius: 12,
                padding: 12,
              },
            ]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Ionicons name="shield-checkmark" size={16} color="#047857" />
              <VText variant="labelMedium" weight="700" style={{ fontSize: 12, color: "#1E1B18" }}>
                100% Escrow Protection
              </VText>
            </View>
            <VText variant="caption" style={{ fontSize: 11, color: "#564338" }}>
              {isHi ? "पूर्णाहुति पर विमोचन" : "Released at Purnahuti"}
            </VText>
          </View>
        </View>
      </ScrollView>
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  headerRightActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  headerIconButton: {
    padding: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  heroCardContainer: {
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 16,
    height: 210,
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: "#FAF5EF",
  },
  heroImage: {
    width: "100%",
    height: "100%",
  },
  heroFallback: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FAF5EF",
  },
  titleContainer: {
    paddingHorizontal: 16,
    marginBottom: 14,
  },
  pujaTitle: {
    fontSize: 22,
    fontWeight: "700",
    color: "#1E1B18",
    lineHeight: 28,
  },
  pujaSubtitle: {
    fontSize: 14,
    color: "#564338",
    fontWeight: "400",
    marginTop: 3,
  },
  statStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginHorizontal: 16,
    marginBottom: 18,
    paddingVertical: 2,
  },
  statCol: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
  statSingleText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#1E1B18",
    marginLeft: 6,
  },
  statDivider: {
    width: 1,
    height: 28,
    backgroundColor: "#EDE4D5",
    marginHorizontal: 6,
  },
  statLabel: {
    fontSize: 11,
    color: "#7A6E65",
    lineHeight: 14,
  },
  statValue: {
    fontSize: 12,
    fontWeight: "600",
    color: "#1E1B18",
    lineHeight: 16,
  },
  aboutCard: {
    marginHorizontal: 16,
    marginBottom: 20,
    padding: 16,
    backgroundColor: "#FFF9F2",
    borderWidth: 1,
    borderColor: "#F3E8DB",
    borderRadius: 16,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  aboutIconContainer: {
    paddingTop: 2,
  },
  aboutTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#1E1B18",
    marginBottom: 6,
  },
  aboutDescription: {
    fontSize: 13,
    lineHeight: 20,
    color: "#564338",
    fontWeight: "400",
  },
  sectionHeaderRow: {
    marginHorizontal: 16,
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#1E1B18",
  },
  benefitsRow: {
    flexDirection: "row",
    marginHorizontal: 16,
    marginBottom: 20,
    gap: 8,
    justifyContent: "space-between",
  },
  benefitCard: {
    flex: 1,
    backgroundColor: "#FAF5EF",
    borderWidth: 1,
    borderColor: "#F3E8DB",
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 88,
  },
  benefitLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    color: "#1E1B18",
    textAlign: "center",
  },
  includesCard: {
    marginHorizontal: 16,
    marginBottom: 20,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#EDE4D5",
    borderRadius: 16,
    padding: 16,
  },
  includeItem: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  includeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: "#1E1B18",
    fontWeight: "500",
  },
  modeItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  modeCheckCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  samagriPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 1,
  },
  escrowRowCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
  },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  escrowBadge: {
    flexDirection: "row",
    alignItems: "center",
  },
});
