import type {
  PluginManifest,
  PluginSettingDeclaration,
  PluginSettingValue
} from "../init/plugins";
import type { KeyValueStorage } from "../lib/storage";

const KEY = "nyosu.plugins.state";
const FAILURES_KEY = "nyosu.plugins.failures";

/**
 * Encode an id/key segment so dots inside it cannot collide with the
 * dot-separated storage namespace of another plugin or setting.
 */
export function encodeStorageSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/\./g, "%2E");
}

export function pluginStoragePrefix(id: string): string {
  return `plugin.${encodeStorageSegment(id)}.`;
}

export function legacyPluginStoragePrefix(id: string): string {
  return `plugin.${id}.`;
}

export function pluginSettingStorageKey(id: string, key: string): string {
  return `${pluginStoragePrefix(id)}settings.${encodeStorageSegment(key)}`;
}

function legacyPluginSettingStorageKey(id: string, key: string): string {
  return `${legacyPluginStoragePrefix(id)}settings.${key}`;
}

export function findSettingDeclaration(
  manifest: PluginManifest,
  key: string
): PluginSettingDeclaration | null {
  if (!manifest || !Array.isArray(manifest.settings)) return null;
  return (
    manifest.settings.find(
      (declaration) =>
        !!declaration && typeof declaration === "object" && declaration.key === key
    ) ?? null
  );
}

export function coerceSettingValue(
  declaration: PluginSettingDeclaration,
  value: unknown
): PluginSettingValue | undefined {
  if (!declaration || typeof declaration !== "object") return undefined;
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
    return Array.isArray(declaration.options) &&
      declaration.options.some((option) => !!option && option.value === value)
      ? value
      : undefined;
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
  for (const storageKey of [
    pluginSettingStorageKey(manifest.id, key),
    legacyPluginSettingStorageKey(manifest.id, key)
  ]) {
    try {
      const raw = storage.get(storageKey);
      if (raw !== null) {
        const coerced = coerceSettingValue(declaration, JSON.parse(raw) as unknown);
        if (coerced !== undefined) return coerced;
      }
    } catch {
    }
  }
  return coerceSettingValue(declaration, declaration.default);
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

type MapValue = boolean | number;

export class PluginStateStore {
  private cachedRaw: string | null = null;
  private cachedMap: Map<string, boolean> | null = null;

  constructor(private storage: KeyValueStorage) {}

  isEnabled(id: string, fallback = true): boolean {
    const map = this.readState();
    if (!map) return fallback;
    const value = map.get(id);
    return typeof value === "boolean" ? value : fallback;
  }

  setEnabled(id: string, enabled: boolean): boolean {
    const map = this.readState();
    if (!map) return false;
    map.set(id, enabled);
    try {
      const raw = JSON.stringify(Object.fromEntries(map));
      this.storage.set(KEY, raw);
      this.cachedRaw = raw;
      this.cachedMap = map;
      return true;
    } catch {
      return false;
    }
  }

  recordStartFailure(id: string): number {
    const map = this.readFailures();
    if (!map) return 1;
    const next = (map.get(id) ?? 0) + 1;
    map.set(id, next);
    try {
      this.storage.set(FAILURES_KEY, JSON.stringify(Object.fromEntries(map)));
    } catch {
    }
    return next;
  }

  clearStartFailures(id: string): void {
    const map = this.readFailures();
    if (!map || !map.has(id)) return;
    map.delete(id);
    try {
      this.storage.set(FAILURES_KEY, JSON.stringify(Object.fromEntries(map)));
    } catch {
    }
  }

  /**
   * Load a JSON object map. Returns null when the stored value is corrupt
   * and could not be quarantined, so callers never overwrite other
   * plugins' state with an empty map.
   */
  private loadMap(
    storageKey: string,
    accept: (value: unknown) => MapValue | undefined
  ): Map<string, MapValue> | null {
    let raw: string | null;
    try {
      raw = this.storage.get(storageKey);
    } catch {
      return null;
    }
    if (!raw) return new Map();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return this.quarantine(storageKey, raw);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return this.quarantine(storageKey, raw);
    }
    const out = new Map<string, MapValue>();
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const accepted = accept(value);
      if (accepted !== undefined) out.set(key, accepted);
    }
    return out;
  }

  private quarantine(storageKey: string, raw: string): Map<string, MapValue> | null {
    try {
      this.storage.set(`${storageKey}.corrupt`, raw);
      return new Map();
    } catch {
      return null;
    }
  }

  private readFailures(): Map<string, number> | null {
    const map = this.loadMap(FAILURES_KEY, (value) =>
      typeof value === "number" && Number.isFinite(value) && value > 0
        ? Math.floor(value)
        : undefined
    );
    return map as Map<string, number> | null;
  }

  private readState(): Map<string, boolean> | null {
    let raw: string | null;
    try {
      raw = this.storage.get(KEY);
    } catch {
      return null;
    }
    if (raw && this.cachedMap && this.cachedRaw === raw) {
      return new Map(this.cachedMap);
    }
    const map = this.loadMap(KEY, (value) =>
      typeof value === "boolean" ? value : undefined
    ) as Map<string, boolean> | null;
    if (map && raw) {
      this.cachedRaw = raw;
      this.cachedMap = new Map(map);
    } else {
      this.cachedRaw = null;
      this.cachedMap = null;
    }
    return map;
  }
}
