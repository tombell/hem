import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [...(cloudflare.ignorePatterns ?? [])],
  rules: {
    // Payload parsing, log events, JSON response bodies, and test helpers
    // handle objects whose values are unknown until they are checked.
    "quality/no-unsafe-dictionary-type": "off",
    // There is no React here; Effect's `HttpRouter.use` trips the hooks rule.
    "react-hooks/rules-of-hooks": "off",
  },
  overrides: [
    {
      // The server logger and scripts write to the terminal.
      files: ["scripts/**", "src/server/http/logger.ts"],
      rules: { "no-console": "off" },
    },
  ],
});
