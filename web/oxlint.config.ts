import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [...(cloudflare.ignorePatterns ?? []), "tools/oxlint/**"],
  // Vendored from dmmulroy/anti-slop; Cloudflare's config covers its generic
  // rules, so only the Effect plugin is used. See tools/oxlint/anti-slop-effect.
  jsPlugins: [
    {
      name: "anti-slop-effect",
      specifier: "./tools/oxlint/anti-slop-effect/index.ts",
    },
  ],
  rules: {
    "anti-slop-effect/no-manual-effect-error-tag": "error",
    "anti-slop-effect/no-manual-tag-comparison": "error",
    "anti-slop-effect/no-manual-tagged-construction": "error",
    "anti-slop-effect/no-service-constructor-imports": "error",
    "anti-slop-effect/prefer-effect-match": "error",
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
