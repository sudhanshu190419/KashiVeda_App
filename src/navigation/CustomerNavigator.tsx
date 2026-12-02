// src/navigation/CustomerNavigator.tsx
import React from "react";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import {
  BookingDetailsScreen,
  BookingPaymentScreen,
  BookingSuccessScreen,
  BookingWizardScreen,
  BookingsScreen,
  CustomerLiveSessionScreen,
} from "../features/booking/index.ts";
import {
  ExploreScreen,
  HomeScreen,
  PanchangScreen,
  PanditDetailScreen,
  PanditDirectoryScreen,
  PujaCategoryListScreen,
  PujaDetailScreen,
  PujaListScreen,
} from "../features/discovery/index.ts";
import {
  KundliDetailScreen,
  KundliOrdersScreen,
  KundliPaymentScreen,
  KundliProfilesScreen,
  KundliScreen,
  KundliWizardScreen,
} from "../features/kundli/index.ts";
import { SavedAddressesScreen } from "../features/address/index.ts";
import {
  FreeKundliWizardScreen,
  FreeKundliResultScreen,
} from "../features/kundli/free/index.ts";
import {
  AstrologyContentDetailScreen,
  AstrologyContentScreen,
  AstrologyDeliveriesScreen,
  AstrologyPaymentScreen,
  AstrologyPlanDetailScreen,
  AstrologyScreen,
  AstrologySubscriptionScreen,
  DailyHoroscopeScreen,
} from "../features/astrology/index.ts";
import { ProfileScreen, NotificationsScreen } from "../features/auth/index.ts";
import { NotificationPreferencesScreen } from "../features/notifications/index.ts";
import { PanditApplicationWizardScreen, PanditApplicationStatusScreen } from "../features/pandit/index.ts";
import { TemplesScreen, TempleDetailScreen } from "../features/temple/index.ts";
import { CustomerBottomTabBar } from "./CustomerBottomTabBar.tsx";
import { useTheme } from "../shared/theme/index.ts";
import {
  CustomerStackParamList,
  CustomerTabParamList,
} from "../shared/types/index.ts";

const Tab = createBottomTabNavigator<CustomerTabParamList>();
const Stack = createNativeStackNavigator<CustomerStackParamList>();

const CustomerTabNavigator: React.FC = () => {
  return (
    <Tab.Navigator
      tabBar={(props) => <CustomerBottomTabBar {...props} />}
      screenOptions={{
        headerShown: false,
      }}
    >
      <Tab.Screen
        name="Home"
        component={HomeScreen}
        options={{
          tabBarLabel: "Home",
        }}
      />
      <Tab.Screen
        name="Explore"
        component={ExploreScreen}
        options={{
          tabBarLabel: "Pujas",
        }}
      />
      <Tab.Screen
        name="Kundli"
        component={KundliScreen}
        options={{
          tabBarLabel: "Kundli",
        }}
      />
      <Tab.Screen
        name="Temples"
        component={TemplesScreen}
        options={{
          tabBarLabel: "Temples",
        }}
      />
      <Tab.Screen
        name="Profile"
        component={ProfileScreen}
        options={{
          tabBarLabel: "Account",
        }}
      />
    </Tab.Navigator>
  );
};

export const CustomerNavigator: React.FC = () => {
  const { colors } = useTheme();

  return (
    <Stack.Navigator
      screenOptions={{
        headerShown: false,
        animation: "slide_from_right",
        contentStyle: {
          backgroundColor: colors.surfaceBase,
        },
      }}
    >
      <Stack.Screen
        name="CustomerTabs"
        component={CustomerTabNavigator}
        options={{
          animation: "none",
        }}
      />
      <Stack.Screen name="Bookings" component={BookingsScreen} />
      <Stack.Screen name="TempleDetail" component={TempleDetailScreen} />
      <Stack.Screen name="Panchang" component={PanchangScreen} />
      <Stack.Screen name="PujaCategoryList" component={PujaCategoryListScreen} />
      <Stack.Screen name="PujaList" component={PujaListScreen} />
      <Stack.Screen name="PujaDetail" component={PujaDetailScreen} />
      <Stack.Screen name="PanditDirectory" component={PanditDirectoryScreen} />
      <Stack.Screen name="PanditDetail" component={PanditDetailScreen} />
      <Stack.Screen name="BookingWizard" component={BookingWizardScreen} />
      <Stack.Screen name="BookingPayment" component={BookingPaymentScreen} />
      <Stack.Screen name="BookingSuccess" component={BookingSuccessScreen} />
      <Stack.Screen name="BookingDetail" component={BookingDetailsScreen} />
      <Stack.Screen name="KundliWizard" component={KundliWizardScreen} />
      <Stack.Screen name="KundliPayment" component={KundliPaymentScreen} />
      <Stack.Screen name="KundliOrders" component={KundliOrdersScreen} />
      <Stack.Screen name="KundliDetail" component={KundliDetailScreen} />
      <Stack.Screen name="FreeKundliWizard" component={FreeKundliWizardScreen} />
      <Stack.Screen name="FreeKundliResult" component={FreeKundliResultScreen} />
      <Stack.Screen name="DailyHoroscope" component={DailyHoroscopeScreen} />
      <Stack.Screen name="Astrology" component={AstrologyScreen} />
      <Stack.Screen name="AstrologyPlanDetail" component={AstrologyPlanDetailScreen} />
      <Stack.Screen name="AstrologyPayment" component={AstrologyPaymentScreen} />
      <Stack.Screen name="AstrologySubscription" component={AstrologySubscriptionScreen} />
      <Stack.Screen name="AstrologyContent" component={AstrologyContentScreen} />
      <Stack.Screen name="AstrologyContentDetail" component={AstrologyContentDetailScreen} />
      <Stack.Screen name="AstrologyDeliveries" component={AstrologyDeliveriesScreen} />
      <Stack.Screen name="PanditApplicationWizard" component={PanditApplicationWizardScreen} />
      <Stack.Screen name="PanditApplicationStatus" component={PanditApplicationStatusScreen} />
      <Stack.Screen name="CustomerLiveSession" component={CustomerLiveSessionScreen} />
      <Stack.Screen name="SavedAddresses" component={SavedAddressesScreen} />
      <Stack.Screen name="KundliProfiles" component={KundliProfilesScreen} />
      <Stack.Screen name="Notifications" component={NotificationsScreen} />
      <Stack.Screen name="NotificationSettings" component={NotificationPreferencesScreen} />
    </Stack.Navigator>
  );
};
