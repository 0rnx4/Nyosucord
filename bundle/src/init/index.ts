import { createMessageFix, messageFixManifest } from "../core/messagefix";
import { createLogger } from "../lib/logger";
import { ModuleRegistry } from "../lib/modules";
import { PluginRegistry } from "./plugins";
import { ThemeManager, type ThemeSink } from "./themes";

export interface InitResult {
  plugins: PluginRegistry;
  modules: ModuleRegistry;
  themes: ThemeManager;
}

export function init(themeSink: ThemeSink): InitResult {
  const modules = new ModuleRegistry();
  const plugins = new PluginRegistry();
  const themes = new ThemeManager(themeSink);
  plugins.register(messageFixManifest, createMessageFix(modules));
  createLogger("init").info("registry ready");
  return { plugins, modules, themes };
}
