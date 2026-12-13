import {
  legacyPluginStoragePrefix,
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

export function scopedStorage(
  storage: KeyValueStorage,
  prefix: string,
  legacyPrefix?: string
): KeyValueStorage {
  const scoped: KeyValueStorage = {
    get: (key) => {
      const value = storage.get(prefix + key);
      if (value !== null) return value;
      // Pre-encoding keys remain readable; writes go to the new namespace.
      return legacyPrefix && legacyPrefix !== prefix
        ? storage.get(legacyPrefix + key)
        : null;
    },
    set: (key, value) => storage.set(prefix + key, value),
    remove: (key) => {
      storage.remove(prefix + key);
      if (legacyPrefix && legacyPrefix !== prefix) storage.remove(legacyPrefix + key);
    }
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
  skipped: string[];
}

export function makePluginContextFactory(
  storage: KeyValueStorage,
  modules: ModuleRegistry
): (manifest: PluginManifest) => PluginContext {
  return (manifest) => ({
    logger: createLogger(manifest.id),
    storage: scopedStorage(
      storage,
      pluginStoragePrefix(manifest.id),
      legacyPluginStoragePrefix(manifest.id)
    ),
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
    return { started: [], failed: [], skipped: plan.loaded.map((m) => m.id) };
  }
  const contextFactory = makePluginContextFactory(options.storage, initResult.modules);
  const started: string[] = [];
  const failed: string[] = [];
  const skipped: string[] = [];
  for (const manifest of plan.loaded) {
    let enabled: boolean;
    try {
      enabled = options.isEnabled(manifest.id);
    } catch {
      enabled = false;
    }
    if (!enabled) {
      skipped.push(manifest.id);
      continue;
    }
    const missingDeps = initResult.plugins.missingRunningDependencies(manifest.id);
    if (missingDeps.length > 0) {
      // A disabled/failed dependency skips the dependent for this boot;
      // it is not a failure of the dependent itself.
      skipped.push(manifest.id);
      logger.warn(
        `plugin skipped, dependency not running (${missingDeps.join(", ")}): ${manifest.id}`
      );
      continue;
    }
    try {
      const ok = await initResult.plugins.startOne(manifest.id, contextFactory);
      if (ok) started.push(manifest.id);
      else {
        failed.push(manifest.id);
        logger.error(`plugin failed to start: ${manifest.id}`, new Error("not startable"));
      }
    } catch (cause) {
      failed.push(manifest.id);
      logger.error(`plugin failed to start: ${manifest.id}`, cause);
    }
  }
  return { started, failed, skipped };
}
