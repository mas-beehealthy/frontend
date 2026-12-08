import { StyleSheet, Text } from "react-native";

import { fonts } from "../constants/app-theme";

/**
 * App-wide `<Text>`: same props, but renders in Inter.
 *
 * `fontWeight` picks the real Inter face (400–800) because the faces
 * are registered as one family in `app/_layout.tsx`. A `fontFamily` passed in
 * `style` still wins.
 */
export function AppText({ style, ...props }: React.ComponentProps<typeof Text>) {
  return <Text {...props} style={[styles.text, style]} />;
}

const styles = StyleSheet.create({
  text: {
    fontFamily: fonts.sans,
  },
});
