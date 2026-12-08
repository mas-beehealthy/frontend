import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Image } from "expo-image";

import { AppText } from "@/components/AppText";
import { colors } from "@/constants/app-theme";

const logoImage = require("../assets/images/logos/sprout-icon.svg");

/** `lg` for the auth screens, `sm` for in-app screen headers. */
type LogoSize = "sm" | "lg";

// The seedling fills two thirds of its tile at every size.
const sizes = {
  lg: {
    tile: { width: 36, height: 36, borderRadius: 12 },
    iconSize: 24,
    text: { fontSize: 22 },
  },
  sm: {
    tile: { width: 30, height: 30, borderRadius: 10 },
    iconSize: 20,
    text: { fontSize: 17 },
  },
};

type LogoWithTextProps = {
  size?: LogoSize;
  /** Placement only (margins, alignment); the lockup's own size comes from `size`. */
  style?: StyleProp<ViewStyle>;
};

/** Sprout lockup: seedling on a pale-green tile next to the wordmark. */
export const LogoWithText = ({ size = "lg", style }: LogoWithTextProps) => {
  return (
    <View style={[styles.container, style]}>
      <View style={[styles.imageContainer, sizes[size].tile]}>
        <LogoIcon size={sizes[size].iconSize} />
      </View>
      <AppText style={[styles.text, sizes[size].text]}>sprout</AppText>
    </View>
  );
};

/** Bare seedling (no tile, no wordmark) for badges and decorative marks. */
export const LogoIcon = ({ size }: { size: number }) => {
  return <Image source={logoImage} style={{ width: size, height: size }} alt="" />;
};

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  imageContainer: {
    backgroundColor: colors.paleGreen,
    alignItems: "center",
    justifyContent: "center",
  },
  text: {
    color: colors.primary,
    fontWeight: "600",
  },
});
