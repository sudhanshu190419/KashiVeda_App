// src/navigation/RootNavigator.tsx
import React, { useMemo } from "react";
import { DefaultTheme, DarkTheme, LinkingOptions, NavigationContainer } from "@react-navigation/native";
import { LoadingState } from "../shared/components/ui/LoadingState.tsx";
import { useAuth } from "../features/auth/AuthContext.tsx";
import { useDeviceTokenSync } from "../features/notifications/hooks/useDeviceTokenSync.ts";
import { NotificationPermissionModal } from "../features/notifications/components/NotificationPermissionModal.tsx";
import { AdminNoticeScreen } from "../shared/screens/AdminNoticeScreen.tsx";
import { useTheme } from "../shared/theme/index.ts";
import { AuthNavigator } from "./AuthNavigator.tsx";
import { CustomerNavigator } from "./CustomerNavigator.tsx";
import { PanditNavigator } from "./PanditNavigator.tsx";

const linking: LinkingOptions<any> = {
  prefixes: ["kashiveda://", "https://kashiveda.org"],
  config: {
    screens: {
      Login: "login",
      Register: "register",
      ForgotPassword: "forgot-password",
      ResetPassword: "reset-password",
    },
  },
};

export const RootNavigator: React.FC = () => {
  const { session, user, roles, activeMode, isLoading } = useAuth();
  const { colors, isDark } = useTheme();

  const navigationTheme = useMemo(
    () => ({
      ...(isDark ? DarkTheme : DefaultTheme),
      colors: {
        ...(isDark ? DarkTheme.colors : DefaultTheme.colors),
        background: colors.surfaceBase,
      },
    }),
    [isDark, colors.surfaceBase]
  );

  // Android FCM device token registry & permission flow coordination
  const {
    showRationaleModal,
    handleOpenSettings,
    handleDismissRationale,
  } = useDeviceTokenSync({
    userId: user?.id,
    activeMode: activeMode === "pandit" ? "pandit" : "customer",
  });

  if (isLoading) {
    return <LoadingState message="Initializing KashiVeda..." />;
  }

  return (
    <>
      <NavigationContainer linking={linking} theme={navigationTheme}>
        {!session || !user ? (
          <AuthNavigator />
        ) : roles.includes("admin") || roles.includes("super_admin") ? (
          <AdminNoticeScreen />
        ) : activeMode === "pandit" && roles.includes("pandit") ? (
          <PanditNavigator />
        ) : (
          <CustomerNavigator />
        )}
      </NavigationContainer>
      <NotificationPermissionModal
        visible={showRationaleModal}
        isSettingsMode
        onAllow={handleOpenSettings}
        onDismiss={handleDismissRationale}
      />
    </>
  );
};
