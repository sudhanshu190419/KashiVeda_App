// src/shared/types/navigation.ts

export type AuthStackParamList = {
  Login: undefined;
  Register: undefined;
  ForgotPassword: undefined;
  ResetPassword: { recoveryToken?: string } | undefined;
};

export type CustomerTabParamList = {
  Home: undefined;
  Explore: { initialTab?: "pujas" | "pandits"; serviceMode?: "home" | "temple" | "remote" } | undefined;
  Kundli: undefined;
  Temples: undefined;
  Profile: undefined;
};

export type CustomerStackParamList = {
  CustomerTabs: { screen?: keyof CustomerTabParamList; params?: any } | undefined;
  Bookings: undefined;
  TempleDetail: { templeId: string; templeName?: string };
  Panchang: undefined;
  PujaCategoryList: undefined;
  PujaList: {
    categoryId?: string;
    categoryName?: string;
    serviceMode?: "home" | "temple" | "remote";
    modeTitle?: string;
  } | undefined;
  PujaDetail: {
    pujaId: string;
    pujaName?: string;
    serviceMode?: "home" | "temple" | "remote";
  };
  PanditDirectory: {
    pujaServiceId?: string;
    pujaName?: string;
    serviceMode?: "home" | "temple" | "remote";
  } | undefined;
  PanditDetail: { panditId: string; panditName?: string };
  BookingWizard: {
    pujaId?: string;
    pujaName?: string;
    panditId?: string;
    serviceMode?: "home" | "temple" | "remote";
    templeId?: string;
    templeName?: string;
  };
  BookingPayment: {
    bookingId: string;
    paymentOrderId: string;
    bookingNumber: string;
    advanceAmount: number;
    pujaName: string;
    panditName: string;
    isBalancePayment?: boolean;
    isFullPayment?: boolean;
    totalAmount?: number;
    /** Opened from an unresolved earlier balance attempt: start unconfirmed, never Pay first. */
    awaitingConfirmation?: boolean;
  };
  BookingSuccess: { bookingId: string; isBalancePayment?: boolean; amountPaid?: number };
  BookingDetail: { bookingId: string };
  KundliWizard: { panditId?: string; panditName?: string } | undefined;
  KundliPayment: {
    kundliOrderId: string;
    paymentOrderId: string;
    orderNumber?: string;
    amount: number;
    panditName: string;
  };
  KundliOrders: undefined;
  KundliDetail: { orderId: string };
  FreeKundliWizard: undefined;
  FreeKundliResult: { kundliData: any };
  DailyHoroscope: { initialRashiId?: number } | undefined;
  Astrology: undefined;
  AstrologyPlanDetail: { planId: string; returnTo?: "DailyHoroscope" | "Astrology" };
  AstrologyPayment: {
    subscriptionId: string;
    paymentOrderId: string;
    planId: string;
    planName: string;
    amount: number;
    currency: string;
    durationDays: number;
    returnTo?: "DailyHoroscope" | "Astrology";
  };
  AstrologySubscription: undefined;
  AstrologyContent: undefined;
  AstrologyContentDetail: { contentId: string };
  AstrologyDeliveries: undefined;
  PanditApplicationWizard: undefined;
  PanditApplicationStatus: undefined;
  CustomerLiveSession: {
    bookingId: string;
    roomName: string;
    token: string;
    serverUrl: string;
    pujaName: string;
    panditName: string;
    scheduledEndAt?: string;
    cutoffAt?: string;
  };
  SavedAddresses: undefined;
  KundliProfiles: undefined;
  Notifications: undefined;
  NotificationSettings: undefined;
};

export type PanditTabParamList = {
  PanditDashboard: undefined;
  PanditBookings: undefined;
  PanditAvailability: undefined;
  PanditKundli: undefined;
  PanditProfile: undefined;
};

export type PanditStackParamList = {
  PanditTabs: undefined;
  PanditBookingDetail: { bookingId: string };
  PanditUnavailableBlocks: undefined;
  PanditLiveSession: {
    bookingId: string;
    roomName: string;
    token: string;
    serverUrl: string;
    pujaName: string;
    scheduledEndAt?: string;
    cutoffAt?: string;
  };
  PanditEarnings: undefined;
  PanditServiceLocation: undefined;
  PanditPayoutSetup: undefined;
  PanditTemples: undefined;
  PanditNotifications: undefined;
  PanditNotificationSettings: undefined;
};

export type RootStackParamList = {
  Auth: undefined;
  Customer: undefined;
  Pandit: undefined;
  AdminNotice: undefined;
};
