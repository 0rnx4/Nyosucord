import type {
  PluginManifest,
  PluginSettingDeclaration,
  PluginSettingValue
} from "../init/plugins";
import type { KeyValueStorage } from "../lib/storage";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const KEY = "nyosu.plugins.state";
const FAILURES_KEY = "nyosu.plugins.failures";

export function pluginStoragePrefix(id: string): string {
  return `plugin.${id}.`;
}

export function pluginSettingStorageKey(id: string, key: string): string {
  return `${pluginStoragePrefix(id)}settings.${key}`;
}

export function findSettingDeclaration(
  manifest: PluginManifest,
  key: string
): PluginSettingDeclaration | null {
  if (!Array.isArray(manifest.settings)) return null;
  return manifest.settings.find((declaration) => declaration.key === key) ?? null;
}

export function coerceSettingValue(
  declaration: PluginSettingDeclaration,
  value: unknown
): PluginSettingValue | undefined {
  if (declaration.type === "boolean") {
    return typeof value === "boolean" ? value : undefined;
  }
  if (declaration.type === "number") {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }
  if (declaration.type === "string") {
    return typeof value === "string" ? value : undefined;
  }
  if (declaration.type === "select") {
    if (typeof value !== "string") return undefined;
    return declaration.options?.some((option) => option.value === value) ? value : undefined;
  }
  return undefined;
}

export function readPluginSetting(
  storage: KeyValueStorage,
  manifest: PluginManifest,
  key: string
): PluginSettingValue | undefined {
  const declaration = findSettingDeclaration(manifest, key);
  if (!declaration) return undefined;
  try {
    const raw = storage.get(pluginSettingStorageKey(manifest.id, key));
    if (raw !== null) {
      const coerced = coerceSettingValue(declaration, JSON.parse(raw));
      if (coerced !== undefined) return coerced;
    }
  } catch {
  }
  return declaration.default;
}

export function writePluginSetting(
  storage: KeyValueStorage,
  manifest: PluginManifest,
  key: string,
  value: PluginSettingValue
): boolean {
  const declaration = findSettingDeclaration(manifest, key);
  if (!declaration) return false;
  const coerced = coerceSettingValue(declaration, value);
  if (coerced === undefined) return false;
  try {
    storage.set(pluginSettingStorageKey(manifest.id, key), JSON.stringify(coerced));
    return true;
  } catch {
    return false;
  }
}

export class PluginStateStore {
  private cachedRaw: string | null = null;
  private cachedMap: Record<string, boolean> | null = null;

  constructor(private storage: KeyValueStorage) {}

  isEnabled(id: string, fallback = true): boolean {
    const map = this.read();
    const value = map[id];
    return typeof value === "boolean" ? value : fallback;
  }

  setEnabled(id: string, enabled: boolean): void {
    const map: Record<string, boolean> = { ...this.read(), [id]: enabled };
    try {
      const raw = JSON.stringify(map);
      this.storage.set(KEY, raw);
      this.cachedRaw = raw;
      this.cachedMap = map;
    } catch {
    }
  }

  recordStartFailure(id: string): number {
    const map = this.readFailures();
    const next = (map[id] ?? 0) + 1;
    map[id] = next;
    try {
      this.storage.set(FAILURES_KEY, JSON.stringify(map));
    } catch {
    }
    return next;
  }

  clearStartFailures(id: string): void {
    const map = this.readFailures();
    if (!(id in map)) return;
    delete map[id];
    try {
      this.storage.set(FAILURES_KEY, JSON.stringify(map));
    } catch {
    }
  }

  private readFailures(): Record<string, number> {
    try {
      const raw = this.storage.get(FAILURES_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") return {};
      const out: Record<string, number> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
          out[key] = Math.floor(value);
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private read(): Record<string, boolean> {
    try {
      const raw = this.storage.get(KEY);
      if (!raw) {
        this.cachedRaw = null;
        this.cachedMap = null;
        return {};
      }
      if (this.cachedMap && this.cachedRaw === raw) return this.cachedMap;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") return {};
      const out: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        if (typeof value === "boolean") out[key] = value;
      }
      this.cachedRaw = raw;
      this.cachedMap = out;
      return out;
    } catch {
      return {};
    }
  }
}
