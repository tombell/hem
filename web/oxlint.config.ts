import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  // Regenerate this file with `pnpm api:types` instead of editing it.
  ignorePatterns: [
    ...(cloudflare.ignorePatterns ?? []),
    "**/dist/**",
    "packages/contract/src/api.generated.ts",
  ],
  rules: {
    // Preact uses DOM attribute names such as `class` and `for`.
    "react/no-unknown-property": "off",

    // Payload parsing, log events, JSON response bodies, and test helpers
    // handle objects whose values are unknown until they are checked.
    "quality/no-unsafe-dictionary-type": "off",
  },
  overrides: [
    {
      // The server and its scripts log to the terminal.
      files: ["apps/server/scripts/**", "apps/server/src/server.ts"],
      rules: { "no-console": "off" },
    },
  ],
});
