#!/usr/bin/env node
// Evaluate Expo's actual config plugins without generating/building native projects.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { resolveAdsConfiguration } = require("../apps/mobile/config/ads.cjs");
const { inspectNativeAds, inspectCompiledAndroidPermissions } = require("../apps/mobile/config/inspect-ads.cjs");
const mobile = fileURLToPath(new URL("../apps/mobile/", import.meta.url));
try {
  if (process.argv[2] === "--compiled-android-badging") {
    if (process.argv.length !== 4) throw new Error("Provide exactly one aapt2 badging output file.");
    console.log(JSON.stringify(inspectCompiledAndroidPermissions(readFileSync(process.argv[3], "utf8")), null, 2));
    process.exit(0);
  }
  if (process.argv.length !== 2) throw new Error("Unexpected native advertising check arguments.");
  const expected = resolveAdsConfiguration();
  const sdk = require("../apps/mobile/node_modules/react-native-google-mobile-ads/package.json");
  if (sdk.version !== "17.4.0")
    throw new Error("Unexpected installed ads package version.");
  const result = spawnSync(
    process.execPath,
    ["node_modules/expo/bin/cli", "config", "--type", "introspect", "--json"],
    {
      cwd: mobile,
      env: { ...process.env, EXPO_OFFLINE: "1", EXPO_NO_DOTENV: "1" },
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error(
      "Expo native configuration introspection failed; inspect the configuration locally.",
    );
  const config = JSON.parse(result.stdout);
  console.log(
    JSON.stringify(
      inspectNativeAds(config, expected, sdk.sdkVersions),
      null,
      2,
    ),
  );
} catch (error) {
  console.error(
    error instanceof Error
      ? error.message
      : "Native advertising configuration check failed.",
  );
  process.exitCode = 1;
}
