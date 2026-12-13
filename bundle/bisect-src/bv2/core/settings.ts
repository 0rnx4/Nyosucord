import type {
  PluginContext,
  PluginManifest,
  PluginRegistry,
  PluginSettingOption,
  PluginSettingType,
  PluginSettingValue
} from "../init/plugins";
import type { ThemeManager } from "../init/themes";
import { createLogger } from "../lib/logger";
import { isUsableModule, type ModuleRegistry } from "../lib/modules";
import type { PatchSet } from "../lib/patcher";
import type { KeyValueStorage } from "../lib/storage";
import {
  readPluginSetting,
  writePluginSetting,
  type PluginStateStore
} from "./pluginstate";

const logger = createLogger("settings");

const PAGE_KEY = "NYOSUCORD_CUSTOM_PAGE";
const ROW_KEY = "NYOSUCORD_MAIN";
const SECTION_LABEL = "Nyosucord";
export const THEME_KEY = "nyosu.theme.active";

export interface PluginToggle {
  id: string;
  name: string;
  enabled: boolean;
}

export interface ThemeChoice {
  id: string;
  name: string;
}

export interface PluginSettingEntry {
  key: string;
  type: PluginSettingType;
  label: string;
  description: string | undefined;
  value: PluginSettingValue | undefined;
  options: PluginSettingOption[] | undefined;
}

export interface SettingsController {
  version: string;
  safeMode: boolean;
  listPlugins(): PluginToggle[];
  setPluginEnabled(id: string, enabled: boolean): void;
  listPluginSettings(id: string): PluginSettingEntry[];
  setPluginSetting(id: string, key: string, value: PluginSettingValue): void;
  listThemes(): ThemeChoice[];
  activeThemeId(): string | null;
  setTheme(id: string | null): void;
  subscribe(listener: () => void): () => void;
}

export interface SettingsControllerDeps {
  plugins: PluginRegistry;
  themes: ThemeManager;
  pluginState: PluginStateStore;
  storage: KeyValueStorage;
  contextFactory: (manifest: PluginManifest) => PluginContext;
  safeMode: boolean;
  version: string;
}

export function createSettingsController(deps: SettingsControllerDeps): SettingsController {
  const listeners = new Set<() => void>();
  const generations = new Map<string, number>();
  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
      }
    }
  };

  const startWithDependencies = async (id: string): Promise<void> => {
    for (const depId of deps.plugins.dependencyOrder(id)) {
      if (!deps.pluginState.isEnabled(depId, true)) {
        throw new Error(`dependency is disabled: ${depId}`);
      }
      const ok = await deps.plugins.startOne(depId, deps.contextFactory);
      if (!ok || !deps.plugins.isRunning(depId)) {
        throw new Error(`dependency failed to start: ${depId}`);
      }
    }
    const ok = await deps.plugins.startOne(id, deps.contextFactory);
    if (!ok || !deps.plugins.isRunning(id)) throw new Error(`plugin failed to start: ${id}`);
  };

  return {
    version: deps.version,
    safeMode: deps.safeMode,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    listPlugins() {
      return deps.plugins.list().map((manifest) => ({
        id: manifest.id,
        name: typeof manifest.name === "string" && manifest.name ? manifest.name : manifest.id,
        enabled: deps.pluginState.isEnabled(manifest.id, true)
      }));
    },
    setPluginEnabled(id, enabled) {
      if (!deps.plugins.has(id)) return;
      const generation = (generations.get(id) ?? 0) + 1;
      generations.set(id, generation);
      deps.pluginState.setEnabled(id, enabled);
      notify();
      if (deps.safeMode) return;
      const isCurrent = (): boolean => generations.get(id) === generation;
      if (enabled) {
        void startWithDependencies(id)
          .then(() => {
            if (!isCurrent()) return;
            if (!deps.plugins.isRunning(id)) deps.pluginState.setEnabled(id, false);
            notify();
          })
          .catch((cause: unknown) => {
            if (!isCurrent()) return;
            deps.pluginState.setEnabled(id, false);
            logger.warn(`plugin start failed: ${id}`);
            void cause;
            notify();
          });
      } else {
        void deps.plugins
          .stopOne(id)
          .catch(() => {})
          .then(() => {
            if (isCurrent()) notify();
          });
      }
    },
    listPluginSettings(id) {
      const manifest = deps.plugins.get(id);
      if (!manifest || !Array.isArray(manifest.settings)) return [];
      return manifest.settings
        .filter(
          (declaration) =>
            !!declaration && typeof declaration === "object" && typeof declaration.key === "string"
        )
        .map((declaration) => ({
          key: declaration.key,
          type: declaration.type,
          label: declaration.label,
          description: declaration.description,
          value: readPluginSetting(deps.storage, manifest, declaration.key),
          options: declaration.options
            ? declaration.options.map((option) => ({ ...option }))
            : undefined
        }));
    },
    setPluginSetting(id, key, value) {
      const manifest = deps.plugins.get(id);
      if (!manifest) return;
      if (writePluginSetting(deps.storage, manifest, key, value)) notify();
    },
    listThemes() {
      return deps.themes.list().map((theme) => ({ id: theme.id, name: theme.name }));
    },
    activeThemeId() {
      return deps.themes.active?.id ?? null;
    },
    setTheme(id) {
      const previousId = deps.themes.active?.id ?? null;
      try {
        if (id === null) {
          deps.storage.remove(THEME_KEY);
          if (!deps.themes.clear()) {
            if (previousId) deps.storage.set(THEME_KEY, previousId);
            return;
          }
        } else {
          if (!deps.themes.list().some((theme) => theme.id === id)) return;
          deps.storage.set(THEME_KEY, id);
          if (!deps.themes.apply(id)) {
            if (previousId) deps.storage.set(THEME_KEY, previousId);
            else deps.storage.remove(THEME_KEY);
            return;
          }
        }
        notify();
      } catch {
        // Storage failed before the theme changed: state stays consistent.
      }
    }
  };
}

interface ReactLike {
  createElement: (
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ) => unknown;
  Component: unknown;
  useState: <T>(initial: T) => [T, (next: T | ((prev: T) => T)) => void];
  useEffect?: (effect: () => void | (() => void), deps?: unknown[]) => void;
}

interface BoundaryBase {
  props: { children?: unknown };
  state: { errored: boolean };
  setState: (partial: { errored: boolean }) => void;
}

interface RnComponents {
  View: unknown;
  Text: unknown;
  Switch: unknown;
  ScrollView: unknown;
  TouchableOpacity: unknown;
}

function createErrorBoundary(React: ReactLike, rn: RnComponents): unknown {
  const Base = React.Component as new (props: { children?: unknown }) => BoundaryBase;
  const e = React.createElement.bind(React);
  class Boundary extends Base {
    static getDerivedStateFromError(): { errored: boolean } {
      return { errored: true };
    }

    constructor(props: { children?: unknown }) {
      super(props);
      this.state = { errored: false };
    }

    componentDidCatch(error: unknown): void {
      logger.warn("settings page render failed");
      void error;
    }

    render(): unknown {
      if (this.state && this.state.errored) {
        return e(
          rn.View,
          { style: styles["root"] },
          e(rn.Text, { style: styles["warn"] }, "設定画面の表示に失敗しました。"),
          e(
            rn.TouchableOpacity,
            {
              style: styles["row"],
              onPress: () => this.setState({ errored: false })
            },
            e(rn.Text, { style: styles["label"] }, "再試行")
          )
        );
      }
      return this.props ? this.props.children ?? null : null;
    }
  }
  return Boundary;
}

const styles: Record<string, Record<string, unknown>> = {
  root: { padding: 16 },
  title: { fontSize: 24, fontWeight: "bold", marginBottom: 4 },
  sub: { fontSize: 13, opacity: 0.7 },
  warn: { fontSize: 13, marginTop: 8 },
  section: { fontSize: 16, fontWeight: "bold", marginTop: 24, marginBottom: 8 },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 10
  },
  label: { fontSize: 15 },
  input: { fontSize: 15, paddingVertical: 8 }
};

const INSTALL_ATTEMPTS = 60;
const INSTALL_WAIT_MS = 5000;

export async function installSettings(
  registry: ModuleRegistry,
  patches: PatchSet,
  controller: SettingsController
): Promise<boolean> {
  for (let attempt = 0; attempt < INSTALL_ATTEMPTS; attempt++) {
    const installed = await tryInstallSettings(registry, patches, controller).catch(
      () => false
    );
    if (installed) return true;
    if (attempt + 1 >= INSTALL_ATTEMPTS) break;
    // Wake on the next module registration instead of giving up after a
    // fixed timeout; late-loading host modules still get a settings page.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        unsubscribe();
        resolve();
      }, INSTALL_WAIT_MS);
      const unsubscribe = registry.onAdd(() => {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      });
    });
  }
  logger.warn("settings page could not be installed");
  return false;
}

async function tryInstallSettings(
  registry: ModuleRegistry,
  patches: PatchSet,
  controller: SettingsController
): Promise<boolean> {
  const reactMod = await registry
    .wait(
      (m) =>
        typeof m["createElement"] === "function" &&
        typeof m["Component"] === "function" &&
        typeof m["useState"] === "function",
      INSTALL_WAIT_MS
    )
    .catch(() => null);
  if (!reactMod) return false;
  const React = reactMod as unknown as ReactLike;

  const rnMod = await registry
    .wait(
      (m) =>
        isUsableModule(m["View"]) &&
        isUsableModule(m["Text"]) &&
        isUsableModule(m["Switch"]) &&
        isUsableModule(m["ScrollView"]),
      INSTALL_WAIT_MS
    )
    .catch(() => null);
  if (!rnMod) return false;
  const rn: RnComponents = {
    View: rnMod["View"],
    Text: rnMod["Text"],
    Switch: rnMod["Switch"],
    ScrollView: rnMod["ScrollView"],
    TouchableOpacity: isUsableModule(rnMod["TouchableOpacity"])
      ? rnMod["TouchableOpacity"]
      : rnMod["View"]
  };
  let textInputCache: unknown = isUsableModule(rnMod["TextInput"]) ? rnMod["TextInput"] : null;
  const getTextInput = (): unknown => {
    if (textInputCache) return textInputCache;
    const found = registry.find((m) => isUsableModule(m["TextInput"]));
    if (found) textInputCache = found["TextInput"];
    return textInputCache;
  };

  const constantsMod = await registry
    .wait((m) => isUsableModule(m["SETTING_RENDERER_CONFIG"]), INSTALL_WAIT_MS)
    .catch(() => null);
  if (!constantsMod) return false;

  const createListMod = await registry
    .wait((m) => typeof m["createList"] === "function", INSTALL_WAIT_MS)
    .catch(() => null);
  if (!createListMod) return false;

  // Captured once: calling useRoute only when a module appears later
  // would change hook order between renders.
  const navHookMod = registry.find(
    (m) => typeof m["useNavigation"] === "function" && typeof m["useRoute"] === "function"
  );

  const e = React.createElement.bind(React);
  const Boundary = createErrorBoundary(React, rn);

  const SettingTextInput = (props: {
    setting: PluginSettingEntry;
    onCommit: (value: PluginSettingValue) => void;
  }): unknown => {
    const TextInput = getTextInput();
    const saved = props.setting.value === undefined ? "" : String(props.setting.value);
    const [text, setText] = React.useState(saved);
    const [editing, setEditing] = React.useState(false);
    if (typeof React.useEffect === "function") {
      React.useEffect(() => {
        if (!editing) setText(saved);
      }, [saved, editing]);
    }
    if (!TextInput) return null;
    const commit = (raw: string): void => {
      setEditing(false);
      if (props.setting.type === "number") {
        const trimmed = raw.trim();
        const parsed = Number(trimmed);
        if (trimmed.length > 0 && Number.isFinite(parsed)) {
          props.onCommit(parsed);
          setText(String(parsed));
          return;
        }
        setText(saved);
        return;
      }
      props.onCommit(raw);
    };
    return e(TextInput, {
      value: text,
      style: styles["input"],
      keyboardType: props.setting.type === "number" ? "numeric" : "default",
      onFocus: () => setEditing(true),
      onChangeText: (next: string) => setText(next),
      onEndEditing: (event: { nativeEvent?: { text?: string } }) => {
        commit(typeof event?.nativeEvent?.text === "string" ? event.nativeEvent.text : text);
      },
      onSubmitEditing: (event: { nativeEvent?: { text?: string } }) => {
        commit(typeof event?.nativeEvent?.text === "string" ? event.nativeEvent.text : text);
      }
    });
  };

  const SettingsPage = (): unknown => {
    const [, setTick] = React.useState(0);
    const refresh = (): void => setTick((tick: number) => tick + 1);
    if (typeof React.useEffect === "function") {
      React.useEffect(() => controller.subscribe(refresh), []);
    }
    const children: unknown[] = [];
    children.push(e(rn.Text, { key: "title", style: styles["title"] }, "Nyosucord"));
    children.push(
      e(rn.Text, { key: "ver", style: styles["sub"] }, `バージョン ${controller.version}`)
    );
    if (controller.safeMode) {
      children.push(
        e(
          rn.Text,
          { key: "safe", style: styles["warn"] },
          "安全モードで動作中です。追加機能は止まっています。"
        )
      );
    }
    children.push(e(rn.Text, { key: "ph", style: styles["section"] }, "追加機能"));
    const plugins = controller.listPlugins();
    if (plugins.length === 0) {
      children.push(
        e(rn.Text, { key: "pnone", style: styles["sub"] }, "追加機能はまだありません")
      );
    }
    for (const plugin of plugins) {
      children.push(
        e(
          rn.View,
          { key: `p-${plugin.id}`, style: styles["row"] },
          e(rn.Text, { style: styles["label"] }, plugin.name),
          e(rn.Switch, {
            value: plugin.enabled,
            onValueChange: (value: boolean) => {
              controller.setPluginEnabled(plugin.id, value);
              refresh();
            }
          })
        )
      );
      for (const setting of controller.listPluginSettings(plugin.id)) {
        const baseKey = `s-${plugin.id}-${setting.key}`;
        if (setting.description) {
          children.push(
            e(rn.Text, { key: `${baseKey}-desc`, style: styles["sub"] }, setting.description)
          );
        }
        if (setting.type === "boolean") {
          children.push(
            e(
              rn.View,
              { key: baseKey, style: styles["row"] },
              e(rn.Text, { style: styles["label"] }, setting.label),
              e(rn.Switch, {
                value: setting.value === true,
                onValueChange: (value: boolean) => {
                  controller.setPluginSetting(plugin.id, setting.key, value);
                  refresh();
                }
              })
            )
          );
        } else if (setting.type === "select") {
          children.push(
            e(rn.Text, { key: `${baseKey}-label`, style: styles["label"] }, setting.label)
          );
          for (const option of setting.options ?? []) {
            children.push(
              e(
                rn.TouchableOpacity,
                {
                  key: `${baseKey}-${option.value}`,
                  style: styles["row"],
                  onPress: () => {
                    controller.setPluginSetting(plugin.id, setting.key, option.value);
                    refresh();
                  }
                },
                e(rn.Text, { style: styles["label"] }, option.label),
                e(
                  rn.Text,
                  { style: styles["sub"] },
                  setting.value === option.value ? "使用中" : ""
                )
              )
            );
          }
        } else if (getTextInput()) {
          children.push(
            e(rn.Text, { key: `${baseKey}-label`, style: styles["label"] }, setting.label)
          );
          children.push(
            e(SettingTextInput, {
              key: baseKey,
              setting,
              onCommit: (value: PluginSettingValue) => {
                controller.setPluginSetting(plugin.id, setting.key, value);
                refresh();
              }
            })
          );
        } else {
          children.push(
            e(
              rn.View,
              { key: baseKey, style: styles["row"] },
              e(rn.Text, { style: styles["label"] }, setting.label),
              e(
                rn.Text,
                { style: styles["sub"] },
                setting.value === undefined ? "" : String(setting.value)
              )
            )
          );
        }
      }
    }
    children.push(e(rn.Text, { key: "th", style: styles["section"] }, "テーマ"));
    const activeId = controller.activeThemeId();
    const themeRow = (id: string | null, name: string): unknown =>
      e(
        rn.TouchableOpacity,
        {
          key: `t-${id ?? "none"}`,
          style: styles["row"],
          onPress: () => {
            controller.setTheme(id);
            refresh();
          }
        },
        e(rn.Text, { style: styles["label"] }, name),
        e(rn.Text, { style: styles["sub"] }, activeId === id ? "使用中" : "")
      );
    children.push(themeRow(null, "テーマなし"));
    for (const theme of controller.listThemes()) {
      children.push(themeRow(theme.id, theme.name));
    }
    return e(rn.ScrollView, null, e(rn.View, { style: styles["root"] }, ...children));
  };

  const PageRenderer = (): unknown => {
    let params: Record<string, unknown> | undefined;
    if (navHookMod) {
      try {
        const useRoute = navHookMod["useRoute"] as () =>
          | { params?: Record<string, unknown> }
          | undefined;
        params = useRoute()?.params;
      } catch {
      }
    }
    const render = params?.["render"];
    if (typeof render === "function") {
      try {
        return (render as () => unknown)();
      } catch {
        return null;
      }
    }
    return e(SettingsPage, null);
  };

  const PageComponent = (): unknown => e(Boundary, null, e(PageRenderer, null));

  const rowConfig: Record<string, unknown> = {
    type: "pressable",
    useTitle: () => SECTION_LABEL,
    title: () => SECTION_LABEL,
    useTrailing: () => `v${controller.version}`,
    withArrow: true,
    onPress: () => {
      try {
        const navRefMod = registry.find(
          (m) => typeof m["getRootNavigationRef"] === "function"
        );
        if (!navRefMod) return;
        const getRef = navRefMod["getRootNavigationRef"] as () =>
          | { navigate?: (route: string, params: Record<string, unknown>) => void }
          | undefined;
        const ref = getRef();
        ref?.navigate?.(PAGE_KEY, {
          title: SECTION_LABEL,
          render: () => e(SettingsPage, null)
        });
      } catch {
      }
    }
  };

  const pageConfig: Record<string, unknown> = {
    type: "route",
    useTitle: () => SECTION_LABEL,
    title: () => SECTION_LABEL,
    screen: {
      route: PAGE_KEY,
      getComponent: () => PageComponent
    }
  };

  const holder = constantsMod as Record<string, unknown>;
  const original = holder["SETTING_RENDERER_CONFIG"];
  if (!isUsableModule(original)) return false;
  let current: Record<string, unknown> = original;
  let merged: Record<string, unknown> | null = null;
  let mergedFrom: Record<string, unknown> | null = null;
  let injected = false;
  const buildMerged = (): Record<string, unknown> => {
    if (merged && mergedFrom === current) {
      // Detect in-place host updates to the same config object.
      let stale = false;
      for (const key of Object.keys(current)) {
        if (key === PAGE_KEY || key === ROW_KEY) continue;
        if (merged[key] !== current[key]) {
          stale = true;
          break;
        }
      }
      if (!stale) {
        for (const key of Object.keys(merged)) {
          if (key === PAGE_KEY || key === ROW_KEY) continue;
          if (!(key in current)) {
            stale = true;
            break;
          }
        }
      }
      if (!stale) return merged;
    }
    merged = { ...current, [PAGE_KEY]: pageConfig, [ROW_KEY]: rowConfig };
    mergedFrom = current;
    return merged;
  };
  try {
    const previousDesc = Object.getOwnPropertyDescriptor(holder, "SETTING_RENDERER_CONFIG");
    if (previousDesc && !previousDesc.configurable) throw new Error("config is not configurable");
    Object.defineProperty(holder, "SETTING_RENDERER_CONFIG", {
      configurable: true,
      enumerable: previousDesc?.enumerable ?? true,
      get: buildMerged,
      set: (value: unknown) => {
        if (isUsableModule(value)) {
          current = value;
          merged = null;
          mergedFrom = null;
        }
      }
    });
    injected = true;
    patches.add(() => {
      try {
        const desc = Object.getOwnPropertyDescriptor(holder, "SETTING_RENDERER_CONFIG");
        // Only restore if our accessor is still installed; never clobber
        // a newer config the host installed after us.
        if (desc && desc.get === buildMerged) {
          Object.defineProperty(holder, "SETTING_RENDERER_CONFIG", {
            configurable: true,
            enumerable: desc.enumerable ?? true,
            writable: true,
            value: current
          });
        }
      } catch {
      }
    });
  } catch {
    try {
      original[PAGE_KEY] = pageConfig;
      original[ROW_KEY] = rowConfig;
      if (original[PAGE_KEY] !== pageConfig || original[ROW_KEY] !== rowConfig) {
        throw new Error("config injection did not land");
      }
      injected = true;
      patches.add(() => {
        try {
          if (original[PAGE_KEY] === pageConfig) delete original[PAGE_KEY];
          if (original[ROW_KEY] === rowConfig) delete original[ROW_KEY];
        } catch {
        }
      });
    } catch {
    }
  }
  if (!injected) return false;

  const ensureSection = (sections: unknown): void => {
    if (!Array.isArray(sections)) return;
    const exists = sections.some(
      (section) => isUsableModule(section) && section["label"] === SECTION_LABEL
    );
    if (exists) return;
    const section = {
      label: SECTION_LABEL,
      title: SECTION_LABEL,
      settings: [ROW_KEY]
    };
    const accountIndex = sections.findIndex(
      (item) =>
        isUsableModule(item) &&
        Array.isArray(item["settings"]) &&
        (item["settings"] as unknown[]).includes("ACCOUNT")
    );
    if (accountIndex >= 0) sections.splice(accountIndex + 1, 0, section);
    else sections.push(section);
  };

  patches.wrap(createListMod, "createList", (originalFn) => {
    const fn = originalFn as (this: unknown, ...args: never[]) => unknown;
    return function (this: unknown, ...args: never[]) {
      // Inject before the host transforms the config, so the section is
      // present in the very first rendered list, not only on reuse.
      try {
        const config = args[0] as { sections?: unknown } | undefined;
        ensureSection(config?.sections);
      } catch {
      }
      const result = fn.apply(this, args);
      try {
        const resultSections = (result as { sections?: unknown } | null)?.sections;
        ensureSection(resultSections);
      } catch {
      }
      return result;
    } as typeof originalFn;
  });
  if (typeof createListMod["createList"] !== "function") return false;

  logger.info("settings page installed");
  return true;
}
