// src/features/booking/screens/BookingsScreen.tsx
import React, { useCallback, useState } from "react";
import { FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  ScreenWrapper,
  AppBar,
  VCard,
  VText,
  EmptyState,
  VTabs,
  TabItem,
  UpcomingPujaCard,
} from "../../../shared/components/index.ts";
import { useTheme } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { CustomerStackParamList } from "../../../shared/types/navigation.ts";
import { formatCurrency, formatDate, formatTime } from "../../../shared/utils/formatters.ts";
import { useBookingHistory } from "../hooks/useBookingHistory.ts";
import {
  buildAdvancePaymentNavigationParams,
  resolveAdvancePaymentRetryState,
} from "../services/bookingService.ts";
import { BookingDetail } from "../types/booking.types.ts";

type CustomerNavigationProp = NativeStackNavigationProp<CustomerStackParamList>;

export const BookingsScreen: React.FC = () => {
  const navigation = useNavigation<CustomerNavigationProp>();
  const [filter, setFilter] = useState<string>("all");

  const { colors, spacing } = useTheme();
  const { pick } = useLanguage();

  const {
    bookings,
    advanceOrders,
    loading,
    refreshing,
    refresh,
    loadMore,
  } = useBookingHistory(filter);

  // Automatically refresh latest booking status when returning to My Pujas
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh])
  );

  const filters: TabItem[] = [
    { id: "all", label: "All" },
    { id: "upcoming", label: "Upcoming" },
    { id: "completed", label: "Completed" },
    { id: "cancelled", label: "Cancelled" },
  ];

  const renderBookingItem = ({ item }: { item: BookingDetail }) => {
    const startDate = new Date(item.scheduled_start_at);
    // An advance can only be retried from the order that was already created for this booking.
    const advanceOrder = advanceOrders.get(item.id) ?? null;
    const advanceRetryState = resolveAdvancePaymentRetryState(item.status, advanceOrder);
    const isAdvanceRetryable = advanceRetryState === "retryable" && advanceOrder !== null;
    const locationStr =
      item.service_mode === "temple"
        ? (item.location?.temple_name_snapshot || (item.location?.city ? `${item.location.city} Temple` : "Temple Sanctum"))
        : item.service_mode === "home"
        ? (item.location?.address_snapshot || (item.location?.city ? `${item.location.city} Residence` : "Devotee Residence"))
        : pick("लाइव वीडियो गर्भगृह", "Live Video Sanctum");

    return (
      <UpcomingPujaCard
        pujaName={item.puja_service?.name || "Vedic Puja"}
        location={locationStr}
        serviceMode={item.service_mode as any}
        status={item.status}
        dateString={formatDate(startDate)}
        timeString={formatTime(startDate)}
        panditName={item.pandit?.display_name || undefined}
        sankalpName={(item as any).notes || undefined}
        onPress={() => navigation.navigate("BookingDetail", { bookingId: item.id })}
        onActionPress={() => {
          if (isAdvanceRetryable && advanceOrder) {
            // navigate (not replace): dismissing Razorpay returns the customer to My Pujas so the
            // same order can be retried. No new booking or payment order is created here.
            navigation.navigate(
              "BookingPayment",
              buildAdvancePaymentNavigationParams(item, advanceOrder)
            );
            return;
          }
          navigation.navigate("BookingDetail", { bookingId: item.id });
        }}
        actionLabel={
          isAdvanceRetryable && advanceOrder
            ? pick(
                `पूर्ण भुगतान करें · ${formatCurrency(advanceOrder.amount)}`,
                `Complete Payment · ${formatCurrency(advanceOrder.amount)}`
              )
            : item.status === "completed"
            ? pick("पूर्ण विवरण देखें", "View Completed Details")
            : pick("विवरण देखें", "View Booking Details")
        }
        noticeText={
          advanceRetryState === "expired"
            ? pick(
                "भुगतान विंडो समाप्त हो गई है। अदत्त बुकिंग स्वतः मुक्त हो जाती है।",
                "The payment window for this ritual has expired. Unpaid bookings are released automatically."
              )
            : undefined
        }
        style={{ marginBottom: spacing.md }}
        testID={`booking-card-${item.id}`}
      />
    );
  };

  return (
    <ScreenWrapper
      safeArea="all"
      scrollable={false}
      headerComponent={
        <AppBar
          title={pick("मेरी पूजाएं", "My Pujas")}
          subtitle={pick("सत्यापित पूजा एवं आगामी अनुष्ठानों का प्रबंधन", "Manage your sacred bookings and upcoming ceremonies")}
          showBrandGlyph={true}
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
        />
      }
      contentContainerStyle={{ flex: 1, paddingHorizontal: spacing.md }}
    >
      {/* Filter Tabs via Territory G VTabs */}
      <View style={styles.tabsWrap}>
        <VTabs
          tabs={filters}
          activeTab={filter}
          onTabChange={(tabId) => setFilter(tabId)}
          variant="pill"
        />
      </View>

      {/* Booking List */}
      <FlatList
        data={bookings}
        keyExtractor={(item) => item.id}
        renderItem={renderBookingItem}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={colors.brandPrimary}
          />
        }
        ListEmptyComponent={
          !loading ? (
            <VCard variant="default" style={styles.emptyCard}>
              <EmptyState
                title="No Rituals Found"
                description={
                  filter === "all"
                    ? "You have not scheduled any ritual bookings yet. Explore sanctified ceremonies from Kashi."
                    : `No ${filter} rituals found.`
                }
                actionTitle="Explore Rituals"
                onAction={() => navigation.navigate("PujaList" as any)}
              />
            </VCard>
          ) : undefined
        }
      />
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  tabsWrap: {
    paddingVertical: 8,
  },
  listContent: {
    paddingBottom: 24,
    paddingTop: 4,
  },
  emptyCard: {
    padding: 24,
    alignItems: "center",
  },
});
