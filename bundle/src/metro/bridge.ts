import { isUsableModule, ModuleRegistry } from "../lib/modules";

type AnyFn = (this: unknown, ...args: never[]) => unknown;

interface MetroGlobals {
  __r?: unknown;
  __d?: unknown;
  __c?: unknown;
  window?: unknown;
}

interface ModuleRecord {
  publicModule?: { exports?: unknown };
  exports?: unknown;
  isInitialized?: boolean;
  hasError?: boolean;
}

export interface MetroBridge {
  registry: ModuleRegistry;
  harvest: () => number;
  requireModule: (id: string | number) => unknown;
}

function neutralizeFreeze(): void {
  try {
    const obj = Object as unknown as Record<string, unknown>;
    if (typeof obj["freeze"] === "function") {
      obj["freeze"] = (value: unknown) => value;
    }
    if (typeof obj["seal"] === "function") {
      obj["seal"] = (value: unknown) => value;
    }
  } catch {
  }
}

export function installBridge(registry: ModuleRegistry): MetroBridge {
  const g = globalThis as unknown as MetroGlobals & Record<string, unknown>;

  neutralizeFreeze();

  try {
    if (typeof g.window === "undefined") g.window = globalThis;
  } catch {
  }

  let rawRequire: AnyFn | null = null;

  const captureRecord = (record: unknown): boolean => {
    if (!isUsableModule(record)) return false;
    const rec = record as ModuleRecord;
    if (rec.hasError) return false;
    if (rec.isInitialized === false) return false;
    const fromPublic = isUsableModule(rec.publicModule) ? rec.publicModule.exports : undefined;
    const direct = rec.exports;
    const exportsValue = fromPublic !== undefined ? fromPublic : direct;
    return registry.add(exportsValue);
  };

  const harvest = (): number => {
    let added = 0;
    try {
      const clear = g.__c;
      if (typeof clear !== "function") return 0;
      const map = (clear as AnyFn)();
      if (!isUsableModule(map)) return 0;
      if (map instanceof Map) {
        map.forEach((record: unknown) => {
          try {
            if (captureRecord(record)) added++;
          } catch {
          }
        });
      } else {
        for (const key of Object.keys(map)) {
          try {
            if (captureRecord(map[key])) added++;
          } catch {
          }
        }
      }
    } catch {
    }
    return added;
  };

  try {
    let currentDefine: unknown = g.__d;
    Object.defineProperty(g, "__d", {
      configurable: true,
      enumerable: false,
      get: () => currentDefine,
      set: (value: unknown) => {
        currentDefine = value;
      }
    });
  } catch {
  }

  try {
    let currentRequire: unknown = g.__r;
    if (typeof currentRequire === "function") rawRequire = currentRequire as AnyFn;
    Object.defineProperty(g, "__r", {
      configurable: true,
      enumerable: false,
      get: () => currentRequire,
      set: (value: unknown) => {
        currentRequire = value;
        if (typeof value === "function") rawRequire = value as AnyFn;
      }
    });
  } catch {
    if (typeof g.__r === "function") rawRequire = g.__r as AnyFn;
  }

  const requireModule = (id: string | number): unknown => {
    if (!rawRequire) return undefined;
    try {
      const result = rawRequire(id as never);
      registry.add(result);
      return result;
    } catch {
      return undefined;
    }
  };

  let zeroStreak = 0;
  const delays = [400, 1200, 3000, 7000, 15000, 30000, 60000];
  for (const delay of delays) {
    try {
      setTimeout(() => {
        if (delay >= 15000 && zeroStreak >= 2) return;
        const added = harvest();
        zeroStreak = added === 0 ? zeroStreak + 1 : 0;
      }, delay);
    } catch {
    }
  }

  harvest();

  return { registry, harvest, requireModule };
}
