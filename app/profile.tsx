import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";

import { AppText } from "../components/AppText";
import { useAuth } from "../context/AuthContext";
import { useAppData } from "../context/AppDataContext";
import {
  ApiError,
  getCurrentUser,
  resetUserProfile,
  updateUserProfile,
  updateUserSubscription,
  type CurrentUser,
  type UserProfile,
  type UserSubscription,
} from "../lib/api/pantry";
import { confirmAction } from "../lib/confirm-action";
import { colors, fonts, radii } from "../constants/app-theme";

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export default function ProfileScreen() {
  const { userId, invalidateFor } = useAppData();
  const { signOut } = useAuth();
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [timezone, setTimezone] = useState("");
  const [dietary, setDietary] = useState("");
  const [excluded, setExcluded] = useState("");
  const [subscription, setSubscription] = useState<UserSubscription | null>(null);
  const [subscriptionSaving, setSubscriptionSaving] = useState(false);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);

  const applyProfile = (profile: UserProfile) => {
    setTimezone(profile.timezone);
    setDietary(profile.dietaryPreferences.join(", "));
    setExcluded(profile.excludedIngredients.join(", "));
  };

  useEffect(() => {
    if (userId === null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUser(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    getCurrentUser(controller.signal)
      .then((current) => {
        if (controller.signal.aborted) return;
        setUser(current);
        applyProfile(current.profile);
        setSubscription(current.subscription);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setError(err instanceof ApiError ? err.message : "Couldn't load your profile. Try again.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [userId, reloadKey]);

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    const controller = new AbortController();
    try {
      const updated = await updateUserProfile(
        {
          timezone: timezone.trim() || "UTC",
          dietaryPreferences: splitList(dietary),
          excludedIngredients: splitList(excluded),
        },
        controller.signal,
      );
      applyProfile(updated);
      setSaved(true);
      invalidateFor("profile-mutation");
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setSaveError(
        err instanceof ApiError ? err.message : "Couldn't save your profile. Try again.",
      );
    } finally {
      setSaving(false);
    }
  };

  const resetPreferences = () => {
    confirmAction({
      title: "Reset preferences?",
      message: "This clears your timezone, dietary preferences, and excluded ingredients back to defaults. Your name and email stay the same.",
      confirmLabel: "Reset",
      onConfirm: () => {
        setSaving(true);
        setSaveError(null);
        setSaved(false);
        const controller = new AbortController();
        resetUserProfile(controller.signal)
          .then(() => getCurrentUser(controller.signal))
          .then((current) => {
            if (controller.signal.aborted) return;
            setUser(current);
            applyProfile(current.profile);
            setSubscription(current.subscription);
            invalidateFor("profile-mutation");
          })
          .catch((err: unknown) => {
            if (controller.signal.aborted) return;
            if (err instanceof Error && err.name === "AbortError") return;
            setSaveError(
              err instanceof ApiError ? err.message : "Couldn't reset preferences. Try again.",
            );
          })
          .finally(() => {
            if (!controller.signal.aborted) setSaving(false);
          });
      },
    });
  };

  const toggleSubscription = async (active: boolean) => {
    setSubscriptionSaving(true);
    setSubscriptionError(null);
    const controller = new AbortController();
    try {
      const updated = await updateUserSubscription(active, controller.signal);
      setSubscription(updated);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setSubscriptionError(
        err instanceof ApiError ? err.message : "Couldn't update your plan. Try again.",
      );
    } finally {
      setSubscriptionSaving(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      const result = await signOut();
      if (result.error) {
        Alert.alert("Sign-out issue", result.error);
      }
    } catch (err) {
      Alert.alert(
        "Sign-out issue",
        err instanceof Error ? err.message : "Couldn't sign out. Try again.",
      );
    } finally {
      setSigningOut(false);
    }
  };

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)");
    }
  };

  const initial = user?.name.trim().slice(0, 1).toUpperCase() || "?";

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "left", "right"]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          testID="profile-screen"
        >
          <View style={styles.topRow}>
            <Pressable
              onPress={handleBack}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Go back"
            >
              <AppText style={styles.backLink}>‹ Back</AppText>
            </Pressable>
            <View style={styles.brandRow}>
              <View style={styles.brandMark}>
                <AppText style={styles.brandIcon}>♧</AppText>
              </View>
              <AppText style={styles.brandName}>sprout</AppText>
            </View>
          </View>

          <AppText style={styles.heading} accessibilityRole="header">
            Profile
          </AppText>
          <AppText style={styles.subtitle}>Your details and food preferences.</AppText>

          {loading ? (
            <View style={styles.stateCard}>
              <ActivityIndicator testID="profile-loading" color={colors.primary} />
              <AppText style={styles.stateText}>Loading your profile…</AppText>
            </View>
          ) : error ? (
            <View style={[styles.stateCard, styles.errorCard]}>
              <View style={styles.stateMark}>
                <AppText style={styles.stateMarkText}>!</AppText>
              </View>
              <AppText style={styles.stateTitle}>Something went wrong</AppText>
              <AppText style={styles.stateError} role="alert">
                {error}
              </AppText>
              <Pressable
                style={({ pressed }) => [
                  styles.button,
                  styles.primaryButton,
                  pressed && styles.pressed,
                ]}
                onPress={() => setReloadKey((current) => current + 1)}
                accessibilityRole="button"
                accessibilityLabel="Retry loading profile"
              >
                <AppText style={styles.buttonText}>Try again</AppText>
              </Pressable>
            </View>
          ) : user ? (
            <>
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <AppText style={styles.cardTitle}>Account</AppText>
                  <View style={styles.lockBadge}>
                    <AppText style={styles.lockBadgeText}>Read only</AppText>
                  </View>
                </View>

                <View style={styles.identityRow}>
                  <View style={styles.avatar}>
                    <AppText style={styles.avatarText}>{initial}</AppText>
                  </View>
                  <View style={styles.identityText}>
                    <AppText style={styles.label}>Name</AppText>
                    <AppText style={styles.name} testID="profile-name">
                      {user.name}
                    </AppText>
                    <AppText style={[styles.label, styles.emailLabel]}>Email</AppText>
                    <AppText style={styles.email} testID="profile-email">
                      {user.email}
                    </AppText>
                  </View>
                </View>

                <Pressable
                  style={({ pressed }) => [
                    styles.button,
                    styles.resetButton,
                    signingOut && styles.disabled,
                    pressed && !signingOut && styles.pressed,
                  ]}
                  disabled={signingOut}
                  onPress={() => void handleSignOut()}
                  accessibilityRole="button"
                  accessibilityLabel="Sign out"
                  accessibilityState={{
                    disabled: signingOut,
                    busy: signingOut,
                  }}
                >
                  <AppText style={styles.resetButtonText}>
                    {signingOut ? "Signing out…" : "Sign out"}
                  </AppText>
                </Pressable>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <AppText style={styles.cardTitle}>Plan</AppText>
                  <View style={[styles.lockBadge, subscription?.active && styles.paidBadge]}>
                    <AppText
                      style={[styles.lockBadgeText, subscription?.active && styles.paidBadgeText]}
                      testID="profile-plan"
                    >
                      {subscription?.active ? "Paid" : "Free"}
                    </AppText>
                  </View>
                </View>
                <AppText style={styles.planDetail}>
                  {subscription?.active ? "Your paid plan is active." : "You are on the free plan."}
                </AppText>
                <View style={styles.planRow}>
                  <View style={styles.planCopy}>
                    <AppText style={styles.planLabel}>Active subscription</AppText>
                    <AppText style={styles.planHint}>
                      Development switch. Turning this on does not charge you.
                    </AppText>
                  </View>
                  <Switch
                    value={subscription?.active ?? false}
                    onValueChange={(value) => {
                      void toggleSubscription(value);
                    }}
                    disabled={subscriptionSaving || loading}
                    trackColor={{ false: colors.track, true: colors.primary }}
                    thumbColor={subscription?.active ? colors.muted : colors.surface}
                    ios_backgroundColor={colors.track}
                    accessibilityLabel="Active paid plan"
                    testID="profile-subscription"
                    {...(Platform.OS === "web"
                      ? ({
                          activeThumbColor: "#FFFFFF",
                        } as any)
                      : {})}
                  />
                </View>
                {subscriptionSaving ? (
                  <AppText style={styles.planHint}>Updating plan…</AppText>
                ) : null}
                {subscriptionError ? (
                  <View style={styles.saveErrorBanner}>
                    <AppText style={styles.saveErrorText} role="alert">
                      {subscriptionError}
                    </AppText>
                  </View>
                ) : null}
              </View>

              <View style={styles.card}>
                <AppText style={styles.cardTitle}>Preferences</AppText>

                <View style={styles.field}>
                  <AppText style={styles.label}>Timezone</AppText>
                  <TextInput
                    style={styles.input}
                    value={timezone}
                    onChangeText={setTimezone}
                    placeholder="America/New_York"
                    placeholderTextColor={colors.muted}
                    selectionColor={colors.primary}
                    editable={!saving}
                    accessibilityLabel="Timezone"
                    testID="profile-timezone"
                  />
                </View>

                <View style={styles.field}>
                  <AppText style={styles.label}>Dietary preferences (comma-separated)</AppText>
                  <TextInput
                    style={styles.input}
                    value={dietary}
                    onChangeText={setDietary}
                    placeholder="vegetarian, gluten-free"
                    placeholderTextColor={colors.muted}
                    selectionColor={colors.primary}
                    editable={!saving}
                    accessibilityLabel="Dietary preferences, comma-separated"
                    testID="profile-dietary"
                  />
                </View>

                <View style={styles.field}>
                  <AppText style={styles.label}>Excluded ingredients (comma-separated)</AppText>
                  <TextInput
                    style={styles.input}
                    value={excluded}
                    onChangeText={setExcluded}
                    placeholder="peanuts, shellfish"
                    placeholderTextColor={colors.muted}
                    selectionColor={colors.primary}
                    editable={!saving}
                    accessibilityLabel="Excluded ingredients, comma-separated"
                    testID="profile-excluded"
                  />
                </View>

                <View style={styles.fixedNote}>
                  <AppText style={styles.fixed}>
                    Currency USD · Language English (US) — these stay fixed.
                  </AppText>
                </View>

                {saveError ? (
                  <View style={styles.saveErrorBanner}>
                    <AppText style={styles.saveErrorText} role="alert">
                      {saveError}
                    </AppText>
                  </View>
                ) : null}

                {saved ? (
                  <View style={styles.savedBanner}>
                    <AppText style={styles.savedCheck}>✓</AppText>
                    <AppText style={styles.saved} testID="profile-saved">
                      Profile saved.
                    </AppText>
                  </View>
                ) : null}

                <Pressable
                  style={({ pressed }) => [
                    styles.button,
                    styles.primaryButton,
                    saving && styles.disabled,
                    pressed && !saving && styles.pressed,
                  ]}
                  disabled={saving}
                  onPress={() => void save()}
                  accessibilityRole="button"
                  accessibilityLabel="Save profile"
                >
                  {saving ? (
                    <View style={styles.savingRow}>
                      <ActivityIndicator size="small" color={colors.surface} />
                      <AppText style={styles.buttonText}>Saving…</AppText>
                    </View>
                  ) : (
                    <AppText style={styles.buttonText}>Save</AppText>
                  )}
                </Pressable>

                <Pressable
                  style={({ pressed }) => [
                    styles.button,
                    styles.resetButton,
                    saving && styles.disabled,
                    pressed && !saving && styles.pressed,
                  ]}
                  disabled={saving}
                  onPress={resetPreferences}
                  accessibilityRole="button"
                  accessibilityLabel="Reset preferences to defaults"
                >
                  <AppText style={styles.resetButtonText}>Reset preferences</AppText>
                </Pressable>
              </View>
            </>
          ) : (
            <View style={styles.stateCard}>
              <View style={styles.stateMark}>
                <AppText style={styles.stateMarkText}>♧</AppText>
              </View>
              <AppText style={styles.stateTitle}>Not signed in</AppText>
              <AppText style={styles.stateText}>Sign in to view your profile.</AppText>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  flex: {
    flex: 1,
  },
  container: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 40,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 24,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  brandMark: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.paleGreen,
  },
  brandIcon: {
    fontSize: 19,
    lineHeight: 23,
    color: colors.primary,
  },
  brandName: {
    fontSize: 16,
    color: colors.primary,
    letterSpacing: -0.2,
  },
  backLink: {
    fontSize: 14,
    fontWeight: "600",
    color: colors.primary,
  },
  heading: {
    fontSize: 32,
    lineHeight: 38,
    fontWeight: "700",
    letterSpacing: -0.7,
    color: colors.text,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 14,
    lineHeight: 21,
    color: colors.muted,
  },
  card: {
    marginTop: 16,
    padding: 20,
    gap: 14,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: -0.2,
    color: colors.text,
  },
  lockBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    backgroundColor: colors.paleGreen,
  },
  lockBadgeText: {
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.3,
    textTransform: "uppercase",
    color: colors.primary,
  },
  paidBadge: {
    backgroundColor: colors.primary,
  },
  paidBadgeText: {
    color: colors.surface,
  },
  planDetail: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "600",
    color: colors.text,
  },
  planRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  planCopy: {
    flex: 1,
    gap: 4,
  },
  planLabel: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.text,
  },
  planHint: {
    fontSize: 12,
    lineHeight: 18,
    color: colors.muted,
  },
  identityRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
  },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.paleGreen,
  },
  avatarText: {
    fontSize: 20,
    fontWeight: "700",
    color: colors.primary,
  },
  identityText: {
    flex: 1,
  },
  label: {
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.muted,
  },
  emailLabel: {
    marginTop: 10,
  },
  name: {
    marginTop: 3,
    fontSize: 18,
    lineHeight: 23,
    fontWeight: "600",
    color: colors.text,
  },
  email: {
    marginTop: 3,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  field: {
    gap: 6,
  },
  input: {
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    backgroundColor: colors.background,
    color: colors.text,
    fontSize: 14,
    fontFamily: fonts.sans,
  },
  fixedNote: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: colors.paleGreen,
  },
  fixed: {
    fontSize: 12,
    lineHeight: 18,
    color: colors.primary,
  },
  saveErrorBanner: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: "#F7E8E3",
  },
  saveErrorText: {
    fontSize: 12,
    lineHeight: 18,
    color: "#8C3B2E",
  },
  savedBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 16,
    backgroundColor: colors.paleGreen,
  },
  savedCheck: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.primary,
  },
  saved: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.primary,
  },
  button: {
    minHeight: 50,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.button,
  },
  primaryButton: {
    backgroundColor: colors.primary,
  },
  resetButton: {
    borderWidth: 1,
    borderColor: "#E4C7BE",
    backgroundColor: "transparent",
  },
  resetButtonText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#8C3B2E",
  },
  buttonText: {
    fontSize: 14,
    fontWeight: "600",
    color: colors.surface,
  },
  savingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  pressed: {
    opacity: 0.82,
  },
  disabled: {
    opacity: 0.45,
  },
  stateCard: {
    marginTop: 16,
    alignItems: "center",
    paddingHorizontal: 24,
    paddingVertical: 32,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  errorCard: {
    backgroundColor: "#FBF3F0",
  },
  stateMark: {
    width: 56,
    height: 56,
    marginBottom: 14,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 28,
    backgroundColor: colors.paleGreen,
  },
  stateMarkText: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: "700",
    color: colors.primary,
  },
  stateTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: colors.text,
    textAlign: "center",
  },
  stateText: {
    marginTop: 8,
    fontSize: 13,
    lineHeight: 20,
    color: colors.muted,
    textAlign: "center",
  },
  stateError: {
    marginTop: 8,
    marginBottom: 18,
    fontSize: 13,
    lineHeight: 20,
    color: "#8C3B2E",
    textAlign: "center",
  },
});
