const { mkdir, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const RESOURCE = "beehealthy_e2e_network";

module.exports = function withE2ELoopback(config) {
  config = withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.$["android:networkSecurityConfig"] = `@xml/${RESOURCE}`;
    return mod;
  });

  return withDangerousMod(config, [
    "android",
    async (mod) => {
      const directory = join(mod.modRequest.platformProjectRoot, "app/src/main/res/xml");
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, `${RESOURCE}.xml`), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">127.0.0.1</domain>
  </domain-config>
</network-security-config>
`);
      return mod;
    },
  ]);
};
