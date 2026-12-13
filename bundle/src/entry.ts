import { PluginStateStore } from "./core/pluginstate";
import { loadRemotePlugins } from "./core/remotes";
import { createSettingsController, installSettings, THEME_KEY } from "./core/settings";
import { DiscordThemeApplier } from "./core/themeapply";
import { builtinThemes } from "./core/themes-data";
import { init } from "./init";
import { createLogger } from "./lib/logger";
import { ModuleRegistry } from "./lib/modules";
import { getPatchStats, PatchSet } from "./lib/patcher";
import { resolveStorage, type KeyValueStorage } from "./lib/storage";
import { VERSION } from "./lib/version";
import { installBridge, type MetroBridge } from "./metro/bridge";
import { preinit } from "./preinit";
import { installTrackNeutralizer } from "./preinit/notrack";
import { Recovery } from "./preinit/recovery";
import { makePluginContextFactory, start } from "./start";

interface LoaderInfo {
  discordVersion?: unknown;
  storage?: unknown;
}

const logger = createLogger("entry");

let registry = new ModuleRegistry();
let bridge: MetroBridge | null = null;
try {
  bridge = installBridge(registry);
  // On bundle re-evaluation the bridge (and its registry) is reused.
  registry = bridge.registry;
} catch {
  bridge = null;
}

// Block tracking synchronously, before the async storage resolution during
// which the host could otherwise send science/sentry requests. Safe mode
// reverts this once storage is known.
const bootHolder = globalThis as unknown as { __nyosucordBoot?: Promise<void> };
const pre = bootHolder.__nyosucordBoot ? { patches: new PatchSet() } : preinit();

function loaderInfo(): LoaderInfo {
  try {
    const g = globalThis as unknown as { nyosu?: LoaderInfo };
    return g.nyosu && typeof g.nyosu === "object" ? g.nyosu : {};
  } catch {
    return {};
  }
}

function memoryStorage(): KeyValueStorage {
  const data = new Map<string, string>();
  return {
    persistent: false,
    get: (key) => data.get(key) ?? null,
    set: (key, value) => {
      data.set(key, value);
    },
    remove: (key) => {
      data.delete(key);
    }
  };
}

async function boot(): Promise<void> {
  let storage: KeyValueStorage;
  try {
    storage = await resolveStorage(registry);
  } catch {
    storage = memoryStorage();
  }
  const recovery = new Recovery(storage);
  const settingsPatches = new PatchSet();
  try {
    recovery.beginBoot();
    if (!recovery.persistent) {
      logger.warn("storage is not persistent: crash-loop protection only lasts within this session");
    }
    if (recovery.safeMode) {
      pre.patches.revertAll();
      bridge?.restoreFreeze();
    } else {
      installTrackNeutralizer(registry, pre.patches);
    }

    const applier = new DiscordThemeApplier(registry);
    const ready = init(registry, (theme) => applier.apply(theme));
    for (const theme of builtinThemes) ready.themes.add(theme);

    const pluginState = new PluginStateStore(storage);
    if (!recovery.safeMode) {
      try {
        const savedTheme = storage.get(THEME_KEY);
        if (savedTheme && !ready.themes.apply(savedTheme)) {
          storage.remove(THEME_KEY);
        }
      } catch {
      }
    }

    const rawDiscordVersion = loaderInfo().discordVersion;
    const discordVersion =
      typeof rawDiscordVersion === "string" && rawDiscordVersion.length > 0
        ? rawDiscordVersion
        : null;
    const contextFactory = makePluginContextFactory(storage, registry);
    const result = await start(ready, {
      storage,
      discordVersion,
      safeMode: recovery.safeMode,
      isEnabled: (id) => pluginState.isEnabled(id, true)
    });
    const started = [...result.started];
    const failed = [...result.failed];
    for (const id of started) pluginState.clearStartFailures(id);
    const systemicFailure = failed.length > 0 && started.length === 0;
    if (!systemicFailure) {
      // A systemic failure (empty registry etc.) is not each plugin's
      // fault; counting it would disable every plugin after three boots.
      for (const id of failed) {
        const count = pluginState.recordStartFailure(id);
        if (count >= 3) {
          pluginState.setEnabled(id, false);
          pluginState.clearStartFailures(id);
          logger.warn(`plugin disabled after repeated failures: ${id}`);
        }
      }
    }

    // Modules executed before the bridge was installed can only be
    // recovered if the runtime exposes a module collection, which may
    // appear after boot. Retry a few times, then stop.
    const harvestOnce = (): void => {
      try {
        bridge?.harvest();
      } catch {
      }
    };
    harvestOnce();
    for (const delay of [1000, 3000, 7000, 15000]) {
      try {
        setTimeout(harvestOnce, delay);
      } catch {
      }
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
    void installSettings(registry, settingsPatches, controller).then(
      (installed) => {
        if (!installed) logger.warn("settings page is not available in this session");
      },
      () => logger.warn("settings page is not available in this session")
    );

    const g = globalThis as unknown as { nyosu: Record<string, unknown> };
    const previousNyosu =
      g.nyosu && typeof g.nyosu === "object" ? g.nyosu : {};
    g.nyosu = {
      ...previousNyosu,
      version: VERSION,
      controller,
      safeMode: recovery.safeMode,
      started,
      failed,
      registrySize: () => registry.size
    };

    // Core boot succeeded or failed systemically at this point; record it
    // before the remote phase so a slow/hanging index fetch cannot keep
    // the boot marker pending (or count as a crash).
    if (systemicFailure) recovery.recordFailure();
    else recovery.recordSuccess();

    // Register remote manifests even in safe mode (code is not fetched
    // until start) so the user can see and disable a bad remote plugin.
    const remote = await loadRemotePlugins({
      plugins: ready.plugins,
      discordVersion
    });
    if (!recovery.safeMode) {
      for (const manifest of remote.registered) {
        if (!pluginState.isEnabled(manifest.id, true)) continue;
        const missingDeps = ready.plugins.missingRunningDependencies(manifest.id);
        if (missingDeps.length > 0) {
          failed.push(manifest.id);
          logger.warn(
            `remote plugin skipped, dependency not running (${missingDeps.join(", ")}): ${manifest.id}`
          );
          continue;
        }
        try {
          const ok = await ready.plugins.startOne(manifest.id, contextFactory);
          if (ok && ready.plugins.isRunning(manifest.id)) {
            started.push(manifest.id);
            pluginState.clearStartFailures(manifest.id);
          } else {
            failed.push(manifest.id);
            logger.error(
              `remote plugin failed to start: ${manifest.id}`,
              new Error("not startable")
            );
          }
        } catch (cause) {
          failed.push(manifest.id);
          const count = pluginState.recordStartFailure(manifest.id);
          if (count >= 3) {
            pluginState.setEnabled(manifest.id, false);
            pluginState.clearStartFailures(manifest.id);
            logger.warn(`plugin disabled after repeated failures: ${manifest.id}`);
          }
          logger.error(`remote plugin failed to start: ${manifest.id}`, cause);
        }
      }
    }

    const patchStats = getPatchStats();
    logger.info(
      `patches: applied=${patchStats.applied} writeFailures=${patchStats.writeFailures} guardedCalls=${patchStats.guardedCalls}`
    );
    logger.info(`started: ${started.length > 0 ? started.join(", ") : "none"}`);
  } catch (cause) {
    recovery.recordFailure();
    logger.error("boot failed, leaving host untouched", cause);
    // Surface boot failure instead of hanging silently (Revenge alerts
    // with diagnostics; a silent splash is undebuggable on device).
    try {
      const show = (globalThis as unknown as { alert?: unknown }).alert;
      if (typeof show === "function") {
        (show as (message: string) => void)(
          `Nyosucord failed to start: ${cause instanceof Error ? cause.message : String(cause)}`
        );
      }
    } catch {
    }
  }
}

if (!bootHolder.__nyosucordBoot) {
  bootHolder.__nyosucordBoot = boot().catch(() => {});
}
