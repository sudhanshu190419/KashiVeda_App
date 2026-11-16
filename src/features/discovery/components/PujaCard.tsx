// src/features/discovery/components/PujaCard.tsx
import React, { useState } from "react";
import { Image, StyleSheet, TouchableOpacity, View } from "react-native";
import { Text } from "../../../shared/components/ui/index.ts";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { PujaService } from "../types/discovery.ts";

interface PujaCardProps {
  puja: PujaService;
  onPress: () => void;
  onBookPress?: () => void;
  imageUrl?: string;
  testID?: string;
}

const LOCAL_PUJA_IMAGES: Record<string, any> = {
  griha: require("../../../shared/assets/images/pujas/puja_griha.png"),
  vastu: require("../../../shared/assets/images/pujas/puja_griha.png"),
  havan: require("../../../shared/assets/images/pujas/puja_griha.png"),
  rudra: require("../../../shared/assets/images/pujas/puja_rudrabhishek.png"),
  shiva: require("../../../shared/assets/images/pujas/puja_rudrabhishek.png"),
  mahamrityunjaya: require("../../../shared/assets/images/pujas/puja_rudrabhishek.png"),
  lakshmi: require("../../../shared/assets/images/pujas/puja_lakshmi.png"),
  dhan: require("../../../shared/assets/images/pujas/puja_lakshmi.png"),
  ganesh: require("../../../shared/assets/images/pujas/puja_ganesh.png"),
  vinayak: require("../../../shared/assets/images/pujas/puja_ganesh.png"),
  satyanarayan: require("../../../shared/assets/images/pujas/puja_satyanarayan.png"),
  katha: require("../../../shared/assets/images/pujas/puja_satyanarayan.png"),
  navgrah: require("../../../shared/assets/images/pujas/puja_navgraha.png"),
  shanti: require("../../../shared/assets/images/pujas/puja_navgraha.png"),
};

export const DEFAULT_PUJA_IMAGES: Record<string, string> = {
  rudra: "https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&w=600&h=300&q=80",
  shiva: "https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&w=600&h=300&q=80",
  mahamrityunjaya: "https://images.unsplash.com/photo-1620766182966-c6eb5ed2b788?auto=format&fit=crop&w=600&h=300&q=80",
  havan: "https://images.unsplash.com/photo-1620766182966-c6eb5ed2b788?auto=format&fit=crop&w=600&h=300&q=80",
  ganesh: "https://images.unsplash.com/photo-1567591414240-e2b2600d8328?auto=format&fit=crop&w=600&h=300&q=80",
  lakshmi: "https://images.unsplash.com/photo-1567591414240-e2b2600d8328?auto=format&fit=crop&w=600&h=300&q=80",
  navgraha: "https://images.unsplash.com/photo-1608658826588-e9f85c4bfdbd?auto=format&fit=crop&w=600&h=300&q=80",
  griha: "https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=600&h=300&q=80",
  vastu: "https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=600&h=300&q=80",
};

export const DEFAULT_PUJA_BENEFITS: Record<string, { en: string; hi: string }> = {
  griha: {
    en: "For peace and positivity in home",
    hi: "घर में सुख, शांति एवं सकारात्मक ऊर्जा हेतु",
  },
  vastu: {
    en: "For peace and positivity in home",
    hi: "वास्तु दोष निवारण एवं सकारात्मकता हेतु",
  },
  rudra: {
    en: "For health, protection and removal of obstacles",
    hi: "आरोग्य, सुरक्षा एवं बाधा निवारण हेतु",
  },
  shiva: {
    en: "For health, protection and removal of obstacles",
    hi: "आरोग्य, सुरक्षा एवं बाधा निवारण हेतु",
  },
  mahamrityunjaya: {
    en: "For health, protection and removal of obstacles",
    hi: "आरोग्य, सुरक्षा एवं बाधा निवारण हेतु",
  },
  lakshmi: {
    en: "For wealth, prosperity and financial growth",
    hi: "धन, समृद्धि एवं आर्थिक उन्नति हेतु",
  },
  dhan: {
    en: "For wealth, prosperity and financial growth",
    hi: "धन, समृद्धि एवं आर्थिक उन्नति हेतु",
  },
  ganesh: {
    en: "For success in new beginnings",
    hi: "नए कार्यों में विघ्नहरण एवं सफलता हेतु",
  },
  vinayak: {
    en: "For success in new beginnings",
    hi: "नए कार्यों में विघ्नहरण एवं सफलता हेतु",
  },
  satyanarayan: {
    en: "For overall well-being and family harmony",
    hi: "पारिवारिक सुख-शांति एवं मंगल कल्याण हेतु",
  },
  katha: {
    en: "For overall well-being and family harmony",
    hi: "पारिवारिक सुख-शांति एवं मंगल कल्याण हेतु",
  },
  navgrah: {
    en: "For peace from planetary doshas",
    hi: "नवग्रह शांति एवं ग्रह दोष निवारण हेतु",
  },
  shanti: {
    en: "For peace from planetary doshas",
    hi: "नवग्रह शांति एवं ग्रह दोष निवारण हेतु",
  },
};

export function resolvePujaBenefit(puja: Partial<PujaService>, isHi = false): string {
  if (puja.description && puja.description.trim().length > 0) {
    return puja.description;
  }
  const nameLower = (puja.name || "").toLowerCase();
  for (const [key, val] of Object.entries(DEFAULT_PUJA_BENEFITS)) {
    if (nameLower.includes(key)) {
      return isHi ? val.hi : val.en;
    }
  }
  return isHi ? "वैदिक विधि-विधान अनुसार सुख-समृद्धि हेतु" : "For divine blessings and spiritual harmony";
}

export function resolvePujaDuration(puja: Partial<PujaService>): number {
  if (puja.default_duration_minutes && puja.default_duration_minutes > 0) {
    return puja.default_duration_minutes;
  }
  const nameLower = (puja.name || "").toLowerCase();
  if (nameLower.includes("satyanarayan") || nameLower.includes("katha")) return 120;
  if (nameLower.includes("rudra") || nameLower.includes("shiva") || nameLower.includes("navgrah") || nameLower.includes("shanti")) return 90;
  if (nameLower.includes("ganesh") || nameLower.includes("vinayak")) return 45;
  return 60;
}

export function resolvePujaImage(puja: PujaService, customImage?: string): string {
  if (customImage) return customImage;
  const nameLower = (puja.name || "").toLowerCase();
  for (const [key, url] of Object.entries(DEFAULT_PUJA_IMAGES)) {
    if (nameLower.includes(key)) {
      return url;
    }
  }
  return DEFAULT_PUJA_IMAGES.rudra;
}

export function getPujaImageSource(puja: Partial<PujaService>, customImage?: string): any {
  if (customImage && (customImage.startsWith("http") || customImage.startsWith("file:"))) {
    return { uri: customImage };
  }
  const nameLower = (puja.name || "").toLowerCase();
  for (const [key, asset] of Object.entries(LOCAL_PUJA_IMAGES)) {
    if (nameLower.includes(key)) {
      return asset;
    }
  }
  return { uri: resolvePujaImage(puja as PujaService, customImage) };
}

export const PujaCard: React.FC<PujaCardProps> = ({
  puja,
  onPress,
  onBookPress,
  imageUrl,
  testID,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const { language } = useLanguage();
  const isHi = language === "hi";

  const imageSource = getPujaImageSource(puja, imageUrl);
  const duration = resolvePujaDuration(puja);
  const benefitText = resolvePujaBenefit(puja, isHi);

  const handlePress = () => {
    if (onPress) {
      onPress();
    } else if (onBookPress) {
      onBookPress();
    }
  };

  return (
    <TouchableOpacity
      onPress={handlePress}
      activeOpacity={0.85}
      style={styles.card}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`View ${puja.name}`}
    >
      {/* 1. Left: Puja Thumbnail Image */}
      <View style={styles.thumbnailContainer}>
        {!imgFailed ? (
          <Image
            source={imageSource}
            style={styles.thumbnailImage}
            resizeMode="cover"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <View style={styles.thumbnailFallback}>
            <Ionicons name="flame-outline" size={26} color="#C85A17" />
          </View>
        )}
      </View>

      {/* 2. Middle: Content Column */}
      <View style={styles.contentColumn}>
        <Text style={styles.title} numberOfLines={1}>
          {puja.name}
        </Text>

        <Text style={styles.benefitText} numberOfLines={1} ellipsizeMode="tail">
          {benefitText}
        </Text>

        <View style={styles.durationPill}>
          <Ionicons name="time-outline" size={13} color="#9A5928" style={styles.durationIcon} />
          <Text style={styles.durationText}>
            {duration} {isHi ? "मिनट" : "mins"}
          </Text>
        </View>
      </View>

      {/* 3. Right: Circular Chevron */}
      <View style={styles.chevronCircle}>
        <Ionicons name="chevron-forward" size={15} color="#1E1B18" />
      </View>
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#F0EAE1",
    padding: 10,
    marginBottom: 10,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  thumbnailContainer: {
    width: 94,
    height: 74,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: "#FAF5EF",
  },
  thumbnailImage: {
    width: "100%",
    height: "100%",
  },
  thumbnailFallback: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FAF5EF",
  },
  contentColumn: {
    flex: 1,
    marginLeft: 12,
    justifyContent: "center",
  },
  title: {
    fontSize: 16,
    fontWeight: "700",
    color: "#1E1B18",
    lineHeight: 20,
  },
  benefitText: {
    fontSize: 12.5,
    color: "#7A7067",
    marginTop: 3,
    lineHeight: 16,
  },
  durationPill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFF3E7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    alignSelf: "flex-start",
    marginTop: 6,
  },
  durationIcon: {
    marginRight: 4,
  },
  durationText: {
    fontSize: 11.5,
    fontWeight: "600",
    color: "#5C3A1E",
  },
  chevronCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#EFE8DE",
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 8,
  },
});
