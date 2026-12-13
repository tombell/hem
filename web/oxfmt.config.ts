import { defineConfig } from "oxfmt";

export default defineConfig({
  sortImports: true,
  ignorePatterns: ["pnpm-lock.yaml", "tools/oxlint/**"],
});
