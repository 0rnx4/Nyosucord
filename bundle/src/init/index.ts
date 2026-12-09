import { createMessageFix, messageFixManifest } from "../core/messagefix";
import { createLogger } from "../lib/logger";
import type { ModuleRegistry } from "../lib/modules";
import { PluginRegistry } from "./plugins";
import { ThemeManager, type ThemeSink } from "./themes";

export interface InitResult {
  plugins: PluginRegistry;
  modules: ModuleRegistry;
  themes: ThemeManager;
}

export function init(modules: ModuleRegistry, themeSink: ThemeSink): InitResult {
  const plugins = new PluginRegistry();
  const themes = new ThemeManager(themeSink);
  plugins.register(messageFixManifest, createMessageFix(modules));
  createLogger("init").info("registry ready");
  return { plugins, modules, themes };
}
