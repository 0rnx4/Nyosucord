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
  return {
    version: deps.version,
    safeMode: deps.safeMode,
    listPlugins() {
      return deps.plugins.list().map((manifest) => ({
        id: manifest.id,
        name: manifest.name,
        enabled: deps.pluginState.isEnabled(manifest.id, true)
      }));
    },
    setPluginEnabled(id, enabled) {
      deps.pluginState.setEnabled(id, enabled);
      if (deps.safeMode) return;
      if (enabled) {
        void deps.plugins
          .startOne(id, deps.contextFactory)
          .then(() => {
            if (!deps.plugins.isRunning(id)) deps.pluginState.setEnabled(id, false);
          })
          .catch((cause: unknown) => {
            deps.pluginState.setEnabled(id, false);
            logger.warn(`plugin start failed: ${id}`);
            void cause;
          });
      } else {
        void deps.plugins.stopOne(id).catch(() => {});
      }
    },
    listPluginSettings(id) {
      const manifest = deps.plugins.list().find((item) => item.id === id);
      if (!manifest || !Array.isArray(manifest.settings)) return [];
      return manifest.settings.map((declaration) => ({
        key: declaration.key,
        type: declaration.type,
        label: declaration.label,
        description: declaration.description,
        value: readPluginSetting(deps.storage, manifest, declaration.key),
        options: declaration.options
      }));
    },
    setPluginSetting(id, key, value) {
      const manifest = deps.plugins.list().find((item) => item.id === id);
      if (!manifest) return;
      writePluginSetting(deps.storage, manifest, key, value);
    },
    listThemes() {
      return deps.themes.list().map((theme) => ({ id: theme.id, name: theme.name }));
    },
    activeThemeId() {
      return deps.themes.active?.id ?? null;
    },
    setTheme(id) {
      try {
        if (id === null) {
          deps.themes.clear();
          deps.storage.remove(THEME_KEY);
        } else if (deps.themes.apply(id)) {
          deps.storage.set(THEME_KEY, id);
        }
      } catch {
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
}

interface BoundaryBase {
  props: { children?: unknown };
  state: { errored: boolean };
  setState: (partial: { errored: boolean }) => void;
}

function createErrorBoundary(React: ReactLike): unknown {
  const Base = React.Component as new (props: { children?: unknown }) => BoundaryBase;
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
      if (this.state && this.state.errored) return null;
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
  label: { fontSize: 15 }
};

export async function installSettings(
  registry: ModuleRegistry,
  patches: PatchSet,
  controller: SettingsController
): Promise<boolean> {
  try {
    const reactMod = await registry
      .wait(
        (m) =>
          typeof m["createElement"] === "function" &&
          typeof m["Component"] === "function" &&
          typeof m["useState"] === "function",
        20000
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
        20000
      )
      .catch(() => null);
    if (!rnMod) return false;
    const View = rnMod["View"];
    const Text = rnMod["Text"];
    const Switch = rnMod["Switch"];
    const ScrollView = rnMod["ScrollView"];
    const TouchableOpacity = isUsableModule(rnMod["TouchableOpacity"])
      ? rnMod["TouchableOpacity"]
      : View;
    const textInputMod = isUsableModule(rnMod["TextInput"])
      ? rnMod
      : registry.find((m) => isUsableModule(m["TextInput"]));
    const TextInput =
      textInputMod && isUsableModule(textInputMod["TextInput"]) ? textInputMod["TextInput"] : null;

    const constantsMod = await registry
      .wait((m) => isUsableModule(m["SETTING_RENDERER_CONFIG"]), 20000)
      .catch(() => null);
    if (!constantsMod) return false;

    const createListMod = await registry
      .wait((m) => typeof m["createList"] === "function", 20000)
      .catch(() => null);
    if (!createListMod) return false;

    const navHookMod = registry.find(
      (m) => typeof m["useNavigation"] === "function" && typeof m["useRoute"] === "function"
    );

    const e = React.createElement.bind(React);
    const Boundary = createErrorBoundary(React);

    const SettingsPage = (): unknown => {
      const [, setTick] = React.useState(0);
      const refresh = (): void => setTick((tick: number) => tick + 1);
      const children: unknown[] = [];
      children.push(e(Text, { key: "title", style: styles["title"] }, "Nyosucord"));
      children.push(e(Text, { key: "ver", style: styles["sub"] }, `バージョン ${controller.version}`));
      if (controller.safeMode) {
        children.push(
          e(
            Text,
            { key: "safe", style: styles["warn"] },
            "安全モードで動作中です。追加機能は止まっています。"
          )
        );
      }
      children.push(e(Text, { key: "ph", style: styles["section"] }, "追加機能"));
      const plugins = controller.listPlugins();
      if (plugins.length === 0) {
        children.push(e(Text, { key: "pnone", style: styles["sub"] }, "追加機能はまだありません"));
      }
      for (const plugin of plugins) {
        children.push(
          e(
            View,
            { key: `p-${plugin.id}`, style: styles["row"] },
            e(Text, { style: styles["label"] }, plugin.name),
            e(Switch, {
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
              e(Text, { key: `${baseKey}-desc`, style: styles["sub"] }, setting.description)
            );
          }
          if (setting.type === "boolean") {
            children.push(
              e(
                View,
                { key: baseKey, style: styles["row"] },
                e(Text, { style: styles["label"] }, setting.label),
                e(Switch, {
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
              e(Text, { key: `${baseKey}-label`, style: styles["label"] }, setting.label)
            );
            for (const option of setting.options ?? []) {
              children.push(
                e(
                  TouchableOpacity,
                  {
                    key: `${baseKey}-${option.value}`,
                    style: styles["row"],
                    onPress: () => {
                      controller.setPluginSetting(plugin.id, setting.key, option.value);
                      refresh();
                    }
                  },
                  e(Text, { style: styles["label"] }, option.label),
                  e(Text, { style: styles["sub"] }, setting.value === option.value ? "使用中" : "")
                )
              );
            }
          } else if (TextInput) {
            children.push(
              e(Text, { key: `${baseKey}-label`, style: styles["label"] }, setting.label)
            );
            children.push(
              e(TextInput, {
                key: `${baseKey}-${String(setting.value ?? "")}`,
                defaultValue: setting.value === undefined ? "" : String(setting.value),
                style: styles["label"],
                onSubmitEditing: (event: { nativeEvent?: { text?: string } }) => {
                  const text = event?.nativeEvent?.text;
                  if (typeof text !== "string") return;
                  if (setting.type === "number") {
                    const trimmed = text.trim();
                    const parsed = Number(trimmed);
                    if (trimmed.length > 0 && Number.isFinite(parsed)) {
                      controller.setPluginSetting(plugin.id, setting.key, parsed);
                    }
                  } else {
                    controller.setPluginSetting(plugin.id, setting.key, text);
                  }
                  refresh();
                }
              })
            );
          } else {
            children.push(
              e(
                View,
                { key: baseKey, style: styles["row"] },
                e(Text, { style: styles["label"] }, setting.label),
                e(
                  Text,
                  { style: styles["sub"] },
                  setting.value === undefined ? "" : String(setting.value)
                )
              )
            );
          }
        }
      }
      children.push(e(Text, { key: "th", style: styles["section"] }, "テーマ"));
      const activeId = controller.activeThemeId();
      const themeRow = (id: string | null, name: string): unknown =>
        e(
          TouchableOpacity,
          {
            key: `t-${id ?? "none"}`,
            style: styles["row"],
            onPress: () => {
              controller.setTheme(id);
              refresh();
            }
          },
          e(Text, { style: styles["label"] }, name),
          e(Text, { style: styles["sub"] }, activeId === id ? "使用中" : "")
        );
      children.push(themeRow(null, "テーマなし"));
      for (const theme of controller.listThemes()) {
        children.push(themeRow(theme.id, theme.name));
      }
      return e(ScrollView, null, e(View, { style: styles["root"] }, ...children));
    };

    const PageRenderer = (): unknown => {
      let params: Record<string, unknown> | undefined;
      const hookMod =
        navHookMod ??
        registry.find(
          (m) => typeof m["useNavigation"] === "function" && typeof m["useRoute"] === "function"
        );
      if (hookMod) {
        try {
          const useRoute = hookMod["useRoute"] as () =>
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

    const PageComponent = (): unknown =>
      e(Boundary, null, e(PageRenderer, null));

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
    let injected = false;
    try {
      Object.defineProperty(holder, "SETTING_RENDERER_CONFIG", {
        configurable: true,
        enumerable: true,
        get: () => {
          if (!merged) {
            merged = { ...current, [PAGE_KEY]: pageConfig, [ROW_KEY]: rowConfig };
          }
          return merged;
        },
        set: (value: unknown) => {
          if (isUsableModule(value)) {
            current = value;
            merged = null;
          }
        }
      });
      injected = true;
      patches.add(() => {
        try {
          Object.defineProperty(holder, "SETTING_RENDERER_CONFIG", {
            configurable: true,
            enumerable: true,
            writable: true,
            value: original
          });
        } catch {
        }
      });
    } catch {
      try {
        original[PAGE_KEY] = pageConfig;
        original[ROW_KEY] = rowConfig;
        injected = true;
        patches.add(() => {
          try {
            delete original[PAGE_KEY];
            delete original[ROW_KEY];
          } catch {
          }
        });
      } catch {
      }
    }
    if (!injected) return false;

    patches.wrap(createListMod, "createList", (originalFn) => {
      const fn = originalFn as (this: unknown, ...args: never[]) => unknown;
      return function (this: unknown, ...args: never[]) {
        const result = fn.apply(this, args);
        try {
          const config = args[0] as { sections?: unknown } | undefined;
          const sections = config?.sections;
          if (Array.isArray(sections)) {
            const exists = sections.some(
              (section) =>
                isUsableModule(section) && section["label"] === SECTION_LABEL
            );
            if (!exists) {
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
            }
          }
        } catch {
        }
        return result;
      } as typeof originalFn;
    });

    logger.info("settings page installed");
    return true;
  } catch {
    return false;
  }
}
