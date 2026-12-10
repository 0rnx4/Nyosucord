import { defineConfig } from "rolldown";
export default defineConfig({
  input: "bisect-src/bv1/entry.ts",
  output: { file: "bisect-src/bv1/dist.js", format: "iife", name: "nyosucord", minify: true, sourcemap: false },
  platform: "browser",
  treeshake: true
});
