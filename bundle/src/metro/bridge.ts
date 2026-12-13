import { isUsableModule, ModuleRegistry } from "../lib/modules";

type AnyFn = (this: unknown, ...args: never[]) => unknown;

interface MetroGlobals {
  __r?: unknown;
  __d?: unknown;
  __c?: unknown;
  window?: unknown;
  __nyosucordBridge?: MetroBridge;
}

interface ModuleLike {
  publicModule?: { exports?: unknown };
  exports?: unknown;
}

export interface MetroBridge {
  registry: ModuleRegistry;
  harvest: () => number;
  requireModule: (id: string | number) => unknown;
  restoreFreeze: () => void;
}

interface FreezeOriginals {
  freeze: unknown;
  seal: unknown;
}

function neutralizeFreeze(): FreezeOriginals {
  const obj = Object as unknown as Record<string, unknown>;
  const originals: FreezeOriginals = { freeze: obj["freeze"], seal: obj["seal"] };
  try {
    if (typeof obj["freeze"] === "function") {
      obj["freeze"] = (value: unknown) => value;
    }
    if (typeof obj["seal"] === "function") {
      obj["seal"] = (value: unknown) => value;
    }
  } catch {
  }
  return originals;
}

function hasModuleShape(value: unknown): boolean {
  return (
    isUsableModule(value) &&
    ("exports" in (value as object) || "publicModule" in (value as object))
  );
}

export function installBridge(registry: ModuleRegistry): MetroBridge {
  const g = globalThis as unknown as MetroGlobals & Record<string, unknown>;
  // Re-evaluating the bundle must not split capture across two registries:
  // the already-wrapped __d keeps feeding the first one.
  if (g.__nyosucordBridge) return g.__nyosucordBridge;

  const freezeOriginals = neutralizeFreeze();
  const restoreFreeze = (): void => {
    try {
      const obj = Object as unknown as Record<string, unknown>;
      if (typeof freezeOriginals.freeze === "function") obj["freeze"] = freezeOriginals.freeze;
      if (typeof freezeOriginals.seal === "function") obj["seal"] = freezeOriginals.seal;
    } catch {
    }
  };

  try {
    if (typeof g.window === "undefined") g.window = globalThis;
  } catch {
  }

  let rawRequire: AnyFn | null = null;

  const captureModule = (moduleObject: unknown): void => {
    try {
      if (!isUsableModule(moduleObject)) return;
      const mod = moduleObject as ModuleLike;
      const fromPublic = isUsableModule(mod.publicModule) ? mod.publicModule.exports : undefined;
      if (isUsableModule(fromPublic)) {
        registry.add(fromPublic);
        return;
      }
      if (isUsableModule(mod.exports)) registry.add(mod.exports);
    } catch {
    }
  };

  const wrapFactory = (factory: unknown): unknown => {
    if (typeof factory !== "function") return factory;
    const original = factory as AnyFn & { __nyosuWrapped?: boolean };
    if (original.__nyosuWrapped) return factory;
    const wrapped = function (this: unknown, ...args: never[]): unknown {
      try {
        return original.apply(this, args);
      } finally {
        // Capture even when the factory throws: partially built exports
        // may still be the module the host goes on to use.
        try {
          const moduleArg = hasModuleShape(args[4])
            ? args[4]
            : hasModuleShape(args[2])
              ? args[2]
              : null;
          if (moduleArg) captureModule(moduleArg);
          else if (isUsableModule(args[3])) registry.add(args[3]);
          else if (isUsableModule(args[5])) registry.add(args[5]);
        } catch {
        }
      }
    } as AnyFn & { __nyosuWrapped?: boolean };
    wrapped.__nyosuWrapped = true;
    return wrapped;
  };

  const wrapDefine = (define: unknown): unknown => {
    if (typeof define !== "function") return define;
    const original = define as AnyFn & { __nyosuWrapped?: boolean };
    if (original.__nyosuWrapped) return define;
    const wrapped = function (this: unknown, ...args: never[]): unknown {
      if (args.length <= 3) {
        return (original as (f: unknown, id: unknown, deps: unknown) => unknown).call(
          this,
          wrapFactory(args[0]),
          args[1],
          args[2]
        );
      }
      const next = [...args] as never[];
      next[0] = wrapFactory(args[0]) as never;
      return original.apply(this, next);
    } as AnyFn & { __nyosuWrapped?: boolean };
    wrapped.__nyosuWrapped = true;
    return wrapped;
  };

  const installAccessor = (
    key: "__d" | "__r",
    initial: unknown,
    onSet: (value: unknown) => unknown
  ): void => {
    let current = initial;
    const previous = Object.getOwnPropertyDescriptor(g, key);
    Object.defineProperty(g, key, {
      configurable: true,
      enumerable: previous?.enumerable ?? true,
      get: () => current,
      set: (value: unknown) => {
        current = onSet(value);
      }
    });
  };

  try {
    installAccessor("__d", wrapDefine(g.__d), (value) => wrapDefine(value));
  } catch {
    try {
      if (typeof g.__d === "function") g.__d = wrapDefine(g.__d);
    } catch {
    }
  }

  try {
    if (typeof g.__r === "function") rawRequire = g.__r as AnyFn;
    installAccessor("__r", g.__r, (value) => {
      if (typeof value === "function") rawRequire = value as AnyFn;
      return value;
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

  const harvest = (): number => {
    // Metro's __c() returns the full module table (id -> record with
    // factory/exports), which is how Revenge enumerates modules that
    // were defined before injection. Probe it first, then the shapes
    // some runtimes attach to require.
    const before = registry.size;
    try {
      const candidates: unknown[] = [];
      try {
        if (typeof g.__c === "function") candidates.push((g.__c as AnyFn).call(g));
      } catch {
      }
      if (!rawRequire && candidates.length === 0) return 0;
      const holder = (rawRequire ?? {}) as unknown as Record<string, unknown>;
      for (const key of ["getModules", "modules", "registry", "_modules"]) {
        try {
          const value = holder[key];
          candidates.push(typeof value === "function" ? (value as AnyFn).call(holder) : value);
        } catch {
        }
      }
      for (const candidate of candidates) {
        const records: unknown[] =
          candidate instanceof Map
            ? [...candidate.values()]
            : Array.isArray(candidate)
              ? candidate
              : isUsableModule(candidate)
                ? Object.values(candidate as Record<string, unknown>)
                : [];
        for (const record of records) {
          if (hasModuleShape(record)) {
            captureModule(record);
            // Wrap not-yet-executed factories in the module table so
            // their exports are captured when Discord runs them.
            try {
              const rec = record as Record<string, unknown>;
              if (typeof rec["factory"] === "function" && !rec["isInitialized"]) {
                rec["factory"] = wrapFactory(rec["factory"]);
              }
            } catch {
            }
          } else if (isUsableModule(record)) registry.add(record);
        }
      }
    } catch {
    }
    return registry.size - before;
  };

  const bridge: MetroBridge = { registry, harvest, requireModule, restoreFreeze };
  try {
    g.__nyosucordBridge = bridge;
  } catch {
  }
  return bridge;
}
