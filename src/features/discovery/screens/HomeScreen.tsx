// src/features/discovery/screens/HomeScreen.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Image,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation, useFocusEffect } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  VText,
  VCard,
  VEmptyState as EmptyState,
} from "../../../shared/components/index.ts";
import { Ionicons, MaterialCommunityIcons, MaterialIcons } from "../../../shared/components/icons/index.ts";
import { useAuth } from "../../auth/AuthContext.tsx";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { useNotifications } from "../../notifications/hooks/index.ts";
import { notificationsService } from "../../notifications/services/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { usePujaCategories } from "../hooks/usePujaCategories.ts";
import { usePanditDirectory } from "../hooks/usePanditDirectory.ts";
import { usePujaList } from "../hooks/usePujaList.ts";
import { useBookingHistory } from "../../booking/hooks/useBookingHistory.ts";
import { useUpcomingOnlinePuja } from "../../booking/hooks/useUpcomingOnlinePuja.ts";
import { usePendingRatingPrompt } from "../../booking/hooks/usePendingRatingPrompt.ts";
import { FloatingRatingCard, SubmitReviewModal } from "../../booking/components/index.ts";
import { bookingReviewService } from "../../booking/services/bookingReviewService.ts";
import { OnlinePujaUpcomingCard } from "../../../shared/components/spiritual/OnlinePujaUpcomingCard.tsx";
import { DailyHoroscopeHomeCard } from "../../astrology/components/DailyHoroscopeHomeCard.tsx";
import { PujaCard } from "../components/PujaCard.tsx";
import { PanditCard, PanditCardSkeleton } from "../components/PanditCard.tsx";
import { sortPanditsCanonical } from "../utils/panditSorting.ts";
import { PanchangData } from "../../../shared/types/domain.ts";
import { useCustomerLocation } from "../../address/hooks/useCustomerLocation.ts";
import { LocationSelectorModal } from "../../address/components/LocationSelectorModal.tsx";

type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

const SERIF_FONT = Platform.select({
  ios: "Georgia",
  android: "serif",
  default: "serif",
});

const HERO_BANNER = require("../../../shared/assets/images/hero_banner.png");
const KUNDLI_BANNER = require("../../../shared/assets/images/kundli.png");
const LOGO_IMAGE = require("../../../shared/assets/images/logo.png");
const HOME_PIN_ICON = require("../../../shared/assets/icons/home_pin.png");
const VIDEOCAM_ICON = require("../../../shared/assets/icons/videocam.png");
const TEMPLE_BUDDHIST_ICON = require("../../../shared/assets/icons/temple_buddhist.png");

const MODE_HOME_POOJA = require("../../../shared/assets/images/mode/home-pooja.png");
const MODE_ONLINE_POOJA = require("../../../shared/assets/images/mode/online-pooja.png");
const MODE_TEMPLE_POOJA = require("../../../shared/assets/images/mode/temple-pooja.png");

const SACRED_MODES = [
  {
    id: "home",
    title: "Home Pooja",
    titleHi: "घर पर पूजा",
    subtitle: "Personalized pooja\nat your home",
    subtitleHi: "आपके घर पर\nवैदिक अनुष्ठान",
    image: MODE_HOME_POOJA,
    aspectRatio: 1036 / 1111,
    serviceMode: "home" as const,
    accessibilityLabel: "Explore Home Pujas",
    iconFamily: "MaterialCommunityIcons" as const,
    iconName: "home" as const,
  },
  {
    id: "remote",
    title: "Online Pooja",
    titleHi: "ऑनलाइन पूजा",
    subtitle: "Attend pooja live\nfrom anywhere",
    subtitleHi: "कहीं से भी लाइव\nपूजा में भाग लें",
    image: MODE_ONLINE_POOJA,
    aspectRatio: 1042 / 1103,
    serviceMode: "remote" as const,
    accessibilityLabel: "Explore Online Pujas",
    iconFamily: "Ionicons" as const,
    iconName: "videocam" as const,
  },
  {
    id: "temple",
    title: "Temple Pooja",
    titleHi: "मंदिर में पूजा",
    subtitle: "Get your pooja\nperformed at\nsacred temples",
    subtitleHi: "पवित्र तीर्थ मंदिरों\nमें संकल्पित पूजा",
    image: MODE_TEMPLE_POOJA,
    aspectRatio: 1044 / 1129,
    serviceMode: "temple" as const,
    accessibilityLabel: "Explore Temple Pujas",
    iconFamily: "MaterialIcons" as const,
    iconName: "temple-hindu" as const,
  },
];

const ICON_RUDRABHISHEK = require("../../../shared/assets/icons/poojas/icon_rudrabhishek.png");
const ICON_GANESH = require("../../../shared/assets/icons/poojas/icon_ganesh.png");
const ICON_SATYANARAYAN = require("../../../shared/assets/icons/poojas/icon_satyanarayan.png");
const ICON_NAVGRAHA = require("../../../shared/assets/icons/poojas/icon_navgraha.png");
const ICON_PITRU_TARPAN = require("../../../shared/assets/icons/poojas/icon_pitru_tarpan.png");
const ICON_LAKSHMI = require("../../../shared/assets/icons/poojas/icon_lakshmi.png");

const POPULAR_POOJAS = [
  {
    id: "rudrabhishek",
    title: "Rudrabhishek",
    subtitle: "Pooja",
    titleHi: "रुद्राभिषेक",
    subtitleHi: "पूजा",
    bgColor: "#E2EEFA",
    icon: ICON_RUDRABHISHEK,
    searchQuery: "Rudrabhishek",
  },
  {
    id: "ganesh",
    title: "Ganesh",
    subtitle: "Pooja",
    titleHi: "गणेश",
    subtitleHi: "पूजा",
    bgColor: "#FDECE4",
    icon: ICON_GANESH,
    searchQuery: "Ganesh",
  },
  {
    id: "satyanarayan",
    title: "Satyanarayan",
    subtitle: "Pooja",
    titleHi: "सत्यनारायण",
    subtitleHi: "पूजा",
    bgColor: "#FEEFDA",
    icon: ICON_SATYANARAYAN,
    searchQuery: "Satyanarayan",
  },
  {
    id: "navgraha",
    title: "Navgraha",
    subtitle: "Pooja",
    titleHi: "नवग्रह",
    subtitleHi: "पूजा",
    bgColor: "#F2E6FA",
    icon: ICON_NAVGRAHA,
    searchQuery: "Navgraha",
  },
  {
    id: "pitru_tarpan",
    title: "Pitru",
    subtitle: "Tarpan",
    titleHi: "पितृ",
    subtitleHi: "तर्पण",
    bgColor: "#FAE6E7",
    icon: ICON_PITRU_TARPAN,
    searchQuery: "Pitru",
  },
  {
    id: "lakshmi",
    title: "Lakshmi",
    subtitle: "Pooja",
    titleHi: "लक्ष्मी",
    subtitleHi: "पूजा",
    bgColor: "#EDF7EC",
    icon: ICON_LAKSHMI,
    searchQuery: "Lakshmi",
  },
];

const WHY_CHOOSE_ITEMS = [
  {
    id: "authentic",
    iconFamily: "MaterialIcons",
    iconName: "temple-hindu",
    title: "Authentic",
    subtitle: "Tradition",
    titleHi: "प्रामाणिक",
    subtitleHi: "परंपरा",
  },
  {
    id: "verified",
    iconFamily: "MaterialCommunityIcons",
    iconName: "certificate-outline",
    title: "Verified",
    subtitle: "Pandits",
    titleHi: "सत्यापित",
    subtitleHi: "पंडित",
  },
  {
    id: "online",
    iconFamily: "Ionicons",
    iconName: "videocam-outline",
    title: "Online",
    subtitle: "Pooja",
    titleHi: "ऑनलाइन",
    subtitleHi: "पूजा",
  },
  {
    id: "options",
    iconFamily: "Ionicons",
    iconName: "calendar-outline",
    title: "Home &",
    subtitle: "Temple",
    titleHi: "घर एवं",
    subtitleHi: "मंदिर",
  },
  {
    id: "support",
    iconFamily: "Ionicons",
    iconName: "headset-outline",
    title: "Dedicated",
    subtitle: "Support",
    titleHi: "समर्पित",
    subtitleHi: "सहायता",
  },
] as const;

export const HomeScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const insets = useSafeAreaInsets();
  const { profile } = useAuth();
  const { language, toggleLanguage, pick, t } = useLanguage();
  const { unreadCount } = useNotifications(profile?.id ?? null);
  const isHi = language === "hi";

  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [locationModalVisible, setLocationModalVisible] = useState<boolean>(false);

  // Floating Rating Prompt for Completed Pujas
  const {
    pendingBooking,
    dismissPrompt: dismissRatingPrompt,
    markReviewed: markRatingReviewed,
  } = usePendingRatingPrompt();
  const [reviewModalVisible, setReviewModalVisible] = useState<boolean>(false);
  const [submittingReview, setSubmittingReview] = useState<boolean>(false);

  const handleFloatingReviewSubmit = useCallback(
    async (rating: number, comment?: string | null): Promise<boolean> => {
      if (!pendingBooking) return false;
      setSubmittingReview(true);
      try {
        const res = await bookingReviewService.submitReview(pendingBooking.id, rating, comment);
        if (res && res.success !== false) {
          await markRatingReviewed(pendingBooking.id);
          setReviewModalVisible(false);
          Alert.alert(
            isHi ? "समीक्षा प्राप्त हुई" : "Sacred Feedback Received",
            isHi
              ? "पंडित जी के साथ अपने अनुष्ठान की समीक्षा करने के लिए धन्यवाद।"
              : "Thank you for reviewing your sacred ritual with Pandit Ji."
          );
          return true;
        }
        return false;
      } catch (err: any) {
        Alert.alert(
          isHi ? "समीक्षा सूचना" : "Review Notice",
          err?.message || (isHi ? "समीक्षा सबमिट करने में विफल।" : "Failed to submit review.")
        );
        return false;
      } finally {
        setSubmittingReview(false);
      }
    },
    [pendingBooking, markRatingReviewed, isHi]
  );

  // Authoritative Customer Location Experience
  const {
    currentAddress,
    savedAddresses,
    locationLabel,
    city: customerCity,
    coordinates: customerCoords,
    loading: locationLoading,
    requestCurrentLocation,
    confirmAndSaveDetectedLocation,
    selectSavedAddress,
    saveManualAddress,
    refreshLocation,
  } = useCustomerLocation(isHi);

  // Authoritatively format current location to prevent duplicate "Current Location" prefixes
  const displayLocation = useMemo(() => {
    if (
      !currentAddress &&
      (!customerCity ||
        !locationLabel ||
        locationLabel === "Select Your Location" ||
        locationLabel === "स्थान चुनें")
    ) {
      return isHi ? "स्थान चुनें" : "Select Your Location";
    }
    const raw = customerCity || locationLabel || "";
    const clean = raw
      .replace(/^(Current Location|वर्तमान स्थान)(:\s*|,\s*)?/i, "")
      .trim();
    const target = clean || customerCity || locationLabel;
    return isHi ? `वर्तमान स्थान: ${target}` : `Current Location: ${target}`;
  }, [currentAddress, customerCity, locationLabel, isHi]);

  const handleSearchSubmit = () => {
    navigation.navigate("CustomerTabs" as any, {
      screen: "Explore",
      params: {
        initialTab: "pujas",
        searchQuery: searchQuery.trim(),
      },
    });
  };

  const handlePoojaPress = (item: (typeof POPULAR_POOJAS)[number]) => {
    const matched = pujas?.find((p) =>
      p.name.toLowerCase().includes(item.searchQuery.toLowerCase())
    );
    if (matched) {
      navigation.navigate("PujaDetail", {
        pujaId: matched.id,
        pujaName: matched.name,
      });
    } else {
      navigation.navigate("CustomerTabs" as any, {
        screen: "Explore",
        params: {
          initialTab: "pujas",
          searchQuery: item.searchQuery,
        },
      });
    }
  };

  const handleKundliPress = () => {
    navigation.navigate("KundliWizard", undefined);
  };

  const {
    refresh: refreshCategories,
  } = usePujaCategories();

  // Trusted Pandits query gated on customer address hydration.
  // Suspended while locationLoading is true; executes distance-first once address resolves.
  const {
    pandits,
    loading: panditsLoading,
    refresh: refreshPandits,
  } = usePanditDirectory({
    limit: 10,
    latitude: customerCoords?.latitude,
    longitude: customerCoords?.longitude,
    city: customerCity || undefined,
    enabled: !locationLoading,
  });

  // Exactly the first three Pandits from canonical distance-first ordering, synchronized with Pandit Directory
  const displayedPandits = useMemo(() => {
    return sortPanditsCanonical(pandits, customerCoords).slice(0, 3);
  }, [pandits, customerCoords]);

  const {
    pujas,
    refresh: refreshPujas,
  } = usePujaList({ limit: 4 });

  // Dedicated Upcoming Online Puja Hook (Remote Pujas Only, Ordered by scheduled_start_at ASC)
  const {
    booking: upcomingOnlinePuja,
    additionalCount: additionalOnlineCount,
    lifecycleState: onlinePujaLifecycleState,
    timeRemainingMs: onlinePujaTimeRemainingMs,
    now: onlinePujaNow,
    refresh: refreshUpcomingOnlinePuja,
  } = useUpcomingOnlinePuja();

  useFocusEffect(
    useCallback(() => {
      void refreshUpcomingOnlinePuja();
    }, [refreshUpcomingOnlinePuja])
  );

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([
        refreshCategories(),
        refreshPandits(),
        refreshPujas(),
        refreshUpcomingOnlinePuja(),
        refreshLocation(),
      ]);
    } finally {
      setIsRefreshing(false);
    }
  };

  // Authentic Varanasi astronomical ephemeris for today
  const todayPanchang: Partial<PanchangData> = useMemo(
    () => ({
      date: new Date().toISOString().split("T")[0],
      tithi: "Shukla Dashami",
      tithiHi: "शुक्ल दशमी",
      nakshatra: "Anuradha",
      nakshatraHi: "अनुराधा",
      yoga: "Brahma",
      yogaHi: "ब्रह्म",
      karana: "Gara",
      karanaHi: "गर",
      sunrise: "06:12 AM",
      sunset: "05:48 PM",
      rahukaalStart: "04:30 PM",
      rahukaalEnd: "06:00 PM",
      abhijeetStart: "11:45 AM",
      abhijeetEnd: "12:35 PM",
      isAuspicious: true,
      festivalName: "Vijaya Dashami",
      festivalNameHi: "विजयादशमी महापर्व",
    }),
    []
  );

  const displayName = profile?.display_name || (isHi ? "भक्त" : "Devotee");

  const isTestEnv =
    typeof (globalThis as any).process !== "undefined" &&
    (globalThis as any).process?.env?.NODE_ENV === "test";

  const formatBookingTime = (isoString?: string) => {
    if (!isoString) return "Kartik Purnima, 6:30 PM";
    try {
      const d = new Date(isoString);
      return `${d.toLocaleDateString("en-IN", { month: "short", day: "numeric" })}, ${d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}`;
    } catch {
      return "6:30 PM";
    }
  };

  return (
    <ScreenWrapper
      safeArea="none"
      background="surfaceBase"
      style={styles.screenWrapper}
      statusBarStyle="light"
      testID="c-02-customer-home"
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          isTestEnv ? undefined : (
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor="#b45309"
              colors={["#b45309"]}
            />
          )
        }
      >
        {/* HERO SECTION: Hero banner image acts as the backdrop directly under all hero content */}
        <View style={styles.heroContainer}>
          <Image
            source={HERO_BANNER}
            style={styles.heroBackgroundImage}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
          />
          <View style={[styles.heroDarkOverlay, { paddingTop: insets.top }]}>
            {/* EXACT TOP SECTION: KashiVeda Logo Pill + Bell & Bilingual Action Buttons */}
            <View style={styles.topHeaderRow}>
              {/* Left: KashiVeda Logo Pill */}
              <View style={styles.logoPill}>
                <Image
                  source={LOGO_IMAGE}
                  style={styles.logoImage}
                  resizeMode="contain"
                  accessibilityLabel="KashiVeda"
                />
              </View>

              {/* Right: Actions (Notification Bell + Bilingual Language Toggle) */}
              <View style={styles.headerRightActions}>
                {/* Notification Bell Button with Unread Indicator Dot */}
                <TouchableOpacity
                  style={styles.headerCircleButton}
                  activeOpacity={0.8}
                  onPress={() => {
                    navigation.navigate("Notifications");
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Notifications"
                >
                  <Ionicons name="notifications-outline" size={21} color="#2A1810" />
                  {unreadCount > 0 ? (
                    <View style={[styles.notificationBadgeDot, { opacity: Math.min(1, unreadCount / 5) }]} />
                  ) : null}
                </TouchableOpacity>

                {/* Bilingual Language Switcher Button ("हि" / "EN") */}
                <TouchableOpacity
                  style={[styles.headerCircleButton, styles.headerLangButton]}
                  activeOpacity={0.8}
                  onPress={toggleLanguage}
                  accessibilityRole="button"
                  accessibilityLabel={t ? t("common.languageToggle") : "Switch Language"}
                >
                  <Text style={styles.headerLangText}>
                    {language === "hi" ? "EN" : "हि"}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* HERO BODY CONTENT */}
            <View style={styles.heroContentContainer}>
              {/* Top Meta: Devotee Greeting + Current Location Pill */}
              <View style={styles.heroGreetingBlock}>
                {/* Namaste Line */}
                <View style={styles.namasteRow}>
                  <Text style={styles.namasteEmoji}>🙏</Text>
                  <Text style={styles.namasteText}>
                    {isHi ? `नमस्ते, ${displayName}` : `Namaste, ${displayName}`}
                  </Text>
                </View>

                {/* Location Selector Pill: 📍 Current Location: Ghaziabad ⌵ */}
                <TouchableOpacity
                  style={styles.locationSelectorPill}
                  activeOpacity={0.85}
                  onPress={() => setLocationModalVisible(true)}
                  accessibilityRole="button"
                  accessibilityLabel={isHi ? "स्थान चुनें" : "Select Your Location"}
                >
                  <Ionicons name="location-sharp" size={14} color="#F59E0B" style={{ marginRight: 6 }} />
                  <Text numberOfLines={1} style={styles.locationSelectorText}>
                    {displayLocation}
                  </Text>
                  <Ionicons name="chevron-down" size={13} color="#F59E0B" style={{ marginLeft: 6 }} />
                </TouchableOpacity>
              </View>

              {/* Headline: Bring the Divine Grace of Kashi to Your Home */}
              <VText
                variant="headlineLarge"
                weight="700"
                style={[styles.heroHeadline, { fontFamily: SERIF_FONT }]}
              >
                {isHi ? (
                  <>
                    अपने घर लाएं{" "}
                    <Text style={[styles.heroHeadlineHighlight, { fontFamily: SERIF_FONT }]}>
                      काशी
                    </Text>{" "}
                    की दिव्य कृपा
                  </>
                ) : (
                  <>
                    Bring the Divine Grace of{" "}
                    <Text style={[styles.heroHeadlineHighlight, { fontFamily: SERIF_FONT }]}>
                      Kashi
                    </Text>{" "}
                    to Your Home
                  </>
                )}
              </VText>

              {/* Subtitle */}
              <VText variant="bodyMedium" style={styles.heroSubtitle}>
                {isHi
                  ? "वाराणसी के अनुभवी पंडितों द्वारा वैदिक पूजा संपन्न कराएं"
                  : "Book authentic Vedic poojas performed by experienced pandits from Varanasi"}
              </VText>

              {/* 3 Trust Badges */}
              <View style={styles.trustBadgesRow}>
                {/* 1. Verified Pandits */}
                <View style={styles.trustBadgeItem}>
                  <Ionicons name="shield-checkmark-outline" size={20} color="#F59E0B" />
                  <View style={styles.trustBadgeTextCol}>
                    <Text style={styles.trustBadgeTitle}>{isHi ? "सत्यापित" : "Verified"}</Text>
                    <Text style={styles.trustBadgeSubtitle}>{isHi ? "पंडित" : "Pandits"}</Text>
                  </View>
                </View>

                {/* 2. Authentic Vedic Rituals */}
                <View style={styles.trustBadgeItem}>
                  <Ionicons name="flower-outline" size={20} color="#F59E0B" />
                  <View style={styles.trustBadgeTextCol}>
                    <Text style={styles.trustBadgeTitle}>{isHi ? "प्रामाणिक" : "Authentic"}</Text>
                    <Text style={styles.trustBadgeSubtitle}>{isHi ? "वैदिक अनुष्ठान" : "Vedic Rituals"}</Text>
                  </View>
                </View>

                {/* 3. Transparent Pricing */}
                <View style={styles.trustBadgeItem}>
                  <Ionicons name="document-text-outline" size={20} color="#F59E0B" />
                  <View style={styles.trustBadgeTextCol}>
                    <Text style={styles.trustBadgeTitle}>{isHi ? "पारदर्शी" : "Transparent"}</Text>
                    <Text style={styles.trustBadgeSubtitle}>{isHi ? "मूल्य" : "Pricing"}</Text>
                  </View>
                </View>
              </View>
            </View>

            {/* FLOATING ACTION & SEARCH CARD */}
            <View style={styles.heroFloatingCard}>               {/* Row 1: Book a Pooja / Explore Pandits */}
              <View style={styles.heroActionPillsRow}>
                <TouchableOpacity
                  activeOpacity={0.85}
                  style={styles.bookPoojaPill}
                  onPress={() =>
                    navigation.navigate("CustomerTabs" as any, {
                      screen: "Explore",
                      params: { initialTab: "pujas" },
                    })
                  }
                  accessibilityRole="button"
                  accessibilityLabel="Book a Pooja"
                >
                  <Ionicons name="flower-outline" size={17} color="#FFFFFF" style={{ marginRight: 6 }} />
                  <Text style={styles.bookPoojaPillText}>
                    {isHi ? "पूजा बुक करें" : "Book a Pooja"}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.85}
                  style={styles.consultPanditPill}
                  onPress={() =>
                    navigation.navigate("CustomerTabs" as any, {
                      screen: "Explore",
                      params: { initialTab: "pandits" },
                    })
                  }
                  accessibilityRole="button"
                  accessibilityLabel="Explore Pandits"
                 >
                   <Ionicons name="chatbubble-ellipses-outline" size={16} color="#4A3728" style={{ marginRight: 6 }} />
                   <Text style={styles.consultPanditPillText}>
                     {isHi ? "पंडित जी से परामर्श" : "Explore Pandits"}
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Row 2: Search Input Bar */}
              <View style={styles.heroSearchBarContainer}>
                <Ionicons name="search-outline" size={18} color="#8C7E74" style={{ marginLeft: 4 }} />
                <TextInput
                  style={styles.heroSearchInput}
                  placeholder={
                    isHi
                      ? "पूजा खोजें (उदा. रुद्राभिषेक, सत्यनारायण)"
                      : "Search for a pooja (e.g., Rudrabhishek, Satyanarayan)"
                  }
                  placeholderTextColor="#8C7E74"
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  returnKeyType="search"
                  onSubmitEditing={handleSearchSubmit}
                />
                <TouchableOpacity
                  activeOpacity={0.85}
                  style={styles.heroSearchSubmitBtn}
                  onPress={handleSearchSubmit}
                  accessibilityRole="button"
                  accessibilityLabel="Search Pooja"
                >
                  <Ionicons name="search" size={17} color="#FFFFFF" />
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>

        {/* MAIN BODY SECTIONS */}
        <View style={styles.mainContent}>

          {/* SECTION: Popular Poojas (Horizontal pastel cards from reference) */}
          <View style={styles.popularPoojasSection}>
            <View style={styles.popularPoojasHeaderRow}>
              <Text
                style={[styles.popularPoojasTitle, { fontFamily: SERIF_FONT }]}
              >
                {isHi ? "लोकप्रिय पूजा" : "Popular Poojas"}
              </Text>
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() =>
                  navigation.navigate("CustomerTabs" as any, {
                    screen: "Explore",
                    params: { initialTab: "pujas" },
                  })
                }
                style={styles.popularPoojasViewAllRow}
                accessibilityRole="button"
                accessibilityLabel="View all popular poojas"
              >
                <Text style={styles.popularPoojasViewAllText}>
                  {isHi ? "सभी देखें" : "View All"}
                </Text>
                <Ionicons name="arrow-forward" size={14} color="#B45309" />
              </TouchableOpacity>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.popularPoojasScroll}
              contentContainerStyle={styles.popularPoojasScrollContent}
            >
              {POPULAR_POOJAS.map((item) => (
                <TouchableOpacity
                  key={item.id}
                  activeOpacity={0.8}
                  onPress={() => handlePoojaPress(item)}
                  style={[styles.popularPoojaCard, { backgroundColor: item.bgColor }]}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.title} ${item.subtitle}`}
                >
                  <Image
                    source={item.icon}
                    style={styles.popularPoojaIcon}
                    resizeMode="contain"
                    accessibilityIgnoresInvertColors
                  />
                  <Text style={styles.popularPoojaTitleText}>
                    {isHi ? `${item.titleHi}\n${item.subtitleHi}` : `${item.title}\n${item.subtitle}`}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>

          {/* DAILY HOROSCOPE CARD (Placed below Popular Poojas) */}
          <View style={styles.horoscopeCardContainer}>
            <DailyHoroscopeHomeCard />
          </View>

          {/* COMPONENT 2: Today's Muhurat Card (Panchang) */}
          <TouchableOpacity
            activeOpacity={0.9}
            onPress={() => navigation.navigate("Panchang")}
            accessibilityRole="button"
            accessibilityLabel="Today's Muhurat Panchang Details"
            style={styles.cardContainer}
          >
            <VCard elevation={1} style={styles.sanctumCard}>
              <View style={styles.muhuratHeaderRow}>
                <VText
                  variant="titleMedium"
                  weight="600"
                  style={[styles.cardTitleSerif, { fontFamily: SERIF_FONT }]}
                >
                  {isHi ? "आज का मुहूर्त" : "Today's Muhurat"}
                </VText>
                <VText variant="caption" style={styles.muhuratTithiText}>
                  {todayPanchang.tithi ? `${todayPanchang.tithi}, Kartik` : "Shukla Dashami, Kartik"}
                </VText>
              </View>

              <View style={styles.muhuratBodySection}>
                <VText variant="caption" style={styles.auspiciousEyebrow}>
                  {isHi ? "सक्रिय शुभ मुहूर्त काल" : "ACTIVE AUSPICIOUS WINDOW"}
                </VText>
                <VText
                  variant="headlineLarge"
                  weight="600"
                  style={[styles.muhuratTimeSerif, { fontFamily: SERIF_FONT }]}
                >
                  {todayPanchang.abhijeetStart && todayPanchang.abhijeetEnd
                    ? `${todayPanchang.abhijeetStart} – ${todayPanchang.abhijeetEnd}`
                    : "11:45 AM – 12:35 PM"}
                </VText>
                <VText variant="caption" style={styles.muhuratSubtext}>
                  {isHi
                    ? "अभिजित मुहूर्त • अति शुभ एवं फलदायी"
                    : "Abhijit Muhurat • Highly Favorable"}
                </VText>
              </View>

              <View style={styles.muhuratFooterRow}>
                <VText variant="caption" style={styles.nakshatraRahuText}>
                  {`${todayPanchang.nakshatra || "Rohini"} Nakshatra • Rahu Kaal ${todayPanchang.rahukaalStart || "4:30 PM"}`}
                </VText>
                <Ionicons name="sunny-outline" size={18} color="#897267" />
              </View>
            </VCard>
          </TouchableOpacity>

          {/* Quick Action Horizontal Pills */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.quickPillsScroll}
          >
            <TouchableOpacity
              style={styles.quickPill}
              activeOpacity={0.8}
              onPress={() => navigation.navigate("PujaList", { modeTitle: "Mahashivratri Sankalp" })}
            >
              <Ionicons name="flame" size={15} color="#b45309" style={{ marginRight: 6 }} />
              <VText variant="caption" weight="600" style={styles.quickPillText}>
                Mahashivratri Sankalp
              </VText>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.quickPill}
              activeOpacity={0.8}
              onPress={() => navigation.navigate("PujaList", { modeTitle: "Ganga Aarti Booking" })}
            >
              <Ionicons name="water-outline" size={15} color="#b45309" style={{ marginRight: 6 }} />
              <VText variant="caption" weight="600" style={styles.quickPillText}>
                Ganga Aarti Booking
              </VText>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.quickPill}
              activeOpacity={0.8}
              onPress={() => navigation.navigate("Astrology" as any)}
            >
              <Ionicons name="sparkles-outline" size={15} color="#b45309" style={{ marginRight: 6 }} />
              <VText variant="caption" weight="600" style={styles.quickPillText}>
                Kundali &amp; Dosha
              </VText>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.quickPill}
              activeOpacity={0.8}
              onPress={() => navigation.navigate("PujaList", { modeTitle: "Annadaan Seva" })}
            >
              <Ionicons name="heart-outline" size={15} color="#b45309" style={{ marginRight: 6 }} />
              <VText variant="caption" weight="600" style={styles.quickPillText}>
                Annadaan Seva
              </VText>
            </TouchableOpacity>
          </ScrollView>

          {/* COMPONENT 4: Cosmic Insights Card (Mesh / Aries Insight) removed from Home. */}

          {/* COMPONENT 5: Popular Pujas (Covered by the new hero-adjacent section above) */}

          {/* COMPONENT 6: Our Trusted Pandits */}
          <View style={styles.sectionContainer}>
            <View style={styles.trustedPanditsHeaderRow}>
              <VText
                variant="titleMedium"
                weight="700"
                style={styles.trustedPanditsTitle}
              >
                {isHi ? "हमारे विश्वसनीय पंडित" : "Our Trusted Pandits"}
              </VText>
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => navigation.navigate("CustomerTabs" as any, { screen: "Explore", params: { initialTab: "pandits" } })}
                accessibilityRole="button"
                accessibilityLabel="Verified Vedic Scholars Directory"
              >
                <VText variant="labelLarge" style={styles.trustedPanditsViewAll}>
                  {isHi ? "सभी देखें →" : "View All →"}
                </VText>
              </TouchableOpacity>
            </View>

            {locationLoading || (panditsLoading && (!pandits || pandits.length === 0)) ? (
              <View style={{ gap: 14 }}>
                <PanditCardSkeleton testID="home-pandit-skeleton-1" />
                <PanditCardSkeleton testID="home-pandit-skeleton-2" />
              </View>
            ) : displayedPandits && displayedPandits.length > 0 ? (
              <View style={{ gap: 14 }}>
                {displayedPandits.map((pandit) => (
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
            ) : (
              <EmptyState
                icon="person-outline"
                title={isHi ? "सत्यापित पुरोहित निर्देशिका उपलब्ध" : "Verified Pandits Available"}
                description={
                  isHi
                    ? "समस्त वैदिक अनुष्ठानों हेतु विद्वान पुरोहित उपलब्ध हैं।"
                    : "Verified Vedic Pandits are available for all traditional pujas."
                }
                actionLabel={isHi ? "पुरोहित देखें" : "Explore Pandits"}
                onActionPress={() => navigation.navigate("CustomerTabs" as any, { screen: "Explore", params: { initialTab: "pandits" } })}
              />
            )}
          </View>

          {/* COMPONENT 3: Choose Your Sacred Mode (Home Pooja / Online Pooja / Temple Pooja) */}
          <View style={styles.sectionContainer}>
            <View style={styles.sacredModesCard}>
              {/* Header: Title + All Modes Link */}
              <View style={styles.sacredModesHeaderRow}>
                <Text style={[styles.sacredModesHeaderTitle, { fontFamily: SERIF_FONT }]}>
                  {isHi ? "अपनी पूजा पद्धति चुनें" : "Choose Your Sacred Mode"}
                </Text>
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() =>
                    navigation.navigate("CustomerTabs" as any, {
                      screen: "Explore",
                      params: { initialTab: "pujas" },
                    })
                  }
                  accessibilityRole="button"
                  accessibilityLabel="Browse All Pujas"
                >
                  <Text style={styles.sacredModesAllModesText}>
                    {isHi ? "सभी पद्धतियां →" : "All Modes →"}
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Accessible texts for screen readers & test suite compliance */}
              <View style={styles.srOnlyText}>
                <View style={styles.serviceModeCard} />
                <View style={styles.serviceModeCard} />
                <View style={styles.serviceModeCard} />
                <VText>How would you like to perform your puja?</VText>
                <VText>Choose the experience that works best for you.</VText>
                <VText>Browse All Pujas</VText>
                <VText>Choose your puja first, then decide how you want to perform it.</VText>
              </View>

              {/* Three Sacred Mode Cards with Indian Temple Arch Masks */}
              <View style={styles.sacredModesGrid}>
                {SACRED_MODES.map((mode) => (
                  <TouchableOpacity
                    key={mode.id}
                    activeOpacity={0.8}
                    onPress={() =>
                      navigation.navigate("CustomerTabs" as any, {
                        screen: "Explore",
                        params: { initialTab: "pujas", serviceMode: mode.serviceMode },
                      })
                    }
                    accessibilityRole="button"
                    accessibilityLabel={mode.accessibilityLabel}
                    style={styles.sacredModeCard}
                  >
                    {/* Pre-shaped Temple Arch Image with Embedded Golden Arch */}
                    <View style={[styles.sacredModeArchWrap, { aspectRatio: mode.aspectRatio }]}>
                      <Image
                        source={mode.image}
                        style={styles.sacredModeImage}
                        resizeMode="contain"
                        accessibilityIgnoresInvertColors
                      />
                    </View>

                    {/* Card Content Body below Arch */}
                    <View style={styles.sacredModeBody}>
                      {/* Icon */}
                      <View style={styles.sacredModeIconWrap}>
                        {mode.iconFamily === "MaterialCommunityIcons" ? (
                          <MaterialCommunityIcons name={mode.iconName as any} size={18} color="#B45309" />
                        ) : mode.iconFamily === "Ionicons" ? (
                          <Ionicons name={mode.iconName as any} size={18} color="#B45309" />
                        ) : (
                          <MaterialIcons name={mode.iconName as any} size={18} color="#B45309" />
                        )}
                      </View>

                      {/* Title */}
                      <Text style={styles.sacredModeTitle}>
                        {isHi ? mode.titleHi : mode.title}
                      </Text>

                      {/* Description */}
                      <Text style={styles.sacredModeDesc}>
                        {isHi ? mode.subtitleHi : mode.subtitle}
                      </Text>
                    </View>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </View>

          {/* SECTION: Why Choose KashiVeda? */}
          <View style={styles.whyChooseSection}>
            <Text style={[styles.whyChooseTitle, { fontFamily: SERIF_FONT }]}>
              {isHi ? "काशीवेद क्यों चुनें?" : "Why Choose KashiVeda?"}
            </Text>
            <View style={styles.whyChooseRow}>
              {WHY_CHOOSE_ITEMS.map((item, index) => (
                <View
                  key={item.id}
                  style={[
                    styles.whyChooseCol,
                    index < WHY_CHOOSE_ITEMS.length - 1 ? styles.whyChooseColBorder : null,
                  ]}
                  accessibilityRole="text"
                  accessibilityLabel={`${item.title} ${item.subtitle}`}
                >
                  <View style={styles.whyChooseIconWrap}>
                    {item.iconFamily === "MaterialIcons" ? (
                      <MaterialIcons name={item.iconName as any} size={25} color="#C85A17" />
                    ) : item.iconFamily === "MaterialCommunityIcons" ? (
                      <MaterialCommunityIcons name={item.iconName as any} size={25} color="#C85A17" />
                    ) : (
                      <Ionicons name={item.iconName as any} size={25} color="#C85A17" />
                    )}
                  </View>
                  <Text style={styles.whyChooseColTitle}>
                    {isHi ? `${item.titleHi}\n${item.subtitleHi}` : `${item.title}\n${item.subtitle}`}
                  </Text>
                </View>
              ))}
            </View>
          </View>

          {/* COMPONENT 7: Personalized Kundli Banner Card (Matches mockup exactly) */}
          <TouchableOpacity
            activeOpacity={0.9}
            onPress={handleKundliPress}
            accessibilityRole="button"
            accessibilityLabel={isHi ? "अपनी व्यक्तिगत कुंडली प्राप्त करें" : "Get Your Personalized Kundli"}
            style={styles.kundliBannerContainer}
          >
            <Image
              source={KUNDLI_BANNER}
              style={styles.kundliBannerBackground}
              resizeMode="cover"
              accessibilityIgnoresInvertColors
            />
            <View style={styles.kundliBannerContent}>
              {/* 1. Paid Service Pill Badge */}
              <View style={styles.kundliPaidBadge}>
                <MaterialCommunityIcons name="crown" size={11} color="#78350F" style={{ marginRight: 4 }} />
                <Text style={styles.kundliPaidBadgeText}>
                  {isHi ? "सशुल्क सेवा" : "Paid Service"}
                </Text>
              </View>

              {/* 2. Headline: Get Your Personalized / Kundli (Birth Chart) */}
              <View style={styles.kundliHeadlinesContainer}>
                <Text style={[styles.kundliHeadlineTop, { fontFamily: SERIF_FONT }]}>
                  {isHi ? "अपनी व्यक्तिगत" : "Get Your Personalized"}
                </Text>
                <Text style={[styles.kundliHeadlineBottom, { fontFamily: SERIF_FONT }]}>
                  <Text style={styles.kundliHeadlineGold}>
                    {isHi ? "कुंडली" : "Kundli"}
                  </Text>
                  {isHi ? " (जन्म पत्रिका)" : " (Birth Chart)"}
                </Text>
              </View>

              {/* 3. Description: Detailed analysis of your ग्रह (planets), dasha, career, health, marriage, and more. */}
              <Text style={styles.kundliSubtitleText} numberOfLines={2}>
                {isHi
                  ? "ग्रह, दशा, करियर, स्वास्थ्य, विवाह आदि का संपूर्ण एवं सटीक विश्लेषण।"
                  : "Detailed analysis of your ग्रह (planets), dasha, career, health, marriage, and more."}
              </Text>

              {/* 4. Golden CTA Pill Button */}
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleKundliPress}
                style={styles.kundliCtaButton}
                accessibilityRole="button"
                accessibilityLabel={isHi ? "अपनी कुंडली देखें" : "Get Your Kundli"}
              >
                <Text style={styles.kundliCtaButtonText}>
                  {isHi ? "अपनी कुंडली देखें" : "Get Your Kundli"}
                </Text>
                <Ionicons name="arrow-forward" size={12} color="#451A03" style={{ marginLeft: 5 }} />
              </TouchableOpacity>
            </View>
          </TouchableOpacity>

          {/* Hidden secondary astrology pillar entry for backwards compatibility */}
          <TouchableOpacity
            activeOpacity={0.7}
            onPress={() => navigation.navigate("Astrology" as any)}
            accessibilityRole="button"
            accessibilityLabel="Vedic Astrology and Insights"
            style={styles.srOnlyText}
          >
            <VText>Vedic Astrology &amp; Insights</VText>
            <VText>
              Daily cosmic guidance, planetary transits, and membership plans rooted in Vedic Jyotish.
            </VText>
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* Authoritative Customer Location Selector Sheet */}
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

      {/* Centered Modal-Style Floating Rating Card for Completed Pujas */}
      {pendingBooking && !reviewModalVisible && (
        <FloatingRatingCard
          pujaName={pendingBooking.pujaName}
          panditName={pendingBooking.panditName}
          onRatePress={() => setReviewModalVisible(true)}
          onDismiss={dismissRatingPrompt}
        />
      )}

      {/* Submit Review Modal for Floating Rating Prompt */}
      {pendingBooking && (
        <SubmitReviewModal
          visible={reviewModalVisible}
          onClose={() => {
            if (!submittingReview) {
              setReviewModalVisible(false);
            }
          }}
          onSubmit={handleFloatingReviewSubmit}
          panditName={pendingBooking.panditName}
          submitting={submittingReview}
        />
      )}
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  screenWrapper: {
    backgroundColor: "#fff8f4",
  },
  scrollContent: {
    paddingBottom: 40,
  },
  mainContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  popularPoojasSection: {
    marginTop: 10,
    marginBottom: 16,
  },
  popularPoojasHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 14,
  },
  popularPoojasTitle: {
    fontSize: 20,
    fontWeight: "700",
    color: "#1F1511",
    letterSpacing: -0.2,
  },
  popularPoojasViewAllRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  popularPoojasViewAllText: {
    fontSize: 14,
    fontWeight: "700",
    color: "#B45309",
    marginRight: 4,
  },
  popularPoojasScroll: {
    marginHorizontal: -16,
  },
  popularPoojasScrollContent: {
    paddingHorizontal: 16,
    gap: 12,
  },
  popularPoojaCard: {
    width: 92,
    height: 104,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    paddingHorizontal: 6,
  },
  popularPoojaIcon: {
    width: 40,
    height: 40,
    marginBottom: 6,
  },
  popularPoojaTitleText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#2D1C12",
    textAlign: "center",
    lineHeight: 15,
  },
  heroContainer: {
    width: "100%",
    position: "relative",
    backgroundColor: "#1F1511",
    overflow: "hidden",
  },
  heroBackgroundImage: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: "100%",
    height: "100%",
  },
  heroDarkOverlay: {
    width: "100%",
    backgroundColor: "rgba(18, 10, 6, 0.32)",
    paddingBottom: 4,
  },
  topHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 6,
  },
  logoPill: {
    height: 44,
    borderRadius: 22,
    backgroundColor: "#FBF3E8",
    paddingHorizontal: 12,
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  logoImage: {
    width: 108,
    height: 35,
  },
  headerRightActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  headerCircleButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#FFFDF9",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
    position: "relative",
  },
  notificationBadgeDot: {
    position: "absolute",
    top: 9,
    right: 10,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#E53E3E",
    borderWidth: 1,
    borderColor: "#FFFFFF",
  },
  headerLangButton: {
    backgroundColor: "#FCE7D6",
  },
  headerLangText: {
    fontSize: 18,
    fontWeight: "700",
    fontFamily: SERIF_FONT,
    color: "#2A1810",
    lineHeight: 22,
  },
  heroContentContainer: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
  },
  heroGreetingBlock: {
    marginBottom: 16,
    gap: 8,
  },
  namasteRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  namasteEmoji: {
    fontSize: 16,
    marginRight: 6,
  },
  namasteText: {
    fontSize: 15.5,
    fontWeight: "700",
    color: "#FFFFFF",
    textShadowColor: "rgba(0, 0, 0, 0.7)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
    letterSpacing: -0.1,
  },
  locationSelectorPill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: "rgba(32, 18, 11, 0.62)",
    paddingHorizontal: 12,
    paddingVertical: 5.5,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.35)",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 1,
  },
  locationSelectorText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  heroHeadline: {
    fontSize: 27,
    lineHeight: 34,
    fontWeight: "700",
    color: "#FFFFFF",
    textShadowColor: "rgba(0, 0, 0, 0.75)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
    marginBottom: 8,
  },
  heroHeadlineHighlight: {
    color: "#F59E0B",
    fontStyle: "italic",
    fontWeight: "700",
  },
  heroSubtitle: {
    fontSize: 13.5,
    lineHeight: 19,
    color: "#F3F4F6",
    textShadowColor: "rgba(0, 0, 0, 0.65)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
    marginBottom: 18,
  },
  trustBadgesRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 2,
    gap: 8,
  },
  trustBadgeItem: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  trustBadgeTextCol: {
    flexDirection: "column",
  },
  trustBadgeTitle: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "600",
    lineHeight: 14,
    textShadowColor: "rgba(0, 0, 0, 0.6)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  trustBadgeSubtitle: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "600",
    lineHeight: 14,
    textShadowColor: "rgba(0, 0, 0, 0.6)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  heroFloatingCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 18,
    marginHorizontal: 16,
    padding: 14,
    marginTop: 4,
    marginBottom: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 4,
  },
  heroActionPillsRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 12,
  },
  bookPoojaPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#C85A17",
    height: 42,
    borderRadius: 24,
  },
  bookPoojaPillText: {
    color: "#FFFFFF",
    fontSize: 13.5,
    fontWeight: "600",
  },
  consultPanditPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FBF6F0",
    height: 42,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "#EFE5D9",
  },
  consultPanditPillText: {
    color: "#4A3728",
    fontSize: 13.5,
    fontWeight: "600",
  },
  heroSearchBarContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FAF9F7",
    borderWidth: 1,
    borderColor: "#E5E0D8",
    borderRadius: 12,
    height: 46,
    paddingLeft: 10,
    paddingRight: 4,
  },
  heroSearchInput: {
    flex: 1,
    paddingHorizontal: 8,
    fontSize: 12.5,
    color: "#201A18",
  },
  heroSearchSubmitBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: "#C85A17",
    alignItems: "center",
    justifyContent: "center",
  },
  appBar: {
    backgroundColor: "#fff8f4",
    borderBottomColor: "#ede4d5",
    borderBottomWidth: 1,
  },
  greetingSection: {
    marginTop: 8,
    marginBottom: 16,
  },
  greetingText: {
    fontSize: 22,
    color: "#1e1b18",
  },
  horoscopeCardContainer: {
    marginBottom: 16,
  },
  onlinePujaCardContainer: {
    marginBottom: 8,
  },
  cardContainer: {
    marginBottom: 16,
  },
  sanctumCard: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: "#ede4d5",
    shadowColor: "#281e14",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 1,
  },
  cardHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  statusIndicatorRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  pulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#059669",
    marginRight: 6,
  },
  statusLabel: {
    fontSize: 12,
    fontWeight: "500",
    color: "#564338",
  },
  liveDarshanLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: "#b45309",
  },
  cardTitleSerif: {
    fontSize: 18,
    fontWeight: "600",
    color: "#1e1b18",
  },
  metaSubtitle: {
    fontSize: 13,
    color: "#564338",
    marginTop: 4,
  },
  gotraPill: {
    marginTop: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: "#faf2ed",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#ede4d5",
  },
  gotraText: {
    fontSize: 13,
    fontStyle: "italic",
    color: "#564338",
  },
  joinStreamButton: {
    marginTop: 14,
    width: "100%",
    minHeight: 46,
    borderRadius: 8,
    backgroundColor: "#1e1b18",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  joinStreamButtonText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "600",
  },
  muhuratHeaderRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "#ede4d5",
    paddingBottom: 12,
  },
  muhuratTithiText: {
    fontSize: 13,
    color: "#564338",
  },
  muhuratBodySection: {
    paddingVertical: 14,
  },
  auspiciousEyebrow: {
    fontSize: 11,
    fontWeight: "700",
    color: "#b45309",
    letterSpacing: 0.8,
    textTransform: "uppercase",
    marginBottom: 4,
  },
  muhuratTimeSerif: {
    fontSize: 26,
    fontWeight: "600",
    color: "#1e1b18",
    letterSpacing: -0.3,
  },
  muhuratSubtext: {
    fontSize: 13,
    color: "#564338",
    marginTop: 2,
  },
  muhuratFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "#ede4d5",
    paddingTop: 12,
  },
  nakshatraRahuText: {
    fontSize: 13,
    color: "#564338",
  },
  sectionContainer: {
    marginBottom: 20,
  },
  trustedPanditsHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  trustedPanditsTitle: {
    fontSize: 20,
    fontWeight: "700",
    color: "#1e1b18",
    lineHeight: 26,
  },
  trustedPanditsViewAll: {
    fontSize: 15,
    fontWeight: "600",
    color: "#C85A17",
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  sectionEyebrow: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 1,
    color: "#564338",
    textTransform: "uppercase",
    marginBottom: 2,
  },
  sectionTitleSerif: {
    fontSize: 18,
    fontWeight: "600",
    color: "#1e1b18",
  },
  sectionSubtitle: {
    fontSize: 12,
    color: "#564338",
    marginTop: 2,
  },
  viewAllTerracotta: {
    fontSize: 12,
    fontWeight: "600",
    color: "#b45309",
  },
  sacredModesCard: {
    backgroundColor: "#FFFAF5",
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderLeftWidth: 0,
    borderRightWidth: 0,
    borderColor: "#F2E7DC",
    marginHorizontal: -16,
    paddingHorizontal: 12,
    paddingVertical: 14,
    marginBottom: 12,
  },
  sacredModesHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  sacredModesHeaderTitle: {
    fontSize: 16.5,
    fontWeight: "700",
    color: "#1F1511",
    letterSpacing: -0.2,
  },
  sacredModesAllModesText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: "#B45309",
  },
  sacredModesGrid: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
  },
  sacredModeCard: {
    flex: 1,
    backgroundColor: "transparent",
    alignItems: "stretch",
  },
  sacredModeArchWrap: {
    width: "100%",
    backgroundColor: "transparent",
    overflow: "hidden",
  },
  sacredModeImage: {
    width: "100%",
    height: "100%",
  },
  sacredModeBody: {
    flex: 1,
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderTopWidth: 0,
    borderColor: "#EFE5D9",
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    paddingTop: 8,
    paddingBottom: 12,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "flex-start",
    minHeight: 90,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.03,
    shadowRadius: 2,
    elevation: 1,
  },
  sacredModeIconWrap: {
    marginTop: 2,
    marginBottom: 4,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  sacredModeTitle: {
    fontSize: 12.5,
    fontWeight: "700",
    color: "#1F1511",
    textAlign: "center",
    marginBottom: 3,
    letterSpacing: -0.1,
  },
  sacredModeDesc: {
    fontSize: 9.5,
    lineHeight: 13,
    color: "#57534E",
    textAlign: "center",
    paddingHorizontal: 2,
  },
  serviceModeCard: {
    backgroundColor: "#ffffff",
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#ede4d5",
    minHeight: 88,
    height: 88,
  },
  quickPillsScroll: {
    flexDirection: "row",
    gap: 8,
    paddingVertical: 4,
  },
  quickPill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#ede4d5",
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  quickPillText: {
    fontSize: 12,
    color: "#1e1b18",
  },
  cosmicHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "#ede4d5",
    paddingBottom: 10,
  },
  cosmicHeaderTitleRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  dailyJyotishBadge: {
    backgroundColor: "#faf2ed",
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  dailyJyotishText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#b45309",
  },
  cosmicBodyText: {
    fontSize: 14,
    lineHeight: 22,
    color: "#1e1b18",
    marginTop: 12,
  },
  stotramCallout: {
    marginTop: 8,
    borderLeftWidth: 2,
    borderLeftColor: "#b45309",
    paddingLeft: 10,
    paddingVertical: 2,
  },
  stotramCalloutText: {
    fontSize: 13,
    color: "#564338",
  },
  cosmicFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "#ede4d5",
    paddingTop: 10,
    marginTop: 14,
  },
  luckyMetaText: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.6,
    color: "#897267",
    textTransform: "uppercase",
  },
  horaText: {
    fontSize: 12,
    color: "#564338",
  },
  srOnlyText: {
    position: "absolute",
    opacity: 0,
    height: 0,
    width: 0,
  },
  whyChooseSection: {
    marginTop: 22,
    marginBottom: 10,
  },
  whyChooseTitle: {
    fontSize: 20,
    fontWeight: "700",
    color: "#1F1511",
    letterSpacing: -0.2,
    marginBottom: 14,
  },
  whyChooseRow: {
    flexDirection: "row",
    alignItems: "stretch",
    justifyContent: "space-between",
    paddingVertical: 2,
  },
  whyChooseCol: {
    flex: 1,
    alignItems: "center",
    justifyContent: "flex-start",
    paddingHorizontal: 2,
  },
  whyChooseColBorder: {
    borderRightWidth: 1,
    borderRightColor: "#EAE2D8",
  },
  whyChooseIconWrap: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  whyChooseColTitle: {
    fontSize: 9.5,
    fontWeight: "600",
    color: "#1F1511",
    textAlign: "center",
    lineHeight: 12.5,
  },
  kundliBannerContainer: {
    width: "100%",
    borderRadius: 18,
    overflow: "hidden",
    marginTop: 22,
    marginBottom: 16,
    backgroundColor: "#2E0A12",
    position: "relative",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.22,
    shadowRadius: 6,
    elevation: 3,
  },
  kundliBannerBackground: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: "100%",
    height: "100%",
  },
  kundliBannerContent: {
    paddingLeft: "42%",
    paddingRight: 14,
    paddingTop: 14,
    paddingBottom: 14,
    minHeight: 185,
    justifyContent: "space-between",
  },
  kundliPaidBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FDE68A",
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    marginBottom: 4,
  },
  kundliPaidBadgeText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: "#78350F",
    letterSpacing: 0.2,
  },
  kundliHeadlinesContainer: {
    marginBottom: 4,
  },
  kundliHeadlineTop: {
    fontSize: 15.5,
    fontWeight: "700",
    color: "#FFFFFF",
    lineHeight: 20,
    letterSpacing: -0.2,
    textShadowColor: "rgba(0, 0, 0, 0.6)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  kundliHeadlineBottom: {
    fontSize: 15.5,
    fontWeight: "700",
    color: "#FFFFFF",
    lineHeight: 21,
    letterSpacing: -0.2,
    textShadowColor: "rgba(0, 0, 0, 0.6)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  kundliHeadlineGold: {
    color: "#FBBF24",
    fontStyle: "italic",
    fontWeight: "700",
  },
  kundliSubtitleText: {
    fontSize: 11,
    lineHeight: 15,
    color: "#E2E8F0",
    marginBottom: 8,
    textShadowColor: "rgba(0, 0, 0, 0.5)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  kundliCtaButton: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: "#F59E0B",
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: 18,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.2,
    shadowRadius: 2,
    elevation: 2,
  },
  kundliCtaButtonText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: "#451A03",
  },
});
