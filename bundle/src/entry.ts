import { PluginStateStore } from "./core/pluginstate";
import { loadRemotePlugins } from "./core/remotes";
import { createSettingsController, installSettings, THEME_KEY } from "./core/settings";
import { DiscordThemeApplier } from "./core/themeapply";
import { builtinThemes } from "./core/themes-data";
import { init } from "./init";
import { createLogger } from "./lib/logger";
import { ModuleRegistry } from "./lib/modules";
import { getPatchStats, PatchSet } from "./lib/patcher";
import { resolveStorage } from "./lib/storage";
import { VERSION } from "./lib/version";
import { installBridge, type MetroBridge } from "./metro/bridge";
import { preinit } from "./preinit";
import { installTrackNeutralizer } from "./preinit/notrack";
import { Recovery } from "./preinit/recovery";
import { makePluginContextFactory, start } from "./start";

interface LoaderInfo {
  discordVersion?: string;
}

const logger = createLogger("entry");

const registry = new ModuleRegistry();

let bridge: MetroBridge | null = null;
try {
  bridge = installBridge(registry);
} catch {
  bridge = null;
}

function loaderInfo(): LoaderInfo {
  const g = globalThis as unknown as { nyosu?: LoaderInfo };
  return g.nyosu ?? {};
}

async function boot(): Promise<void> {
  const storage = await resolveStorage(registry);
  const recovery = new Recovery(storage);
  try {
    const pre = preinit(recovery);
    if (!recovery.persistent) {
      logger.warn("storage is not persistent: crash-loop protection only lasts within this session");
    }
    if (recovery.safeMode) pre.patches.revertAll();
    else installTrackNeutralizer(registry, pre.patches);

    const applier = new DiscordThemeApplier(registry);
    const ready = init(registry, (theme) => applier.apply(theme));
    for (const theme of builtinThemes) ready.themes.add(theme);

    const pluginState = new PluginStateStore(storage);
    if (!recovery.safeMode) {
      try {
        const savedTheme = storage.get(THEME_KEY);
        if (savedTheme) ready.themes.apply(savedTheme);
      } catch {
      }
    }

    const discordVersion = loaderInfo().discordVersion ?? null;
    const contextFactory = makePluginContextFactory(storage, registry);
    const result = await start(ready, {
      storage,
      discordVersion,
      safeMode: recovery.safeMode,
      isEnabled: (id) => pluginState.isEnabled(id, true)
    });
    const failed = [...result.failed];
    for (const id of result.started) pluginState.clearStartFailures(id);
    const systemicFailure = result.failed.length > 0 && result.started.length === 0;
    for (const id of result.failed) {
      const count = pluginState.recordStartFailure(id);
      if (count >= 3) {
        pluginState.setEnabled(id, false);
        pluginState.clearStartFailures(id);
        logger.warn(`plugin disabled after repeated failures: ${id}`);
      }
    }

    try {
      bridge?.harvest();
    } catch {
    }

    const controller = createSettingsController({
      plugins: ready.plugins,
      themes: ready.themes,
      pluginState,
      storage,
      contextFactory,
      safeMode: recovery.safeMode,
      version: VERSION
    });
    void installSettings(registry, new PatchSet(), controller).catch(() => false);

    const g = globalThis as unknown as { nyosu: Record<string, unknown> };
    g.nyosu = {
      ...(g.nyosu ?? {}),
      version: VERSION,
      controller,
      safeMode: recovery.safeMode,
      started: result.started,
      failed,
      registrySize: () => registry.size
    };

    if (!recovery.safeMode) {
      const remote = await loadRemotePlugins({
        plugins: ready.plugins,
        discordVersion
      });
      const failedSet = new Set(failed);
      for (const manifest of remote.registered) {
        if (!pluginState.isEnabled(manifest.id, true)) continue;
        const failedDep = Object.keys(manifest.dependencies ?? {}).find((depId) =>
          failedSet.has(depId)
        );
        if (failedDep) {
          failed.push(manifest.id);
          failedSet.add(manifest.id);
          pluginState.setEnabled(manifest.id, false);
          logger.warn(`remote plugin skipped due to failed dependency ${failedDep}: ${manifest.id}`);
          continue;
        }
        try {
          const ok = await ready.plugins.startOne(manifest.id, contextFactory);
          if (ok) result.started.push(manifest.id);
        } catch (cause) {
          failed.push(manifest.id);
          failedSet.add(manifest.id);
          pluginState.setEnabled(manifest.id, false);
          logger.error(`remote plugin failed to start, disabled: ${manifest.id}`, cause);
        }
      }
    }

    if (systemicFailure) recovery.recordFailure();
    else recovery.recordSuccess();

    const patchStats = getPatchStats();
    logger.info(
      `patches: applied=${patchStats.applied} writeFailures=${patchStats.writeFailures} guardedCalls=${patchStats.guardedCalls}`
    );
    logger.info(`started: ${result.started.length > 0 ? result.started.join(", ") : "none"}`);
  } catch (cause) {
    recovery.recordFailure();
    logger.error("boot failed, leaving host untouched", cause);
  }
}

void boot().catch(() => {});
