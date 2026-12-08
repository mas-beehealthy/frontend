/**
 * Latest-receipt home card. Pure presentational: real data only, null-safe
 * totals, per-card failure isolation with inline retry.
 */

import { ActivityIndicator, Pressable, View } from "react-native";

import { colors } from "../../constants/app-theme";
import type { HomeCardError, LatestReceipt } from "../../hooks/useHomeData";
import { AppText } from "../AppText";
import { styles } from "./home.styles";

type LatestReceiptCardProps = {
  receipt: LatestReceipt | null;
  loading: boolean;
  error: HomeCardError | null;
  isFirstScan: boolean;
  onReceiptPress: (receiptId: string) => void;
  onHistoryPress: () => void;
};

function statusLabel(status: string) {
  if (!status) return "Confirmed";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function LatestReceiptCard({
  receipt,
  loading,
  error,
  isFirstScan,
  onReceiptPress,
  onHistoryPress,
}: LatestReceiptCardProps) {
  return (
    <View style={styles.receiptCard} testID="home-latest-receipt">
      <View
        style={styles.receiptIllustration}
        accessible
        accessibilityLabel="Grocery illustration"
      >
        <AppText style={styles.groceryEmoji}>🥬</AppText>
        <AppText style={styles.groceryEmojiSmall}>🍌</AppText>
      </View>

      <View style={styles.receiptContent}>
        <AppText style={styles.eyebrow}>LATEST GROCERY RUN</AppText>

        {loading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator size="small" color={colors.primary} />
            <AppText style={styles.loadingText}>Checking your receipts…</AppText>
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
              accessibilityLabel="Retry loading latest receipt"
            >
              <AppText style={styles.inlineButtonText}>Retry</AppText>
            </Pressable>
          </View>
        ) : receipt ? (
          <Pressable
            onPress={() => onReceiptPress(receipt.id)}
            accessibilityRole="button"
            accessibilityLabel={`Open latest receipt from ${receipt.store}`}
            accessibilityHint="Opens receipt details"
            testID="home-latest-receipt-link"
            style={({ pressed }) => [
              styles.receiptPressable,
              pressed && styles.pressedOpacity,
            ]}
          >
            <AppText style={styles.storeName}>{receipt.store}</AppText>

            <AppText style={styles.receiptMeta}>
              {receipt.dateLabel ? `${receipt.dateLabel} · ` : ""}
              {receipt.itemCount} {receipt.itemCount === 1 ? "item" : "items"}
              {` · ${receipt.totalText}`}
            </AppText>

            <View style={styles.statusBadge}>
              <AppText style={styles.statusText}>{statusLabel(receipt.status)}</AppText>
            </View>

            <AppText style={styles.receiptDetailsHint}>View details ›</AppText>
          </Pressable>
        ) : (
          <AppText style={styles.receiptMeta}>
            {isFirstScan
              ? "Scan your first receipt to see it here."
              : "No confirmed receipts yet."}
          </AppText>
        )}
      </View>

        <Pressable
          onPress={onHistoryPress}
          accessibilityRole="button"
          accessibilityLabel="View receipt history"
          hitSlop={6}
          testID="home-receipt-history-link"
          style={({ pressed }) => [
            styles.historyLink,
            pressed && styles.pressedOpacity,
          ]}
        >
          <AppText style={styles.historyLinkText}>View receipt history</AppText>
        </Pressable>
    </View>
  );
}
