/**
 * Persisted receipt detail + recovery surface.
 *
 * - Read-only: confirmed receipts are immutable server-side and there are no
 *   edit affordances here.
 * - ready/failed: reopen the existing review flow through the `receiptId`
 *   query contract; history/detail never duplicate review mutations.
 * - processing: bounded status polling with honest pause + manual recovery.
 * - uploading: explained as an incomplete upload rather than an empty receipt.
 * - Delete: version-aware; warns that confirmed receipts also remove pantry
 *   items. Conflicts reconcile before offering another attempt.
 * - Image: original receipt when the backend exposes a presigned URL.
 */

import { useCallback } from "react";
import { router, useLocalSearchParams } from "expo-router";
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { AppText } from "../../components/AppText";
import {
  ActionButton,
  InlineNotice,
  LoadingState,
  ReceiptStatusBadge,
  ScreenHeader,
  receiptStyles as s,
} from "../../components/receipts/ReceiptsUI";
import { colors } from "../../constants/app-theme";
import { useReceiptDetail } from "../../hooks/useReceiptDetail";
import { ItemChip } from "../../components/review/ItemChip";
import { confirmAction } from "../../lib/confirm-action";
import { receiptItemChip } from "../../lib/receipt-workflow";
import {
  formatDateOnly,
  formatMoneyTotal,
  formatQuantityDisplay,
} from "../../lib/api/pantry";
import {
  canDeleteReceipt,
  isReadOnlyReceipt,
  isReviewableStatus,
  parseReceiptIdParam,
  receiptDeleteWarning,
  receiptStatusMeta,
  reviewReceiptHref,
} from "../../lib/api/receipt-history";

function backToReceipts() {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/receipts");
  }
}

export default function ReceiptDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const receiptId = parseReceiptIdParam(params.id);
  const detail = useReceiptDetail({
    receiptId: receiptId ?? "",
    enabled: receiptId !== null,
  });

  const onDelete = useCallback(() => {
    const resource = detail.resource;
    if (!resource) return;

    confirmAction({
      title: "Delete receipt?",
      message: receiptDeleteWarning(resource.status),
      confirmLabel: "Delete",
      onConfirm: () => {
        void detail.remove().then((deleted) => {
          if (deleted) backToReceipts();
        });
      },
    });
  }, [detail]);

  const resource = detail.resource;
  const meta = resource ? receiptStatusMeta(resource.status) : null;
  const total =
    resource && resource.draft.total.trim()
      ? formatMoneyTotal(resource.draft.total)
      : "Total unavailable";

  return (
    <SafeAreaView style={s.safeArea} edges={["top", "left", "right"]}>
      <ScreenHeader title="Receipt details" onBack={backToReceipts} />

      {!receiptId ? (
        <View style={s.content}>
          <View style={s.emptyCard} testID="receipt-invalid">
            <AppText style={s.emptyTitle}>Receipt unavailable</AppText>
            <AppText style={s.emptyText}>
              This link is missing a receipt id. Open your history to pick a
              receipt.
            </AppText>
            <ActionButton
              variant="secondary"
              label="Back to receipts"
              onPress={backToReceipts}
            />
          </View>
        </View>
      ) : detail.loading ? (
        <LoadingState label="Opening receipt…" />
      ) : detail.error || !resource ? (
        <View style={s.content}>
          <View style={s.emptyCard} testID="receipt-error">
            <AppText style={s.emptyTitle}>
              {detail.notFound ? "Receipt not available" : "Couldn’t open receipt"}
            </AppText>
            <AppText style={s.emptyText}>
              {detail.error ??
                "This receipt could not be loaded. Try again in a moment."}
            </AppText>
            {!detail.notFound ? (
              <ActionButton
                label="Try again"
                onPress={detail.retry}
                testID="receipt-retry"
              />
            ) : null}
            <ActionButton
              variant="secondary"
              label="Back to receipts"
              onPress={() => router.replace("/receipts")}
            />
          </View>
        </View>
      ) : (
        <ScrollView
          style={s.screen}
          contentContainerStyle={[s.content, local.scroll]}
          refreshControl={
            <RefreshControl
              refreshing={detail.refreshing}
              onRefresh={detail.refresh}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
          showsVerticalScrollIndicator={false}
          testID="receipt-detail"
        >
          <View style={s.card}>
            <View style={s.rowTop}>
              <AppText style={s.storeName} numberOfLines={2}>
                {resource.draft.store.trim() || "Receipt"}
              </AppText>
              <AppText style={s.total}>{total}</AppText>
            </View>
            <AppText style={s.meta}>
              {resource.draft.date
                ? formatDateOnly(resource.draft.date)
                : "Date unavailable"}{" "}
              · {resource.draft.items.length}{" "}
              {resource.draft.items.length === 1 ? "item" : "items"}
            </AppText>
            <ReceiptStatusBadge status={resource.status} />
            {meta ? <AppText style={[s.meta, local.detailText]}>{meta.detail}</AppText> : null}

            {resource.status === "processing" ? (
              <View style={local.monitorRow}>
                {detail.monitoring ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : null}
                <AppText style={local.monitorText}>
                  {detail.monitoring
                    ? "Checking whether processing finished…"
                    : "Status checks are paused."}
                </AppText>
                {!detail.monitoring ? (
                  <Pressable
                    onPress={detail.checkStatus}
                    accessibilityRole="button"
                    accessibilityLabel="Check receipt status"
                    hitSlop={8}
                  >
                    <AppText style={s.noticeButtonText}>Check status</AppText>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>

          {detail.notice ? (
            <InlineNotice
              kind="info"
              message={detail.notice}
              actionLabel="Dismiss"
              onAction={detail.clearNotice}
              testID="receipt-notice"
            />
          ) : null}

          {detail.monitorNotice ? (
            <InlineNotice
              kind="info"
              message={detail.monitorNotice}
              actionLabel="Check status"
              onAction={detail.checkStatus}
              testID="receipt-monitor-notice"
            />
          ) : null}

          <View style={local.actions}>
            {isReviewableStatus(resource.status) ? (
              <ActionButton
                label={
                  resource.status === "failed"
                    ? "Reopen review"
                    : "Review receipt"
                }
                onPress={() => router.push(reviewReceiptHref(resource.id))}
                testID="receipt-review"
              />
            ) : null}
            {resource.status === "processing" ? (
              <ActionButton
                variant="secondary"
                label="Open in review"
                onPress={() => router.push(reviewReceiptHref(resource.id))}
                testID="receipt-review-processing"
              />
            ) : null}
            {resource.status === "uploading" ? (
              <ActionButton
                variant="secondary"
                label="Scan a new receipt"
                onPress={() => router.push("/scan")}
                testID="receipt-scan-again"
              />
            ) : null}
            {isReadOnlyReceipt(resource.status) ? (
              <AppText style={local.readOnlyNote}>
                Read-only · confirmed receipts can’t be edited. Edit your pantry
                to change these items.
              </AppText>
            ) : null}
          </View>

          <AppText style={s.sectionTitle}>Original receipt</AppText>
          <View style={s.card}>
            {detail.imageLoading ? (
              <View style={s.imagePlaceholder}>
                <ActivityIndicator size="small" color={colors.primary} />
                <AppText style={s.imagePlaceholderText}>Preparing image…</AppText>
              </View>
            ) : detail.image ? (
              <Image
                source={{ uri: detail.image.url }}
                style={s.image}
                resizeMode="contain"
                accessibilityLabel="Original receipt image"
                testID="receipt-image"
              />
            ) : (
              <View style={s.imagePlaceholder}>
                <AppText style={s.imagePlaceholderText}>
                  {detail.imageError ??
                    "No original image is stored for this receipt."}
                </AppText>
                {detail.imageRetryable ? (
                  <ActionButton
                    variant="secondary"
                    label="Retry image"
                    onPress={detail.refreshImage}
                  />
                ) : null}
              </View>
            )}
          </View>

          <AppText style={s.sectionTitle}>Line items</AppText>
          <View style={s.card}>
            {resource.draft.items.length === 0 ? (
              <AppText style={s.emptyText}>
                No line items were captured for this receipt.
              </AppText>
            ) : (
              resource.draft.items.map((item) => (
                <View key={item.id} style={s.itemRow}>
                  <View style={s.itemText}>
                    <AppText style={s.itemName} numberOfLines={2}>
                      {item.name.trim() || "Unnamed item"}
                    </AppText>
                    <ItemChip
                      chip={receiptItemChip(item, resource.status === "confirmed")}
                    />
                  </View>
                  <AppText style={s.itemQuantity}>
                    ×{formatQuantityDisplay(item.quantity) || "1"}
                  </AppText>
                  <AppText style={s.itemTotal}>
                    {item.lineTotal.trim()
                      ? formatMoneyTotal(item.lineTotal)
                      : "—"}
                  </AppText>
                </View>
              ))
            )}
            <View style={s.totalRow}>
              <AppText style={s.totalLabel}>Receipt total</AppText>
              <AppText style={s.totalValue}>{total}</AppText>
            </View>
          </View>

          {resource.warnings.length > 0 ? (
            <>
              <AppText style={s.sectionTitle}>Review notes</AppText>
              <View style={s.card}>
                {resource.warnings.map((warning, index) => (
                  <View key={`${index}-${warning}`} style={s.warningRow}>
                    <AppText style={s.warningBullet}>•</AppText>
                    <AppText style={s.warningText}>{warning}</AppText>
                  </View>
                ))}
              </View>
            </>
          ) : null}

          <View style={local.deleteSection}>
            {detail.deleteError ? (
              <InlineNotice
                message={detail.deleteError}
                actionLabel="Dismiss"
                onAction={detail.clearDeleteError}
                testID="receipt-delete-error"
              />
            ) : null}
            {canDeleteReceipt(resource.status) ? (
              <>
                <ActionButton
                  variant="danger"
                  label="Delete receipt"
                  loading={detail.deleting}
                  onPress={onDelete}
                  testID="receipt-delete"
                />
                {resource.status === "confirmed" ? (
                  <AppText style={local.deleteHint}>
                    Deleting this confirmed receipt also removes its items from
                    your pantry.
                  </AppText>
                ) : null}
              </>
            ) : null}
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const local = StyleSheet.create({
  scroll: {
    paddingTop: 4,
    gap: 0,
  },
  detailText: {
    marginTop: 10,
  },
  monitorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
  },
  monitorText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    color: colors.muted,
  },
  actions: {
    marginTop: 14,
    gap: 10,
  },
  readOnlyNote: {
    fontSize: 11,
    lineHeight: 16,
    color: colors.muted,
    textAlign: "center",
    paddingHorizontal: 6,
  },
  deleteSection: {
    marginTop: 26,
    gap: 8,
  },
  deleteHint: {
    fontSize: 11,
    lineHeight: 16,
    color: colors.muted,
    textAlign: "center",
    paddingHorizontal: 6,
  },
});
