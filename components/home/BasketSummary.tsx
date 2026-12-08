/**
 * Basket-summary home card. Honest semantics: counts reflect currently
 * available pantry rows only — never confirmed spending.
 */

import { ActivityIndicator, Pressable, View } from "react-native";
import { Link } from "expo-router";

import { colors } from "../../constants/app-theme";
import type { HomeCardError } from "../../hooks/useHomeData";
import type { BasketSummary as BasketSummaryData } from "../../lib/api/pantry";
import { AppText } from "../AppText";
import { styles } from "./home.styles";

type BasketSummaryProps = {
  basket: BasketSummaryData | null;
  loading: boolean;
  error: HomeCardError | null;
};

/** Keep the card short; the pantry screen shows the full breakdown. */
const MAX_VISIBLE_CATEGORIES = 5;

export function BasketSummary({ basket, loading, error }: BasketSummaryProps) {
  const categories =
    basket?.categories.slice(0, MAX_VISIBLE_CATEGORIES) ?? [];
  const maxCount = Math.max(
    1,
    ...categories.map((category) => category.count),
  );
  const receiptCount = basket?.receiptCount ?? 0;
  const itemCount = basket?.itemCount ?? 0;

  const pantryLink = (
    <Link href="/pantry" asChild>
      <Pressable
        style={({ pressed }) => [
          styles.pantryLinkButton,
          pressed && styles.pantryLinkButtonPressed,
        ]}
        accessibilityRole="button"
        accessibilityLabel="Open pantry"
      >
        <AppText style={styles.pantryLinkButtonText}>Open pantry →</AppText>
      </Pressable>
    </Link>
  );

  return (
    <>
      <View style={styles.sectionHeader}>
        <AppText style={styles.sectionTitle}>What’s in your pantry</AppText>

        <AppText style={styles.sectionMeta}>
          {receiptCount > 0
            ? `Last ${receiptCount} ${receiptCount === 1 ? "receipt" : "receipts"}`
            : "Available now"}
        </AppText>
      </View>

      <View style={styles.basketCard} testID="home-basket-summary">
        {loading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color={colors.primary} />
            <AppText style={styles.loadingText}>Loading your pantry…</AppText>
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
              accessibilityLabel="Retry loading basket summary"
            >
              <AppText style={styles.inlineButtonText}>Retry</AppText>
            </Pressable>
          </View>
        ) : categories.length === 0 ? (
          <>
            <AppText style={styles.basketFootnote}>
              Your pantry is empty for now. Scan a receipt and the food you keep
              shows up here.
            </AppText>
          </>
        ) : (
          <>
            {categories.map((category) => (
              <View key={category.id} style={styles.categoryRow}>
                <AppText style={styles.categoryLabel}>{category.label}</AppText>

                <View
                  style={styles.progressTrack}
                  accessible
                  accessibilityLabel={`${category.label}: ${category.count} available items`}
                >
                  <View
                    style={[
                      styles.progressFill,
                      { width: `${(category.count / maxCount) * 100}%` },
                    ]}
                  />
                </View>

                <AppText style={styles.categoryCount}>{category.count}</AppText>
              </View>
            ))}

            <AppText style={styles.basketFootnote}>
              {itemCount} {itemCount === 1 ? "item" : "items"} available ·
              grouped by food type
            </AppText>
          </>
        )}
        {pantryLink}
      </View>
    </>
  );
}
