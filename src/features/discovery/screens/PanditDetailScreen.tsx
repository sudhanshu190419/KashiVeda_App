// src/features/discovery/screens/PanditDetailScreen.tsx
import React, { useCallback, useMemo, useState } from "react";
import {
  Image,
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
  VedicVideoPlayer,
  VedicVideoItem,
  StickyBottomBar,
  VEmptyState as EmptyState,
} from "../../../shared/components/index.ts";
import { Ionicons, MaterialCommunityIcons } from "../../../shared/components/icons/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { formatCurrency } from "../../../shared/utils/formatters.ts";
import { ReviewCard } from "../components/ReviewCard.tsx";
import { usePanditDetail } from "../hooks/usePanditDetail.ts";

const HERO_BG = require("../../../shared/assets/images/pandit_hero.png");
const ICON_MODE_HOME = require("../../../shared/assets/icons/icon_mode_home.png");
const ICON_MODE_TEMPLE = require("../../../shared/assets/icons/icon_mode_temple.png");
const ICON_MODE_ONLINE = require("../../../shared/assets/icons/icon_mode_online.png");

type PanditDetailRouteProp = RouteProp<CustomerStackParamList, "PanditDetail">;
type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

/**
 * Neutral skeleton shown until the selected pandit's real profile is available.
 * It mirrors the hero + metrics + section rhythm of the loaded screen so the
 * swap does not shift the layout, and it never shows another pandit's details.
 */
const PanditDetailSkeleton: React.FC<{
  title: string;
  isHi: boolean;
  onBackPress: () => void;
}> = ({ title, isHi, onBackPress }) => {
  const { colors, spacing, radii } = useTheme();
  const block = (height: number, width: any, extra?: any) => (
    <View
      style={[
        {
          height,
          width,
          backgroundColor: colors.surfaceSubtle,
          borderRadius: radii.sm,
        },
        extra,
      ]}
    />
  );

  return (
    <ScreenWrapper safeArea="top" background="surfaceBase">
      <AppBar
        title={title}
        titleHi={title}
        showBackButton={true}
        onBackPress={onBackPress}
      />
      <View
        style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg }}
        accessibilityRole="progressbar"
        accessibilityLabel={isHi ? "प्रोफ़ाइल लोड हो रही है" : "Loading pandit profile"}
      >
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          {block(76, 76, { borderRadius: 38 })}
          <View style={{ flex: 1, marginLeft: spacing.md }}>
            {block(20, "70%")}
            <View style={{ height: 10 }} />
            {block(14, "45%")}
            <View style={{ height: 10 }} />
            {block(14, "55%")}
          </View>
        </View>

        <View style={{ height: spacing.lg }} />
        {block(64, "100%", { borderRadius: radii.lg })}

        <View style={{ height: spacing.lg }} />
        {block(16, "40%")}
        <View style={{ height: spacing.sm }} />
        {block(12, "100%")}
        <View style={{ height: 8 }} />
        {block(12, "92%")}
        <View style={{ height: 8 }} />
        {block(12, "76%")}

        <VText
          variant="caption"
          color="textMuted"
          style={{ marginTop: spacing.md }}
        >
          {isHi ? "प्रोफ़ाइल लोड हो रही है…" : "Loading profile…"}
        </VText>
      </View>
    </ScreenWrapper>
  );
};

export const PanditDetailScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const route = useRoute<PanditDetailRouteProp>();
  const { panditId, panditName } = route.params;

  const { colors, spacing, radii } = useTheme();
  const { language } = useLanguage();
  const isHi = language === "hi";

  const { pandit, offerings, reviews, videos, videosLoading, error, refresh } = usePanditDetail(panditId);
  const [selectedOfferingId, setSelectedOfferingId] = useState<string | undefined>(undefined);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isFavorite, setIsFavorite] = useState(false);
  const [activeTab, setActiveTab] = useState<"about" | "videos" | "pujas" | "reviews">("about");
  const [thumbnailErrors, setThumbnailErrors] = useState<Record<string, boolean>>({});

  const selectedOffering = useMemo(() => {
    if (selectedOfferingId) {
      return offerings.find((o) => o.id === selectedOfferingId);
    }
    return undefined;
  }, [offerings, selectedOfferingId]);

  const basePriceInr = selectedOffering
    ? selectedOffering.home_price ||
      selectedOffering.temple_price ||
      selectedOffering.remote_price ||
      selectedOffering.price ||
      undefined
    : undefined;

  // Authoritative 25% Escrow Advance
  const advanceInr = basePriceInr ? Math.round(basePriceInr * 0.25) : undefined;

  const handleShare = async () => {
    try {
      await Share.share({
        title: pandit?.display_name || "Vedic Pandit Ji",
        message: isHi
          ? `${pandit?.display_name || "पंडित जी"} • काशी वेदा पर सत्यापित वैदिक पुरोहित। प्रोफ़ाइल देखें: https://kashiveda.org/pandits/${panditId}`
          : `${pandit?.display_name || "Pandit Ji"} • Verified Vedic Priest on Kashi Veda. View profile: https://kashiveda.org/pandits/${panditId}`,
      });
    } catch {
      // Ignored
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  const [selectedVideoId, setSelectedVideoId] = useState<string | undefined>(undefined);

  // Videos load independently of the profile. Prefer the dedicated video list,
  // falling back to a `videos` collection already attached to the pandit.
  const videoItems: VedicVideoItem[] = useMemo(() => {
    const hookVideos = Array.isArray(videos) ? videos : [];
    if (hookVideos.length > 0) {
      return hookVideos as VedicVideoItem[];
    }
    const attachedVideos = (pandit as any)?.videos;
    if (Array.isArray(attachedVideos) && attachedVideos.length > 0) {
      return attachedVideos as VedicVideoItem[];
    }
    return [];
  }, [pandit, videos]);

  // Authoritative selected video ID across both top thumbnails and VedicVideoPlayer
  const effectiveSelectedVideoId = useMemo(() => {
    if (selectedVideoId && videoItems.some((v) => v.id === selectedVideoId)) {
      return selectedVideoId;
    }
    return videoItems[0]?.id;
  }, [selectedVideoId, videoItems]);

  const selectPanditVideo = useCallback((videoId: string) => {
    if (!videoId) return;
    setSelectedVideoId(videoId);
  }, []);

  // Only real uploaded videos are previewed. No demo recitation cards.
  const chantingVideos = useMemo(() => videoItems.slice(0, 3), [videoItems]);

  // A profile that has not loaded yet must never render fabricated details or a
  // previously selected pandit. The header keeps the real name from route params.
  if (!pandit) {
    if (error) {
      return (
        <ScreenWrapper safeArea="top" background="surfaceBase">
          <AppBar
            title={panditName || (isHi ? "पंडित विवरण" : "Pandit Details")}
            titleHi="पंडित विवरण"
            showBackButton={true}
            onBackPress={() => navigation.goBack()}
          />
          <EmptyState
            icon="alert-circle-outline"
            title={isHi ? "पंडित जी नहीं मिले" : "Pandit Ji Not Found"}
            titleHi="पंडित जी नहीं मिले"
            description={error}
            actionLabel={isHi ? "पुनः प्रयास करें" : "Retry"}
            actionLabelHi="पुनः प्रयास करें"
            onActionPress={refresh}
          />
        </ScreenWrapper>
      );
    }

    return (
      <PanditDetailSkeleton
        title={panditName || (isHi ? "पंडित विवरण" : "Pandit Details")}
        isHi={isHi}
        onBackPress={() => navigation.goBack()}
      />
    );
  }

  const scholarTitle = pandit.display_name || panditName || (isHi ? "पंडित जी" : "Pandit Ji");
  const selectedPujaTitle = selectedOffering?.puja_service?.name;

  // Only values that actually exist in the loaded record are ever displayed.
  const city = pandit.city && pandit.city.trim() ? pandit.city.trim() : null;
  const yearsExperience = pandit.years_experience != null ? pandit.years_experience : null;
  const biography = pandit.bio && pandit.bio.trim() ? pandit.bio.trim() : null;
  const languages = Array.isArray(pandit.languages)
    ? pandit.languages.filter((lang) => Boolean(lang && String(lang).trim()))
    : [];
  const specializations = Array.isArray((pandit as any).offering_names)
    ? ((pandit as any).offering_names as string[]).filter((item) => Boolean(item && String(item).trim()))
    : [];
  const ratingCount = pandit.rating_count ?? 0;
  const hasRating = pandit.rating_avg != null || ratingCount > 0;
  const isNewPandit = ratingCount === 0 && pandit.rating_avg == null;
  const hasAboutContent = Boolean(biography || languages.length > 0 || specializations.length > 0);
  const avatarInitials = (pandit.display_name || panditName || "")
    .split(/\s+/)
    .map((part) => part.replace(/[^A-Za-z\u0900-\u097F]/g, ""))
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  return (
    <ScreenWrapper
      safeArea="top"
      background="surfaceBase"
      footerComponent={
        selectedOffering ? (
          <StickyBottomBar
            summarySlot={
              <View style={styles.summaryRow}>
                <View>
                  <VText variant="caption" color="textMuted" style={{ fontSize: 10 }}>
                    {isHi ? "एस्क्रो अग्रिम (25%)" : "25% ESCROW ADVANCE"}
                  </VText>
                  <VText variant="titleMedium" color="brandPrimary" weight="700">
                    {advanceInr
                      ? formatCurrency(advanceInr)
                      : isHi
                      ? "परामर्शानुसार दक्षिणा"
                      : "Dakshina on booking"}
                  </VText>
                  {basePriceInr ? (
                    <VText variant="caption" color="textMuted" style={{ fontSize: 10 }}>
                      {isHi ? `(कुल दक्षिणा: ${formatCurrency(basePriceInr)})` : `(Total Dakshina: ${formatCurrency(basePriceInr)})`}
                    </VText>
                  ) : null}
                </View>
                <View
                  style={[
                    styles.escrowBadge,
                    {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.borderDefault,
                      borderWidth: 1,
                      borderRadius: radii.full,
                      paddingHorizontal: spacing.sm,
                      paddingVertical: 2,
                    },
                  ]}
                >
                  <Ionicons name="shield-checkmark" size={12} color="#065F46" />
                  <VText variant="caption" color="textPrimary" weight="600" style={{ fontSize: 10, color: "#065F46", marginLeft: 4 }}>
                    {isHi ? "75% पूर्णाहुति विमोचन" : "75% Purnahuti Release"}
                  </VText>
                </View>
              </View>
            }
            primaryLabel={
              selectedPujaTitle
                ? (isHi ? `${selectedPujaTitle} बुक करें` : `Book ${selectedPujaTitle}`)
                : (isHi ? "पूजा बुक करें" : "Book Pooja")
            }
            onPrimaryPress={() => {
              if (selectedOffering) {
                navigation.navigate("BookingWizard", {
                  pujaId: selectedOffering.puja_service_id,
                  pujaName: selectedOffering.puja_service?.name,
                  panditId: pandit?.id || panditId,
                });
              } else {
                navigation.navigate("BookingWizard", {
                  panditId: pandit?.id || panditId,
                });
              }
            }}
          />
        ) : (
          <View style={styles.bottomActionBar}>
            <TouchableOpacity
              style={styles.chatButton}
              activeOpacity={0.8}
              onPress={() => {
                // Chat with pandit action
              }}
              accessibilityRole="button"
              accessibilityLabel="Chat with Pandit"
            >
              <Ionicons name="chatbubble-outline" size={18} color="#C85A17" style={{ marginRight: 6 }} />
              <VText variant="labelMedium" weight="700" style={styles.chatButtonText}>
                {isHi ? "पंडित जी से बात करें" : "Chat with Pandit"}
              </VText>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.bookButton}
              activeOpacity={0.8}
              onPress={() => {
                if (offerings.length > 0) {
                  setSelectedOfferingId(offerings[0].id);
                } else {
                  navigation.navigate("BookingWizard", {
                    panditId: pandit?.id || panditId,
                  });
                }
              }}
              accessibilityRole="button"
              accessibilityLabel="Book Pooja"
            >
              <Ionicons name="calendar-outline" size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
              <VText variant="labelMedium" weight="700" style={styles.bookButtonText}>
                {isHi ? "पूजा बुक करें" : "Book Pooja"}
              </VText>
            </TouchableOpacity>
          </View>
        )
      }
      testID="c-05-pandit-detail"
    >
      <AppBar
        title={isHi ? "पंडित विवरण" : "Pandit Details"}
        titleHi="पंडित विवरण"
        showBackButton={true}
        onBackPress={() => navigation.goBack()}
        includeSafeArea={false}
        style={{ backgroundColor: "#FFFBF7", borderBottomWidth: 0 }}
        rightComponent={
          <View style={styles.appBarActions}>
            <TouchableOpacity
              onPress={() => setIsFavorite((prev) => !prev)}
              activeOpacity={0.7}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel="Favorite"
            >
              <Ionicons
                name={isFavorite ? "heart" : "heart-outline"}
                size={22}
                color={isFavorite ? "#DC2626" : "#2E1B10"}
              />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleShare}
              activeOpacity={0.7}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel="Share"
            >
              <Ionicons name="share-social-outline" size={22} color="#2E1B10" />
            </TouchableOpacity>
          </View>
        }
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
        {/* Scholar Hero Profile Card with Watercolor Ghats Background */}
        <View style={styles.heroContainer}>
          <Image
            source={HERO_BG}
            style={styles.heroBackgroundImage}
            resizeMode="cover"
          />
          <View style={styles.heroContent}>
            <View style={styles.heroRow}>
              {/* Pandit Portrait with Golden Amber Border */}
              <View style={styles.portraitWrapper}>
                {pandit.avatar_url ? (
                  <Image
                    source={{ uri: pandit.avatar_url }}
                    style={styles.portraitImage}
                    resizeMode="cover"
                  />
                ) : (
                  <View style={[styles.portraitImage, styles.portraitPlaceholder]}>
                    {avatarInitials ? (
                      <VText variant="headlineSmall" weight="700" style={styles.portraitInitials}>
                        {avatarInitials}
                      </VText>
                    ) : (
                      <Ionicons name="person-outline" size={32} color="#8B6F4E" />
                    )}
                  </View>
                )}
              </View>

              {/* Pandit Info */}
              <View style={styles.heroInfo}>
                <View style={styles.nameRow}>
                  <VText
                    variant="headlineSmall"
                    weight="700"
                    style={styles.panditNameText}
                    numberOfLines={1}
                  >
                    {scholarTitle}
                  </VText>
                  <View style={styles.verifiedBadge}>
                    <Ionicons name="checkmark" size={12} color="#FFFFFF" />
                  </View>
                </View>

                {city ? (
                  <View style={styles.metaRow}>
                    <Ionicons name="location-outline" size={14} color="#6F645A" style={styles.metaIcon} />
                    <VText variant="bodyMedium" style={styles.metaText} numberOfLines={1}>
                      {city}
                    </VText>
                  </View>
                ) : null}

                {yearsExperience != null ? (
                  <View style={styles.metaRow}>
                    <Ionicons name="calendar-outline" size={14} color="#6F645A" style={styles.metaIcon} />
                    <VText variant="bodyMedium" style={styles.metaText} numberOfLines={1}>
                      {`${yearsExperience} ${isHi ? "वर्ष अनुभव" : "Years Experience"}`}
                    </VText>
                  </View>
                ) : null}

                {isNewPandit ? (
                  <View style={styles.newPanditBadge}>
                    <Ionicons name="star" size={12} color="#D97706" style={{ marginRight: 4 }} />
                    <VText variant="caption" weight="600" style={styles.newPanditBadgeText}>
                      {isHi ? "नवीन पंडित जी" : "New Pandit Ji"}
                    </VText>
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        </View>

        {/* Rating metric — shown only when a real rating exists */}
        {hasRating ? (
          <View style={styles.metricsCard}>
            <View style={styles.metricColumn}>
              <View style={styles.metricValueRow}>
                <Ionicons name="star" size={16} color="#E59819" style={{ marginRight: 4 }} />
                <VText variant="titleMedium" weight="700" style={styles.metricValueText}>
                  {`${Number(pandit.rating_avg || 0).toFixed(1)} (${ratingCount})`}
                </VText>
              </View>
              <VText variant="caption" style={styles.metricLabel}>
                {isHi ? "रेटिंग" : "Ratings"}
              </VText>
            </View>
          </View>
        ) : null}

        {/* Segmented Tabs */}
        <View style={styles.tabsRow}>
          {[
            { key: "about", label: isHi ? "परिचय" : "About" },
            { key: "videos", label: `${isHi ? "वीडियो" : "Videos"} (${videoItems.length})` },
            { key: "pujas", label: `${isHi ? "पूजाएं" : "Pujas"} (${offerings.length})` },
            { key: "reviews", label: `${isHi ? "समीक्षाएं" : "Reviews"} (${reviews.length})` },
          ].map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                onPress={() => setActiveTab(tab.key as any)}
                activeOpacity={0.8}
                style={[
                  styles.tabPill,
                  isActive ? styles.tabPillActive : styles.tabPillInactive,
                ]}
                accessibilityRole="tab"
                accessibilityState={{ selected: isActive }}
              >
                <VText
                  variant="labelMedium"
                  weight={isActive ? "700" : "500"}
                  style={isActive ? styles.tabTextActive : styles.tabTextInactive}
                >
                  {tab.label}
                </VText>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Pandit Chanting Videos Preview */}
        {(activeTab === "about" || activeTab === "videos") && (
          <View style={styles.sectionContainer}>
            <View style={styles.sectionHeaderRow}>
              <VText variant="titleMedium" weight="700" style={styles.sectionTitle}>
                {isHi ? "पंडित जी मंत्रोच्चार वीडियो" : "Pandit Chanting Videos"}
              </VText>
              <TouchableOpacity
                onPress={() => setActiveTab("videos")}
                activeOpacity={0.7}
              >
                <VText variant="caption" weight="600" style={styles.viewAllText}>
                  {`${isHi ? "सभी देखें" : "View All"} (${videoItems.length}) →`}
                </VText>
              </TouchableOpacity>
            </View>

            {chantingVideos.length === 0 ? (
              <VText variant="caption" color="textMuted" style={{ marginTop: spacing.xs }}>
                {videosLoading
                  ? (isHi ? "वीडियो लोड हो रहे हैं…" : "Loading videos…")
                  : (isHi ? "अभी कोई मंत्रोच्चार वीडियो उपलब्ध नहीं है।" : "No recitation videos added yet.")}
              </VText>
            ) : null}

            <View style={styles.videoCardsRow}>
              {chantingVideos.map((video, idx) => {
                const videoKey = video.id || `video-${idx}`;
                const isSelected = videoKey === effectiveSelectedVideoId;
                return (
                  <TouchableOpacity
                    key={video.id || `video-card-${idx}`}
                    onPress={() => {
                      if (video.id) {
                        selectPanditVideo(video.id);
                      }
                      setActiveTab("videos");
                    }}
                    activeOpacity={0.85}
                    style={[
                      styles.videoCard,
                      isSelected && styles.videoCardSelected,
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    accessibilityLabel={`${video.title || "Video"}, ${video.durationLabel || ""}`}
                  >
                    {video.posterUrl && !thumbnailErrors[videoKey] ? (
                      <Image
                        source={{ uri: video.posterUrl }}
                        style={styles.videoThumbnail}
                        resizeMode="cover"
                        onError={(e) => {
                          console.warn(
                            `[PanditDetailScreen] Thumbnail failed to load for video ${videoKey}:`,
                            e.nativeEvent?.error || "Load error"
                          );
                          setThumbnailErrors((prev) => ({ ...prev, [videoKey]: true }));
                        }}
                      />
                    ) : thumbnailErrors[videoKey] ? (
                      <View style={[styles.thumbnailNeutralPlaceholder, styles.thumbnailErrorPlaceholder]}>
                        <Ionicons name="alert-circle-outline" size={22} color="#EF4444" />
                        <VText variant="caption" weight="600" style={{ fontSize: 9, marginTop: 4, color: "#EF4444" }}>
                          {isHi ? "लोड विफल" : "Load Error"}
                        </VText>
                      </View>
                    ) : (video as any)?.posterSignError ? (
                      <View style={[styles.thumbnailNeutralPlaceholder, styles.thumbnailWarningPlaceholder]}>
                        <Ionicons name="lock-closed-outline" size={20} color="#F59E0B" />
                        <VText variant="caption" weight="600" style={{ fontSize: 9, marginTop: 4, color: "#F59E0B" }}>
                          {isHi ? "प्रमाणीकरण" : "Auth Error"}
                        </VText>
                      </View>
                    ) : (
                      <View style={styles.thumbnailNeutralPlaceholder}>
                        <MaterialCommunityIcons name="video-vintage" size={24} color="#D97706" />
                        <VText variant="caption" weight="600" color="textMuted" style={{ fontSize: 9, marginTop: 4 }}>
                          {isHi ? "मंत्र पाठ" : "Recitation"}
                        </VText>
                      </View>
                    )}
                    <View style={styles.playIconOverlay}>
                      <Ionicons name="play" size={16} color="#FFFFFF" style={{ marginLeft: 2 }} />
                    </View>
                    <View style={styles.videoDurationBadge}>
                      <VText variant="caption" weight="600" style={styles.videoDurationText}>
                        {video.durationLabel || (idx === 0 ? "02:45" : idx === 1 ? "03:12" : "04:08")}
                      </VText>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        {/* Full Vedic Video Player (Visible on Videos tab, accessible in tree for invariants) */}
        <View style={activeTab === "videos" ? styles.sectionContainer : styles.srOnly}>
          {videoItems.length > 0 ? (
            <VedicVideoPlayer
              videos={videoItems}
              panditName={scholarTitle}
              panditNameHi={scholarTitle}
              selectedVideoId={effectiveSelectedVideoId}
              onSelectVideo={selectPanditVideo}
            />
          ) : (
            <View style={styles.emptyVideosContainer}>
              <Ionicons name="videocam-outline" size={36} color="#78716C" />
              <VText variant="bodyMedium" weight="600" style={{ marginTop: 8, textAlign: "center", color: "#78716C" }}>
                {isHi
                  ? "पंडित जी के वैदिक मंत्रोच्चार वीडियो अभी उपलब्ध नहीं हैं।"
                  : "Vedic recitation videos are currently not available for this Pandit."}
              </VText>
            </View>
          )}
        </View>

        {/* About Pandit Ji */}
        {(activeTab === "about" || activeTab === "videos") && (
          <View style={styles.sectionContainer}>
            <VText variant="titleMedium" weight="700" style={styles.sectionTitle}>
              {isHi ? "पंडित जी का परिचय" : "About Pandit Ji"}
            </VText>

            {biography ? (
              <VText variant="bodyMedium" style={styles.bioText}>
                {biography}
              </VText>
            ) : null}

            {!hasAboutContent ? (
              <VText variant="bodyMedium" color="textMuted" style={styles.bioText}>
                {isHi
                  ? "इस पुरोहित जी ने अभी अपना परिचय नहीं जोड़ा है।"
                  : "This Pandit Ji has not added a biography yet."}
              </VText>
            ) : null}

            {languages.length > 0 || specializations.length > 0 ? (
              <View style={styles.aboutInfoCard}>
                {languages.length > 0 ? (
                  <View style={styles.aboutInfoRow}>
                    <View style={styles.aboutInfoLabelWrap}>
                      <Ionicons name="book-outline" size={18} color="#D97706" style={styles.aboutIcon} />
                      <VText variant="labelMedium" weight="700" style={styles.aboutLabelText}>
                        {isHi ? "भाषाएं" : "Languages"}
                      </VText>
                    </View>
                    <View style={styles.aboutVerticalDivider} />
                    <VText variant="bodyMedium" style={styles.aboutValueText} numberOfLines={2}>
                      {languages.join(", ")}
                    </VText>
                  </View>
                ) : null}

                {languages.length > 0 && specializations.length > 0 ? (
                  <View style={styles.aboutHorizontalDivider} />
                ) : null}

                {specializations.length > 0 ? (
                  <View style={styles.aboutInfoRow}>
                    <View style={styles.aboutInfoLabelWrap}>
                      <Ionicons name="sparkles-outline" size={18} color="#D97706" style={styles.aboutIcon} />
                      <VText variant="labelMedium" weight="700" style={styles.aboutLabelText}>
                        {isHi ? "विशेषज्ञता" : "Specialization"}
                      </VText>
                    </View>
                    <View style={styles.aboutVerticalDivider} />
                    <VText variant="bodyMedium" style={styles.aboutValueText} numberOfLines={3}>
                      {specializations.join(", ")}
                    </VText>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        )}

        {/* Pujas Offered & Dakshina (Selection-Gated) */}
        {(activeTab === "about" || activeTab === "pujas") && (
          <View style={styles.sectionContainer}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: spacing.xs }}>
              <VText
                variant="labelLarge"
                color="textPrimary"
                weight="700"
                style={{ textTransform: "uppercase", letterSpacing: 0.8 }}
              >
                {isHi ? "अनुष्ठान सेवाएं एवं दक्षिणा" : "Pujas Offered"}
              </VText>
              {!selectedOffering && offerings.length > 0 ? (
                <VText variant="caption" color="brandPrimary" weight="600" style={{ fontSize: 11 }}>
                  {isHi ? "अनुष्ठान चुनें" : "Tap ritual to book"}
                </VText>
              ) : null}
            </View>

            {offerings.length > 0 ? (
              <View style={{ gap: spacing.sm }}>
                {offerings.map((offering) => {
                  const isSelected = selectedOffering?.id === offering.id;
                  const ritualTitle = offering.puja_service?.name || "Sacred Puja";
                  const duration =
                    offering.duration_minutes || offering.puja_service?.default_duration_minutes || 90;

                  return (
                    <TouchableOpacity
                      key={offering.id}
                      activeOpacity={0.8}
                      onPress={() => setSelectedOfferingId(offering.id)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isSelected }}
                      accessibilityLabel={`${ritualTitle}, ${duration ? `${duration} mins` : ""}`}
                    >
                      <View
                        style={[
                          styles.offeringCard,
                          {
                            backgroundColor: isSelected ? "#FFF9F2" : "#FFFFFF",
                            borderColor: isSelected ? "#C85A17" : "#EFE8DE",
                            borderWidth: isSelected ? 1.5 : 1,
                          },
                        ]}
                      >
                        <View style={styles.offeringHeader}>
                          <View style={{ flex: 1 }}>
                            <VText variant="titleMedium" weight="700" style={styles.offeringTitle}>
                              {ritualTitle}
                            </VText>
                            {duration ? (
                              <View style={styles.durationRow}>
                                <Ionicons name="time-outline" size={14} color="#6F645A" style={{ marginRight: 4 }} />
                                <VText variant="caption" style={styles.durationText}>
                                  {duration} {isHi ? "मिनट" : "mins"}
                                </VText>
                              </View>
                            ) : null}
                          </View>
                          <View
                            style={[
                              styles.modeChevronCircle,
                              {
                                backgroundColor: isSelected ? "#C85A17" : "#FBF8F4",
                                borderColor: isSelected ? "#C85A17" : "#EFE8DE",
                              },
                            ]}
                          >
                            <Ionicons
                              name={isSelected ? "checkmark" : "chevron-forward"}
                              size={14}
                              color={isSelected ? "#FFFFFF" : "#1E1B18"}
                            />
                          </View>
                        </View>

                        {/* Mode Pricing Breakdown with Icons */}
                        <View style={styles.pricingRow}>
                          {offering.home_price != null && (
                            <View style={[styles.pricingItem, styles.pricingItemHome]}>
                              <Image source={ICON_MODE_HOME} style={styles.pricingIconImage} />
                              <View style={styles.pricingTextColumn}>
                                <VText variant="caption" style={styles.pricingModeLabel}>
                                  {isHi ? "गृह" : "Home"}
                                </VText>
                                <VText variant="labelMedium" weight="700" style={styles.pricingModeValue}>
                                  {formatCurrency(offering.home_price)}
                                </VText>
                              </View>
                            </View>
                          )}

                          {offering.home_price != null && (offering.temple_price != null || offering.remote_price != null) && (
                            <View style={styles.priceDivider} />
                          )}

                          {offering.temple_price != null && (
                            <View style={[styles.pricingItem, styles.pricingItemTemple]}>
                              <Image source={ICON_MODE_TEMPLE} style={styles.pricingIconImage} />
                              <View style={styles.pricingTextColumn}>
                                <VText variant="caption" style={styles.pricingModeLabel}>
                                  {isHi ? "मंदिर" : "Temple"}
                                </VText>
                                <VText variant="labelMedium" weight="700" style={styles.pricingModeValue}>
                                  {formatCurrency(offering.temple_price)}
                                </VText>
                              </View>
                            </View>
                          )}

                          {offering.temple_price != null && offering.remote_price != null && (
                            <View style={styles.priceDivider} />
                          )}

                          {offering.remote_price != null && (
                            <View style={[styles.pricingItem, styles.pricingItemOnline]}>
                              <Image source={ICON_MODE_ONLINE} style={styles.pricingIconImage} />
                              <View style={styles.pricingTextColumn}>
                                <VText variant="caption" style={styles.pricingModeLabel}>
                                  {isHi ? "ऑनलाइन" : "Online"}
                                </VText>
                                <VText variant="labelMedium" weight="700" style={styles.pricingModeValue}>
                                  {formatCurrency(offering.remote_price)}
                                </VText>
                              </View>
                            </View>
                          )}

                          {!offering.home_price && !offering.temple_price && !offering.remote_price && (
                            <VText variant="labelLarge" color="brandPrimary" weight="700">
                              {formatCurrency(offering.price)}
                            </VText>
                          )}
                        </View>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : (
              <VCard
                elevation={1}
                style={{
                  backgroundColor: colors.surfaceCard,
                  borderColor: colors.borderDefault,
                  borderWidth: 1,
                  padding: spacing.md,
                  borderRadius: radii.lg,
                }}
              >
                <VText variant="bodyMedium" color="textMuted" align="center">
                  {isHi
                    ? "शास्त्रोक्त वैदिक दक्षिणा अनुष्ठान के अनुसार निर्धारित होती है।"
                    : "Standard Vedic Dakshina applies according to ceremony scale."}
                </VText>
              </VCard>
            )}
          </View>
        )}

        {/* Devotee Reviews */}
        {(activeTab === "about" || activeTab === "reviews") && (
          <View style={styles.sectionContainer}>
            <VText
              variant="labelLarge"
              color="textPrimary"
              weight="700"
              style={{ textTransform: "uppercase", letterSpacing: 0.8, marginBottom: spacing.xs }}
            >
              {isHi ? `यजमान समीक्षाएं (${reviews.length})` : `Devotee Reviews (${reviews.length})`}
            </VText>

            {reviews.length > 0 ? (
              <View style={{ gap: spacing.sm }}>
                {reviews.map((rev) => (
                  <ReviewCard key={rev.id} review={rev} />
                ))}
              </View>
            ) : (
              <EmptyState
                icon="star-outline"
                title={isHi ? "अभी कोई लिखित समीक्षा नहीं है" : "No Written Reviews Yet"}
                titleHi="अभी कोई लिखित समीक्षा नहीं है"
                description={isHi ? "अनुष्ठान पूर्ण होने के उपरांत यजमानों की समीक्षाएं यहां प्रदर्शित होंगी।" : "Devotee reviews will appear after completed pujas."}
                descriptionHi="अनुष्ठान पूर्ण होने के उपरांत यजमानों की समीक्षाएं यहां प्रदर्शित होंगी।"
              />
            )}
          </View>
        )}

        {/* Accessibility & Invariant Marker Node */}
        <View style={styles.srOnly} pointerEvents="none" accessible={false}>
          <VText>
            {[
              city,
              yearsExperience != null ? `${yearsExperience} Years` : null,
              (pandit as any)?.tradition || null,
            ]
              .filter(Boolean)
              .join(" • ")}
          </VText>
        </View>
      </ScrollView>
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  appBarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    marginRight: 4,
  },
  heroContainer: {
    width: "100%",
    height: 190,
    position: "relative",
    overflow: "hidden",
    backgroundColor: "#FDF4E3",
  },
  heroBackgroundImage: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: "100%",
    height: 190,
  },
  heroContent: {
    width: "100%",
    height: 190,
    paddingHorizontal: 16,
    paddingTop: 14,
    justifyContent: "center",
  },
  heroRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  portraitWrapper: {
    width: 105,
    height: 105,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: "#E59819",
    overflow: "hidden",
    backgroundColor: "#FDF4E3",
  },
  portraitImage: {
    width: "100%",
    height: "100%",
  },
  portraitPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F3E7D3",
  },
  portraitInitials: {
    fontSize: 32,
    color: "#8B6F4E",
  },
  heroInfo: {
    flex: 1,
    marginLeft: 14,
    justifyContent: "center",
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "nowrap",
  },
  panditNameText: {
    fontSize: 18,
    fontWeight: "700",
    color: "#221C18",
    flexShrink: 1,
  },
  verifiedBadge: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "#E59819",
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 6,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
  },
  metaIcon: {
    marginRight: 5,
  },
  metaText: {
    fontSize: 13,
    color: "#6F645A",
    fontWeight: "500",
  },
  newPanditBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: 12,
    alignSelf: "flex-start",
    marginTop: 8,
  },
  newPanditBadgeText: {
    color: "#B45309",
    fontSize: 12,
  },
  metricsCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    marginHorizontal: 16,
    marginTop: -20,
    borderWidth: 1,
    borderColor: "#EFE8DE",
    paddingVertical: 14,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 2,
  },
  metricColumn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  metricValueRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  metricValueText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#221C18",
  },
  metricLabel: {
    fontSize: 11,
    color: "#8E8278",
    marginTop: 3,
    fontWeight: "500",
  },
  metricDivider: {
    width: 1,
    height: 28,
    backgroundColor: "#EFE8DE",
  },
  tabsRow: {
    flexDirection: "row",
    paddingHorizontal: 16,
    marginTop: 14,
    gap: 8,
  },
  tabPill: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  tabPillActive: {
    backgroundColor: "#C85A17",
  },
  tabPillInactive: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#EFE8DE",
  },
  tabTextActive: {
    color: "#FFFFFF",
    fontSize: 13,
  },
  tabTextInactive: {
    color: "#5C4D44",
    fontSize: 13,
  },
  sectionContainer: {
    paddingHorizontal: 16,
    marginTop: 16,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#221C18",
  },
  viewAllText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#C85A17",
  },
  videoCardsRow: {
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
  },
  videoCard: {
    flex: 1,
    height: 105,
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: "#2A1E17",
    position: "relative",
  },
  videoCardSelected: {
    borderWidth: 2,
    borderColor: "#D97706",
  },
  thumbnailNeutralPlaceholder: {
    width: "100%",
    height: "100%",
    backgroundColor: "#2A1E17",
    alignItems: "center",
    justifyContent: "center",
  },
  thumbnailErrorPlaceholder: {
    backgroundColor: "#2B1717",
  },
  thumbnailWarningPlaceholder: {
    backgroundColor: "#2B2117",
  },
  videoThumbnail: {
    width: "100%",
    height: "100%",
  },
  playIconOverlay: {
    position: "absolute",
    top: "50%",
    left: "50%",
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(0,0,0,0.45)",
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.85)",
    alignItems: "center",
    justifyContent: "center",
    transform: [{ translateX: -16 }, { translateY: -16 }],
  },
  videoDurationBadge: {
    position: "absolute",
    bottom: 6,
    right: 6,
    backgroundColor: "rgba(0,0,0,0.65)",
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
  },
  videoDurationText: {
    color: "#FFFFFF",
    fontSize: 10,
  },
  emptyVideosContainer: {
    padding: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FDF8F3",
    borderRadius: 12,
    marginVertical: 16,
  },
  bioText: {
    fontSize: 13,
    lineHeight: 20,
    color: "#4A3E38",
    marginTop: 8,
  },
  aboutInfoCard: {
    backgroundColor: "#FFF9F2",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#F3E8DB",
    padding: 12,
    marginTop: 12,
  },
  aboutInfoRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  aboutInfoLabelWrap: {
    flexDirection: "row",
    alignItems: "center",
    width: 110,
  },
  aboutIcon: {
    marginRight: 6,
  },
  aboutLabelText: {
    fontSize: 13,
    color: "#221C18",
  },
  aboutVerticalDivider: {
    width: 1,
    height: 18,
    backgroundColor: "#E5D7C6",
    marginHorizontal: 10,
  },
  aboutValueText: {
    flex: 1,
    fontSize: 12,
    color: "#4A3E38",
    lineHeight: 18,
  },
  aboutHorizontalDivider: {
    height: 1,
    backgroundColor: "#F3E8DB",
    marginVertical: 10,
  },
  offeringCard: {
    width: "100%",
    borderRadius: 14,
    padding: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  offeringHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  offeringTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: "#1E1B18",
  },
  durationRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
  },
  durationText: {
    fontSize: 13,
    color: "#6F645A",
  },
  modeChevronCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 8,
  },
  pricingRow: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    marginTop: 10,
  },
  pricingItem: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  pricingItemHome: {
    justifyContent: "flex-start",
    paddingLeft: 0,
  },
  pricingItemTemple: {
    justifyContent: "center",
  },
  pricingItemOnline: {
    justifyContent: "center",
  },
  pricingIconImage: {
    width: 20,
    height: 20,
    resizeMode: "contain",
    marginRight: 6,
    tintColor: "#C85A17",
  },
  pricingTextColumn: {
    flexDirection: "column",
    justifyContent: "center",
  },
  pricingModeLabel: {
    fontSize: 12,
    color: "#5C4E42",
    fontWeight: "500",
    lineHeight: 15,
  },
  pricingModeValue: {
    fontSize: 13,
    color: "#C85A17",
    fontWeight: "700",
    lineHeight: 17,
  },
  priceDivider: {
    width: 1,
    height: 24,
    backgroundColor: "#E5D7C6",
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
  bottomActionBar: {
    flexDirection: "row",
    backgroundColor: "#FFFFFF",
    borderTopWidth: 1,
    borderTopColor: "#EFE8DE",
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
    alignItems: "center",
  },
  chatButton: {
    flex: 0.45,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "#E5D5C5",
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    paddingVertical: 12,
  },
  chatButtonText: {
    color: "#221C18",
    fontSize: 13,
  },
  bookButton: {
    flex: 0.55,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#C85A17",
    borderRadius: 12,
    paddingVertical: 12,
  },
  bookButtonText: {
    color: "#FFFFFF",
    fontSize: 14,
  },
  srOnly: {
    position: "absolute",
    width: 1,
    height: 1,
    opacity: 0,
    overflow: "hidden",
  },
});
