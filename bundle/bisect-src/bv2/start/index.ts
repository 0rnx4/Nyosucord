import {
  pluginStoragePrefix,
  readPluginSetting,
  writePluginSetting
} from "../core/pluginstate";
import type { InitResult } from "../init";
import { API_VERSION, type PluginContext, type PluginManifest } from "../init/plugins";
import { createLogger } from "../lib/logger";
import type { ModuleRegistry } from "../lib/modules";
import { PatchSet } from "../lib/patcher";
import type { KeyValueStorage } from "../lib/storage";

export function scopedStorage(storage: KeyValueStorage, prefix: string): KeyValueStorage {
  const scoped: KeyValueStorage = {
    get: (key) => storage.get(prefix + key),
    set: (key, value) => storage.set(prefix + key, value),
    remove: (key) => storage.remove(prefix + key)
  };
  if (storage.persistent !== undefined) scoped.persistent = storage.persistent;
  return scoped;
}

export interface StartOptions {
  storage: KeyValueStorage;
  discordVersion: string | null;
  safeMode: boolean;
  isEnabled: (id: string) => boolean;
}

export interface StartResult {
  started: string[];
  failed: string[];
}

export function makePluginContextFactory(
  storage: KeyValueStorage,
  modules: ModuleRegistry
): (manifest: PluginManifest) => PluginContext {
  return (manifest) => ({
    logger: createLogger(manifest.id),
    storage: scopedStorage(storage, pluginStoragePrefix(manifest.id)),
    patches: new PatchSet(),
    modules,
    api: API_VERSION,
    settings: {
      get: (key) => readPluginSetting(storage, manifest, key),
      set: (key, value) => {
        writePluginSetting(storage, manifest, key, value);
      }
    }
  });
}

export async function start(initResult: InitResult, options: StartOptions): Promise<StartResult> {
  const logger = createLogger("start");
  const plan = initResult.plugins.plan(options.discordVersion);
  for (const rejected of plan.rejected) {
    logger.warn(`plugin rejected: ${rejected.id} (${rejected.reason})`);
  }
  if (options.safeMode) {
    logger.warn("safe mode: plugin start skipped");
    return { started: [], failed: [] };
  }
  const contextFactory = makePluginContextFactory(options.storage, initResult.modules);
  const started: string[] = [];
  const failed: string[] = [];
  for (const manifest of plan.loaded) {
    if (!options.isEnabled(manifest.id)) continue;
    try {
      const ok = await initResult.plugins.startOne(manifest.id, contextFactory);
      if (ok) started.push(manifest.id);
    } catch (cause) {
      failed.push(manifest.id);
      logger.error(`plugin failed to start: ${manifest.id}`, cause);
    }
  }
  return { started, failed };
}
