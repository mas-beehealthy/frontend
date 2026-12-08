const FIXTURE_ORIGIN = "http://127.0.0.1:4173";
const FIXTURE_APP_ID = "com.beehealthy.app.e2e";

// Enable only in local fixture builds; ordinary Expo builds use app.json as-is.
module.exports = ({ config }) => {
  if (process.env.BEEHEALTHY_E2E_NATIVE !== "1") return config;

  if (process.env.EXPO_PUBLIC_API_ORIGIN !== FIXTURE_ORIGIN) {
    throw new Error(`BEEHEALTHY_E2E_NATIVE requires EXPO_PUBLIC_API_ORIGIN=${FIXTURE_ORIGIN}`);
  }

  return {
    ...config,
    name: "BeeHealthy E2E",
    ios: {
      ...config.ios,
      bundleIdentifier: FIXTURE_APP_ID,
      infoPlist: {
        ...config.ios.infoPlist,
        NSAppTransportSecurity: {
          NSExceptionDomains: {
            "127.0.0.1": { NSExceptionAllowsInsecureHTTPLoads: true },
          },
        },
      },
    },
    android: { ...config.android, package: FIXTURE_APP_ID },
    plugins: [...config.plugins, "./plugins/withE2ELoopback.js"],
  };
};
