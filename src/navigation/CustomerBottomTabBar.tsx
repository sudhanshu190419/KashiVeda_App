// src/navigation/CustomerBottomTabBar.tsx
import React from "react";
import {
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, {
  Circle,
  Defs,
  Line,
  LinearGradient,
  Path,
  Polygon,
  Rect,
  Stop,
} from "react-native-svg";
import { useTheme } from "../shared/theme/index.ts";
import { useLanguage } from "../shared/i18n/index.ts";

export const CustomerBottomTabBar: React.FC<BottomTabBarProps> = ({
  state,
  descriptors,
  navigation,
}) => {
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { isDark } = useTheme();
  const { language } = useLanguage();
  const isHi = language === "hi";

  const bottomInset = Math.max(insets.bottom, 8);
  const crestH = 26; // Upward central dome extension
  const flatBarH = 64; // Height of the flat bar body
  const totalH = flatBarH + crestH + bottomInset;
  const W = windowWidth;
  const cx = W / 2;

  // Exact color scheme matching reference image
  const bgColor = isDark ? "#1C1814" : "#FFFDF8";
  const borderColor = isDark ? "#3A2E26" : "#EFE3D5";
  const inactiveColor = isDark ? "#A89A8E" : "#3A2E26";
  const activeColor = "#C45A04"; // Sacred saffron terracotta
  const haloGold = isDark ? "#C87C28" : "#DE9234";
  const haloJewel = isDark ? "#B86C20" : "#CC7318";

  // Center button & dome geometry:
  const cyBtn = 38;
  const rBtn = 23; // 46x46 circular button
  const domeRadius = 46;
  const domeApexY = 8.0;
  const innerArcApexY = 11.6;
  const jewelY = 9.8;
  const cornerRadius = 24;

  // SVG curved shell with central upward dome (filled background, no stroke)
  const shellPathData = `
    M 0,${crestH + cornerRadius}
    Q 0,${crestH} ${cornerRadius},${crestH}
    L ${cx - domeRadius},${crestH}
    C ${cx - 26},${crestH} ${cx - 17},${domeApexY} ${cx},${domeApexY}
    C ${cx + 17},${domeApexY} ${cx + 26},${crestH} ${cx + domeRadius},${crestH}
    L ${W - cornerRadius},${crestH}
    Q ${W},${crestH} ${W},${crestH + cornerRadius}
    L ${W},${totalH}
    L 0,${totalH}
    Z
  `;

  // Left flat border line
  const leftBorderData = `
    M 0,${crestH + cornerRadius}
    Q 0,${crestH} ${cornerRadius},${crestH}
    L ${cx - domeRadius},${crestH}
  `;

  // Right flat border line
  const rightBorderData = `
    M ${cx + domeRadius},${crestH}
    L ${W - cornerRadius},${crestH}
    Q ${W},${crestH} ${W},${crestH + cornerRadius}
  `;

  // Sacred Golden / Orange Dome Crest Arc (Crowning UPON the dome crest)
  // Perfectly overlays the central dome apex without any white line poking above
  const domeCrestArcData = `
    M ${cx - domeRadius},${crestH}
    C ${cx - 26},${crestH} ${cx - 17},${domeApexY} ${cx},${domeApexY}
    C ${cx + 17},${domeApexY} ${cx + 26},${crestH} ${cx + domeRadius},${crestH}
  `;

  // Inner Golden Halo Arc (concentric inside the dome, floating gracefully above the Kundli button)
  const innerHaloArcData = `
    M ${cx - 18},${innerArcApexY + 3.2}
    C ${cx - 8},${innerArcApexY} ${cx + 8},${innerArcApexY} ${cx + 18},${innerArcApexY + 3.2}
  `;

  // Render individual custom tab icons
  const renderTabIcon = (routeName: string, isFocused: boolean) => {
    const strokeColor = isFocused ? activeColor : inactiveColor;
    const strokeW = 1.85;

    switch (routeName) {
      case "Home":
        return (
          <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
            {/* Temple / House roof & outer walls with rounded peak */}
            <Path
              d="M 3.5 11 L 11.15 4.3 C 11.65 3.9 12.35 3.9 12.85 4.3 L 20.5 11 V 19.5 C 20.5 20.3 19.8 21 19 21 H 5 C 4.2 21 3.5 20.3 3.5 19.5 V 11 Z"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Arched doorway */}
            <Path
              d="M 9.5 21 V 15 C 9.5 13.6 10.6 12.5 12 12.5 C 13.4 12.5 14.5 13.6 14.5 15 V 21"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        );

      case "Explore": // Pujas tab: Exact 5-petal Sacred Lotus
        return (
          <Svg width={28} height={24} viewBox="0 0 32 24" fill="none">
            {/* Center pointed petal */}
            <Path
              d="M 16 2.5 C 13.2 6.5 12 11.5 16 19 C 20 11.5 18.8 6.5 16 2.5 Z"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Left inner petal */}
            <Path
              d="M 14.5 18.5 C 10.5 17.5 6.2 12.5 7.5 7.5 C 9.5 7.5 12 9 13.5 11"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Right inner petal */}
            <Path
              d="M 17.5 18.5 C 21.5 17.5 25.8 12.5 24.5 7.5 C 22.5 7.5 20 9 18.5 11"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Left outer horizontal petal */}
            <Path
              d="M 8.5 16.5 C 5 16.5 2 15 2 13.5 C 2.5 12.5 5.5 11.5 7.5 11.5"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Right outer horizontal petal */}
            <Path
              d="M 23.5 16.5 C 27 16.5 30 15 30 13.5 C 29.5 12.5 26.5 11.5 24.5 11.5"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Bottom calyx arc */}
            <Path
              d="M 7 19.5 C 11.5 22.5 20.5 22.5 25 19.5"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
          </Svg>
        );

      case "Temples": // Temples tab: Sacred Hindu Temple Mandir with Shikhara and Kalash
        return (
          <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
            {/* Kalash Pinnacle & Sacred Dhwaja (flag) */}
            <Path
              d="M 12 2 L 12 4.5 M 12 3 L 14.5 3.8 L 12 4.5"
              stroke={strokeColor}
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Shikhara / Vimana Spire */}
            <Path
              d="M 12 4.5 L 6.5 11 L 17.5 11 Z"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinejoin="round"
            />
            {/* Mandapa Outer Pillars */}
            <Line
              x1={7.5}
              y1={11}
              x2={7.5}
              y2={19}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
            <Line
              x1={16.5}
              y1={11}
              x2={16.5}
              y2={19}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
            {/* Garbhagriha Inner Sanctum Arch */}
            <Path
              d="M 9.5 19 C 9.5 15.5 14.5 15.5 14.5 19"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
            {/* Base Plinth (Adhishthana) Tier 1 & Tier 2 */}
            <Line
              x1={5}
              y1={19}
              x2={19}
              y2={19}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
            <Line
              x1={3.5}
              y1={21.5}
              x2={20.5}
              y2={21.5}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
          </Svg>
        );

      case "Bookings": // Backward-compatibility fallback for My Pujas tab
        return (
          <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
            {/* Rounded calendar frame */}
            <Rect
              x={3}
              y={5}
              width={18}
              height={15.5}
              rx={3.5}
              stroke={strokeColor}
              strokeWidth={strokeW}
            />
            {/* Left binder loop */}
            <Line
              x1={7.5}
              y1={2.5}
              x2={7.5}
              y2={5.5}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
            {/* Right binder loop */}
            <Line
              x1={16.5}
              y1={2.5}
              x2={16.5}
              y2={5.5}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
            {/* Calendar header bar line */}
            <Line
              x1={3}
              y1={9.5}
              x2={21}
              y2={9.5}
              stroke={strokeColor}
              strokeWidth={1.5}
            />
            {/* Date dots grid (2 rows of 3) */}
            <Circle cx={7.5} cy={13} r={1.15} fill={strokeColor} />
            <Circle cx={12} cy={13} r={1.15} fill={strokeColor} />
            <Circle cx={16.5} cy={13} r={1.15} fill={strokeColor} />
            <Circle cx={7.5} cy={16.5} r={1.15} fill={strokeColor} />
            <Circle cx={12} cy={16.5} r={1.15} fill={strokeColor} />
            <Circle cx={16.5} cy={16.5} r={1.15} fill={strokeColor} />
          </Svg>
        );

      case "Profile": // Account tab: Sleek user silhouette
        return (
          <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
            {/* Head circle */}
            <Circle cx={12} cy={7.5} r={4.2} stroke={strokeColor} strokeWidth={strokeW} />
            {/* Shoulder arch */}
            <Path
              d="M 4.5 19.5 C 4.5 15.5 7.8 13.2 12 13.2 C 16.2 13.2 19.5 15.5 19.5 19.5"
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
            {/* Base line */}
            <Line
              x1={4.5}
              y1={19.5}
              x2={19.5}
              y2={19.5}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
            />
          </Svg>
        );

      default:
        return null;
    }
  };

  const getTabLabel = (routeName: string) => {
    switch (routeName) {
      case "Home":
        return isHi ? "होम" : "Home";
      case "Explore":
        return isHi ? "पूजाएं" : "Pujas";
      case "Kundli":
        return isHi ? "कुण्डली" : "Kundli";
      case "Temples":
        return isHi ? "मंदिर" : "Temples";
      case "Bookings":
        return isHi ? "मेरी पूजाएं" : "My Pujas";
      case "Profile":
        return isHi ? "खाता" : "Account";
      default:
        return routeName;
    }
  };

  return (
    <View style={[styles.wrapper, { height: totalH, marginTop: -crestH }]}>
      {/* Background SVG Canvas with curved dome & decorative halo */}
      <Svg
        width={W}
        height={totalH}
        viewBox={`0 0 ${W} ${totalH}`}
        style={StyleSheet.absoluteFill}
      >
        <Defs>
          <LinearGradient id="kundliButtonGrad" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor="#D96B1C" />
            <Stop offset="100%" stopColor="#B84B08" />
          </LinearGradient>
        </Defs>

        {/* Traditional Corner Filigree Watermarks */}
        <Path
          d="M 6,36 C 14,34 22,42 16,50 C 26,44 32,56 22,66 C 14,60 10,48 6,36 Z"
          fill="#F2E4D4"
          opacity={isDark ? 0.08 : 0.28}
        />
        <Path
          d={`M ${W - 6},36 C ${W - 14},34 ${W - 22},42 ${W - 16},50 C ${W - 26},44 ${W - 32},56 ${W - 22},66 C ${W - 14},60 ${W - 10},48 ${W - 6},36 Z`}
          fill="#F2E4D4"
          opacity={isDark ? 0.08 : 0.28}
        />

        {/* Main curved navbar shell (fill only, no stroke to prevent any white line poking above) */}
        <Path
          d={shellPathData}
          fill={bgColor}
        />

        {/* Left flat bar border */}
        <Path
          d={leftBorderData}
          stroke={borderColor}
          strokeWidth={1}
          fill="none"
        />

        {/* Right flat bar border */}
        <Path
          d={rightBorderData}
          stroke={borderColor}
          strokeWidth={1}
          fill="none"
        />

        {/* Sacred Golden / Orange Dome Crest Arc (crowning UPON the white dome line) */}
        <Path
          d={domeCrestArcData}
          stroke={haloGold}
          strokeWidth={1.5}
          fill="none"
          strokeLinecap="round"
        />

        {/* Inner Concentric Golden Halo Arc (nested inside the dome, above Kundli button) */}
        <Path
          d={innerHaloArcData}
          stroke={haloGold}
          strokeWidth={1.25}
          fill="none"
          strokeLinecap="round"
        />

        {/* Halo jewel dot directly between the dome crest and inner halo arc */}
        <Circle cx={cx} cy={jewelY} r={1.15} fill={haloJewel} />
      </Svg>

      {/* Raised Floating Kundli Center Button */}
      <View
        pointerEvents="box-none"
        style={[
          styles.kundliCenterContainer,
          {
            left: cx - rBtn,
            top: cyBtn - rBtn,
          },
        ]}
      >
        <TouchableOpacity
          activeOpacity={0.88}
          onPress={() => {
            const kundliRoute = state.routes.find((r) => r.name === "Kundli");
            if (kundliRoute) {
              const event = navigation.emit({
                type: "tabPress",
                target: kundliRoute.key,
                canPreventDefault: true,
              });
              if (!event.defaultPrevented) {
                navigation.navigate("Kundli");
              }
            }
          }}
          accessibilityRole="tab"
          accessibilityLabel={isHi ? "कुण्डली टैब" : "Kundli Tab"}
          style={[
            styles.kundliButtonOuter,
            {
              backgroundColor: isDark ? "#2A1E14" : "#FFFDF8",
              borderColor: "#DE8A3A",
            },
          ]}
        >
          {/* Inner Glowing Saffron-Terracotta Disc */}
          <View style={styles.kundliButtonInner}>
            <Svg width={25} height={25} viewBox="0 0 28 28" fill="none">
              {/* Outer rounded square */}
              <Rect
                x={2}
                y={2}
                width={24}
                height={24}
                rx={2.2}
                stroke="#FFF7EE"
                strokeWidth={1.8}
                fill="none"
              />
              {/* Corner to corner diagonals */}
              <Line x1={2} y1={2} x2={26} y2={26} stroke="#FFF7EE" strokeWidth={1.8} />
              <Line x1={26} y1={2} x2={2} y2={26} stroke="#FFF7EE" strokeWidth={1.8} />
              {/* Inner Diamond touching edge midpoints */}
              <Polygon
                points="14,2 26,14 14,26 2,14"
                stroke="#FFF7EE"
                strokeWidth={1.8}
                fill="none"
              />
            </Svg>
          </View>
        </TouchableOpacity>
      </View>

      {/* Row of 5 Tab items with unified baseline alignment */}
      <View
        style={[
          styles.tabsRow,
          {
            top: crestH,
            height: flatBarH,
          },
        ]}
      >
        {state.routes.map((route, index) => {
          const isFocused = state.index === index;
          const isKundli = route.name === "Kundli";
          const label = getTabLabel(route.name);

          const onPress = () => {
            const event = navigation.emit({
              type: "tabPress",
              target: route.key,
              canPreventDefault: true,
            });

            if (!isFocused && !event.defaultPrevented) {
              navigation.navigate(route.name);
            }
          };

          if (isKundli) {
            // Render label beneath the raised center button with zero overlap
            return (
              <TouchableOpacity
                key={route.key}
                activeOpacity={0.85}
                onPress={onPress}
                accessibilityRole="tab"
                accessibilityState={{ selected: isFocused }}
                accessibilityLabel={label}
                style={styles.tabItem}
              >
                <View style={styles.kundliLabelSpacer} />
                <Text
                  style={[
                    styles.tabLabel,
                    styles.kundliTabLabel,
                    { color: activeColor },
                  ]}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              </TouchableOpacity>
            );
          }

          return (
            <TouchableOpacity
              key={route.key}
              activeOpacity={0.75}
              onPress={onPress}
              accessibilityRole="tab"
              accessibilityState={{ selected: isFocused }}
              accessibilityLabel={label}
              style={styles.tabItem}
            >
              <View style={styles.iconContainer}>
                {renderTabIcon(route.name, isFocused)}
              </View>
              <Text
                style={[
                  styles.tabLabel,
                  {
                    color: isFocused ? activeColor : inactiveColor,
                    fontWeight: isFocused ? "700" : "500",
                  },
                ]}
                numberOfLines={1}
              >
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: "transparent",
    shadowColor: "#8C4A15",
    shadowOffset: { width: 0, height: -3 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 10,
  },
  tabsRow: {
    position: "absolute",
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-around",
  },
  tabItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "flex-start",
    paddingTop: 6,
  },
  iconContainer: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 5,
  },
  tabLabel: {
    fontSize: 11.5,
    letterSpacing: -0.1,
    textAlign: "center",
    lineHeight: 14,
  },
  kundliCenterContainer: {
    position: "absolute",
    width: 46,
    height: 46,
    zIndex: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  kundliButtonOuter: {
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#8C3C04",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.28,
    shadowRadius: 6,
    elevation: 8,
  },
  kundliButtonInner: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#C45A04",
    alignItems: "center",
    justifyContent: "center",
  },
  kundliLabelSpacer: {
    height: 38,
  },
  kundliTabLabel: {
    fontWeight: "700",
  },
});
