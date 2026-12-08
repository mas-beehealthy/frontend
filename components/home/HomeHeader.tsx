import { Pressable, View } from "react-native";
import { router } from "expo-router";

import { AppText } from "../AppText";
import { styles } from "./home.styles";
import { LogoWithText } from "@/components/Logos";

export function HomeHeader() {
  const dateLabel = new Date()
    .toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
    })
    .toUpperCase();

  return (
    <>
      <View style={styles.topRow}>
        <LogoWithText size="sm" />

        <View style={styles.headerActions}>
          <AppText style={styles.date}>{dateLabel}</AppText>

          {/* Keep account preferences reachable from the dashboard. */}
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Profile, account preferences"
            hitSlop={12}
            onPress={() => router.push("/profile")}
            style={({ pressed }) => [styles.profileLink, pressed && styles.profileLinkPressed]}
            testID="home-profile-link"
          >
            <AppText style={styles.profileLinkText}>Profile</AppText>
          </Pressable>
        </View>
      </View>

      <AppText style={styles.heading}>A fresh perspective.</AppText>

      <AppText style={styles.subtitle}>Little grocery choices. A healthier routine.</AppText>
    </>
  );
}
