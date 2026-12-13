import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const bundleDir = fileURLToPath(new URL("..", import.meta.url));
const stages = ["bv1", "bv2", "bv3"];

for (const stage of stages) {
  const tsc = spawnSync(
    process.execPath,
    [
      join(bundleDir, "node_modules/typescript/bin/tsc"),
      join(bundleDir, `bisect-src/${stage}/entry.ts`),
      "--noEmit",
      "--strict",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--target",
      "es2022",
      "--module",
      "esnext",
      "--moduleResolution",
      "bundler",
      "--lib",
      "es2022,dom",
      "--skipLibCheck"
    ],
    { encoding: "utf8", cwd: bundleDir }
  );
  if (tsc.status !== 0) {
    console.error(`FAIL bisect ${stage}: typecheck`);
    console.error(tsc.stdout);
    console.error(tsc.stderr);
    process.exit(1);
  }

  const build = spawnSync(
    join(bundleDir, "node_modules/.bin/rolldown"),
    ["-c", `rolldown.${stage}.config.mjs`],
    { encoding: "utf8", cwd: bundleDir }
  );
  if (build.status !== 0) {
    console.error(`FAIL bisect ${stage}: build`);
    console.error(build.stdout);
    console.error(build.stderr);
    process.exit(1);
  }

  const code = readFileSync(join(bundleDir, `bisect-src/${stage}/dist.js`), "utf8");
  const sandbox = { console, setTimeout, clearTimeout, Promise, Date, Math, JSON };
  sandbox.globalThis = sandbox;
  try {
    vm.runInNewContext(code, sandbox, { timeout: 5000 });
  } catch (cause) {
    console.error(`FAIL bisect ${stage}: eval threw`, cause);
    process.exit(1);
  }
  console.log(`PASS bisect ${stage}: typecheck, build, eval`);
}

// Host timers scheduled by the evaluated bundles would otherwise keep
// this process alive long after the checks are done.
process.exit(0);
