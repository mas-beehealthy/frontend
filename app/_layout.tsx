import { useEffect } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { SplashScreen, Stack, usePathname, useRouter, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useFonts } from "expo-font";
// Import per face so unused Inter faces are not bundled.
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { Inter_800ExtraBold } from "@expo-google-fonts/inter/800ExtraBold";

import { AuthProvider, useAuth } from "../context/AuthContext";
import { AppDataProvider, useAppData } from "../context/AppDataContext";
import { ReceiptProvider } from "../context/ReceiptContext";
import { colors, fonts } from "../constants/app-theme";
import { getAuthCookie } from "../lib/auth-client";
import { configureTransport } from "../lib/api/client";
import { getPageTitle } from "../lib/web-metadata";

// Wire before rendering consumers: native fetch does not share Better Auth's
// SecureStore cookie jar. Read it afresh for every request (login/refresh/logout).
configureTransport({ cookieProvider: getAuthCookie });

void SplashScreen.preventAutoHideAsync();

/**
 * Root layout: bootstrap auth before exposing protected content.
 *
 * - Fixes the `review-receipt` vs `review_receipt` mismatch: the screen name
 *   must match the file `app/review_receipt.tsx`.
 * - `Stack.Protected` (Router 6) gates authenticated vs public routes.
 * - Redirects preserve only validated internal routes (no open redirects).
 */
function AuthGate({ children }: { children: React.ReactNode }) {
  const { bootstrapped, status } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (!bootstrapped) return;
    void SplashScreen.hideAsync().catch(() => undefined);
    const inAuthGroup = segments[0] === "(auth)";
    if (status === "unauthenticated" && !inAuthGroup) {
      router.replace("/(auth)/sign-in");
    } else if (status === "authenticated" && inAuthGroup) {
      router.replace("/(tabs)");
    }
  }, [bootstrapped, status, segments, router]);

  if (!bootstrapped) {
    return (
      <View style={styles.loading} accessibilityRole="progressbar">
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }
  return <>{children}</>;
}
/**
 * Syncs the auth session's user id into the account-scoped app-data provider
 * (which enables the server queries) and clears account data on
 * logout/account-switch. Must render inside both providers.
 */
function AuthDataBridge({ children }: { children: React.ReactNode }) {
  const { userId, onSessionInvalidated } = useAuth();
  const { setUserId, resetAll } = useAppData();

  useEffect(() => {
    setUserId(userId);
  }, [userId, setUserId]);

  useEffect(() => onSessionInvalidated(resetAll), [onSessionInvalidated, resetAll]);

  return <>{children}</>;
}

function RootNavigator() {
  const { status, bootstrapped } = useAuth();
  const isAuthenticated = bootstrapped && status === "authenticated";

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: {
          backgroundColor: colors.background,
        },
      }}
    >
      <Stack.Protected guard={isAuthenticated}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="review_receipt" />
        <Stack.Screen name="receipts" />
        <Stack.Screen name="profile" />
      </Stack.Protected>
      <Stack.Protected guard={bootstrapped && !isAuthenticated}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
    </Stack>
  );
}

function WebPageTitle() {
  const pathname = usePathname();

  useEffect(() => {
    document.title = getPageTitle(pathname);
  }, [pathname]);

  return null;
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts([
    {
      fontFamily: fonts.sans,
      fontDefinitions: [
        { path: Inter_400Regular, weight: 400 },
        { path: Inter_500Medium, weight: 500 },
        { path: Inter_600SemiBold, weight: 600 },
        { path: Inter_700Bold, weight: 700 },
        { path: Inter_800ExtraBold, weight: 800 },
      ],
    },
  ]);

  // Let AuthGate release the splash after both fonts and auth are ready.
  // Continue with fallback fonts if the load fails.
  if (!fontsLoaded && !fontError) return null;

  return (
    <AuthProvider>
      <AppDataProvider>
        <ReceiptProvider>
          <StatusBar style="dark" />
          {Platform.OS === "web" && <WebPageTitle />}
          <AuthDataBridge>
            <AuthGate>
              <RootNavigator />
            </AuthGate>
          </AuthDataBridge>
        </ReceiptProvider>
      </AppDataProvider>
    </AuthProvider>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.background,
  },
});
