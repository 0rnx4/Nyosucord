import { defineConfig } from "rolldown";
export default defineConfig({
  input: "bisect-src/bv3/entry.ts",
  output: { file: "bisect-src/bv3/dist.js", format: "iife", name: "nyosucord", minify: true, sourcemap: false },
  platform: "browser",
  treeshake: true
});
