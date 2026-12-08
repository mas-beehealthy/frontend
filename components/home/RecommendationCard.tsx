/**
 * Current-recommendation home card. Pure presentational: null-safe, with
 * per-card failure isolation and inline retry. No health, medical, or
 * allergen-safety claims — renders the server copy verbatim.
 */

import { ActivityIndicator, Pressable, View } from "react-native";

import { colors } from "../../constants/app-theme";
import type { CurrentRecommendation } from "../../lib/api/discovery";
import type { HomeCardError } from "../../hooks/useHomeData";
import { AppText } from "../AppText";
import { styles } from "./home.styles";
import { LogoIcon } from "@/components/Logos";

type RecommendationCardProps = {
  recommendation: CurrentRecommendation["recommendation"];
  loading: boolean;
  error: HomeCardError | null;
  onPress?: () => void;
};

export function RecommendationCard({
  recommendation,
  loading,
  error,
  onPress,
}: RecommendationCardProps) {
  const showSwapLink = Boolean(recommendation) && !loading && !error;

  const body = loading ? (
    <View style={styles.loadingRow}>
      <ActivityIndicator size="small" color={colors.primary} />
      <AppText style={styles.loadingText}>Finding a small step for you…</AppText>
    </View>
  ) : error ? (
    <View>
      <AppText style={styles.errorText} role="alert">
        {error.message}
      </AppText>
      <Pressable
        style={({ pressed }) => [
          styles.inlineButton,
          pressed && styles.inlineButtonPressed,
        ]}
        onPress={error.retry}
        accessibilityRole="button"
        accessibilityLabel="Retry loading recommendation"
      >
        <AppText style={styles.inlineButtonText}>Retry</AppText>
      </Pressable>
    </View>
  ) : recommendation ? (
    <>
      <View style={styles.recommendationTop}>
        <LogoIcon size={24} />

        <View style={styles.recommendationCopy}>
          <AppText style={styles.recommendationTitle}>
            {recommendation.title}
          </AppText>

          <AppText style={styles.recommendationDescription}>
            {recommendation.description}
          </AppText>
        </View>
      </View>

      {recommendation.detail ? (
        <>
          <View style={styles.divider} />

          <AppText style={styles.recommendationDetail}>
            {recommendation.detail}
          </AppText>
        </>
      ) : null}

      <AppText style={styles.swapLink}>Explore food swaps →</AppText>
    </>
  ) : (
    <AppText style={styles.recommendationDescription}>
      No recommendation yet. After you save a receipt, swap ideas take a few minutes to appear.
    </AppText>
  );

  return (
    <>
      <AppText style={styles.recommendationHeading}>One small step</AppText>

      {showSwapLink ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Explore food swap suggestions"
          testID="home-recommendation"
          onPress={onPress}
          style={({ pressed }) => [
            styles.recommendationCard,
            pressed && styles.pressedCard,
          ]}
        >
          {body}
        </Pressable>
      ) : (
        <View style={styles.recommendationCard} testID="home-recommendation">
          {body}
        </View>
      )}
    </>
  );
}
