#!/usr/bin/env node
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { resolveAdsConfiguration } = require("../apps/mobile/config/ads.cjs");
const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--production")) {
  console.error("Usage: node scripts/ads-preflight.mjs [--production]");
  process.exitCode = 1;
} else {
  try {
    const configuration = resolveAdsConfiguration(process.env, {
      production: args.includes("--production"),
    });
    const packagePath = fileURLToPath(
      new URL("../apps/mobile/package.json", import.meta.url),
    );
    const mobile = JSON.parse(readFileSync(packagePath, "utf8"));
    const lock = JSON.parse(
      readFileSync(
        new URL("../apps/mobile/package-lock.json", import.meta.url),
        "utf8",
      ),
    );
    if (
      mobile.dependencies["react-native-google-mobile-ads"] !== "17.4.0" ||
      lock.packages?.["node_modules/react-native-google-mobile-ads"]
        ?.version !== "17.4.0"
    ) {
      throw new Error(
        "The reviewed ads package and lockfile must pin exactly 17.4.0.",
      );
    }
    if (
      mobile.dependencies.expo !== "~58.0.25" ||
      mobile.dependencies["react-native"] !== "0.88.1"
    ) {
      throw new Error(
        "Expo/RN versions changed; repeat native ads compatibility validation.",
      );
    }
    console.log(
      JSON.stringify(
        {
          status: "configuration-valid",
          mode: configuration.mode,
          production: args.includes("--production"),
          package: "react-native-google-mobile-ads@17.4.0",
          nativeBuildRequired: true,
          approvalStatus:
            configuration.mode === "live"
              ? "operator-attested-not-independently-verified"
              : "not-live",
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "Advertising configuration is invalid.",
    );
    process.exitCode = 1;
  }
}
