import { defineConfig } from "rolldown";

export default defineConfig({
  input: "src/entry.ts",
  output: {
    file: "dist/nyosucord.js",
    format: "iife",
    name: "nyosucord",
    minify: true,
    sourcemap: false
  },
  platform: "browser",
  treeshake: true
});
