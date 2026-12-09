import type { InitResult } from "../init";
import { createLogger } from "../lib/logger";
import { PatchSet } from "../lib/patcher";
import type { KeyValueStorage } from "../lib/storage";

export interface StartOptions {
  storage: KeyValueStorage;
  discordVersion: string | null;
  safeMode: boolean;
}

export async function start(initResult: InitResult, options: StartOptions): Promise<string[]> {
  const logger = createLogger("start");
  const plan = initResult.plugins.plan(options.discordVersion);
  for (const rejected of plan.rejected) {
    logger.warn(`plugin rejected: ${rejected.id} (${rejected.reason})`);
  }
  if (options.safeMode) {
    logger.warn("safe mode: plugin start skipped");
    return [];
  }
  const started: string[] = [];
  for (const manifest of plan.loaded) {
    try {
      const ok = await initResult.plugins.startOne(manifest.id, (m) => ({
        logger: createLogger(m.id),
        storage: options.storage,
        patches: new PatchSet()
      }));
      if (ok) started.push(manifest.id);
    } catch (cause) {
      logger.error(`plugin failed to start: ${manifest.id}`, cause);
    }
  }
  return started;
}
