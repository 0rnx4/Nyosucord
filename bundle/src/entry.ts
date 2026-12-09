import { init } from "./init";
import { createLogger } from "./lib/logger";
import { resolveStorage } from "./lib/storage";
import { preinit } from "./preinit";
import { Recovery } from "./preinit/recovery";
import { start } from "./start";

interface LoaderInfo {
  discordVersion?: string;
  applyTheme?: (theme: unknown) => void;
}

const logger = createLogger("entry");

function loaderInfo(): LoaderInfo {
  const g = globalThis as unknown as { nyosu?: LoaderInfo };
  return g.nyosu ?? {};
}

async function boot(): Promise<void> {
  const storage = resolveStorage();
  const info = loaderInfo();
  const recovery = new Recovery(storage);
  try {
    preinit(recovery);
    const ready = init((theme) => {
      info.applyTheme?.(theme);
    });
    const started = await start(ready, {
      storage,
      discordVersion: info.discordVersion ?? null,
      safeMode: recovery.safeMode
    });
    recovery.recordSuccess();
    logger.info(`started: ${started.length > 0 ? started.join(", ") : "none"}`);
    const g = globalThis as unknown as { nyosu: Record<string, unknown> };
    g.nyosu = { ...(g.nyosu ?? {}), ready, started };
  } catch (cause) {
    recovery.recordFailure();
    logger.error("boot failed, leaving host untouched", cause);
  }
}

void boot();
