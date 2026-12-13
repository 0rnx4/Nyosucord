import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bundleDir = fileURLToPath(new URL("..", import.meta.url));
const candidates = {
  linux: "node_modules/hermes-compiler/hermesc/linux64-bin/hermesc",
  darwin: "node_modules/hermes-compiler/hermesc/osx-bin/hermesc",
  win32: "node_modules/hermes-compiler/hermesc/win64-bin/hermesc.exe"
};
const relative = candidates[process.platform];
if (!relative) {
  console.log(`SKIP hermes check: unsupported platform ${process.platform}`);
  process.exit(0);
}
const hermesc = join(bundleDir, relative);
if (!existsSync(hermesc)) {
  console.error(`FAIL hermes check: compiler not found at ${relative} (run install first)`);
  process.exit(1);
}
const outDir = mkdtempSync(join(tmpdir(), "nyosucord-hermes-"));
try {
  const result = spawnSync(
    hermesc,
    ["-emit-binary", "-out", join(outDir, "nyosucord.hbc"), join(bundleDir, "dist/nyosucord.js")],
    { encoding: "utf8" }
  );
  if (result.status !== 0) {
    console.error("FAIL hermes check: dist/nyosucord.js does not compile to Hermes bytecode");
    if (result.stdout) console.error(result.stdout);
    if (result.stderr) console.error(result.stderr);
    process.exit(1);
  }
  console.log("PASS hermes check: dist compiles to Hermes bytecode");
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
