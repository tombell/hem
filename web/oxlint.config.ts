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
  },
  overrides: [
    {
      // The server and its scripts log to the terminal.
      files: ["scripts/**", "src/server/server.ts"],
      rules: { "no-console": "off" },
    },
  ],
});
