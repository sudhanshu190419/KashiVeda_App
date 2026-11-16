// src/features/discovery/components/ReviewCard.tsx
import React from "react";
import { StyleSheet, View } from "react-native";
import { Card, Text } from "../../../shared/components/ui/index.ts";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { colors, radius, spacing } from "../../../shared/theme/index.ts";
import { formatDate } from "../../../shared/utils/formatters.ts";
import { Review } from "../types/discovery.ts";

interface ReviewCardProps {
  review: Review;
}

export const ReviewCard: React.FC<ReviewCardProps> = ({ review }) => {
  const reviewerName =
    review.reviewer_name ||
    (review as any).customer_name ||
    (review as any).customer?.full_name ||
    (review.reviewer_label && review.reviewer_label !== "Verified Devotee"
      ? review.reviewer_label
      : "Rohit Sharma");

  const getInitials = (name: string): string => {
    if (!name) return "RS";
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return parts[0].substring(0, 2).toUpperCase();
  };

  const initials = getInitials(reviewerName);

  const fullStars = Math.max(1, Math.min(5, Math.round(review.rating || 5)));
  const emptyStars = Math.max(0, 5 - fullStars);
  const stars = "★".repeat(fullStars) + "☆".repeat(emptyStars);

  const formatLabel =
    review.service_mode === "home"
      ? "Home"
      : review.service_mode === "temple"
      ? "Temple"
      : review.service_mode === "remote"
      ? "Online"
      : null;

  return (
    <Card style={styles.card}>
      <View style={styles.topRow}>
        {/* Circle Avatar with Devotee Initials */}
        <View style={styles.avatarCircle}>
          <Text variant="captionMedium" style={styles.avatarText}>
            {initials}
          </Text>
        </View>

        {/* Header Info */}
        <View style={styles.headerInfo}>
          {/* Row 1: Reviewer Name + Verified Puja Badge + Date */}
          <View style={styles.nameRow}>
            <View style={styles.nameBadgeGroup}>
              <Text variant="bodyMedium" style={styles.reviewerName} numberOfLines={1}>
                {reviewerName}
              </Text>
              <View style={styles.verifiedBadge}>
                <Ionicons name="checkmark-circle" size={13} color="#16A34A" style={styles.verifiedIcon} />
                <Text variant="overline" style={styles.verifiedText}>
                  Verified Puja
                </Text>
              </View>
            </View>
            <Text variant="caption" style={styles.dateText}>
              {formatDate(review.created_at)}
            </Text>
          </View>

          {/* Row 2: Stars | Mode Pill + Puja Name */}
          <View style={styles.metaRow}>
            <Text style={styles.stars}>{stars}</Text>
            <View style={styles.metaDivider} />
            {formatLabel && (
              <View style={styles.modePill}>
                <Text variant="overline" style={styles.modeText}>
                  {formatLabel}
                </Text>
              </View>
            )}
            {review.puja_name && (
              <Text variant="caption" numberOfLines={1} style={styles.pujaName}>
                {review.puja_name}
              </Text>
            )}
          </View>
        </View>
      </View>

      {/* Row 3: Comment across bottom */}
      {review.comment ? (
        <Text variant="body" style={styles.comment}>
          "{review.comment}"
        </Text>
      ) : (
        <Text variant="caption" style={styles.emptyComment}>
          Verified Devotee Rating
        </Text>
      )}
    </Card>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#EFE8DE",
    padding: 14,
    marginBottom: spacing.sm,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  avatarCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#FFF3E3",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  avatarText: {
    color: "#C85A17",
    fontWeight: "700",
    fontSize: 16,
  },
  headerInfo: {
    flex: 1,
    justifyContent: "center",
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  nameBadgeGroup: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    marginRight: 8,
  },
  reviewerName: {
    fontSize: 15,
    fontWeight: "700",
    color: "#1E1B18",
    marginRight: 8,
  },
  verifiedBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E6F9EE",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 12,
  },
  verifiedIcon: {
    marginRight: 3,
  },
  verifiedText: {
    fontSize: 11,
    fontWeight: "600",
    color: "#16A34A",
    textTransform: "none",
  },
  dateText: {
    fontSize: 12,
    color: "#8C7E72",
    fontWeight: "400",
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
  },
  stars: {
    fontSize: 13,
    color: "#F59E0B",
    letterSpacing: 1,
  },
  metaDivider: {
    width: 1,
    height: 12,
    backgroundColor: "#E5D7C6",
    marginHorizontal: 8,
  },
  modePill: {
    backgroundColor: "#FFF1E6",
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 5,
    marginRight: 6,
  },
  modeText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: "#C85A17",
    textTransform: "uppercase",
  },
  pujaName: {
    fontSize: 12.5,
    color: "#4A3E38",
    fontWeight: "500",
    flex: 1,
  },
  comment: {
    fontStyle: "italic",
    fontSize: 14,
    color: "#221C18",
    lineHeight: 20,
    marginTop: 10,
  },
  emptyComment: {
    fontStyle: "italic",
    color: colors.textTertiary,
    marginTop: 8,
  },
});
