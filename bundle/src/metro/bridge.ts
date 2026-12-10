import { isUsableModule, ModuleRegistry } from "../lib/modules";

type AnyFn = (this: unknown, ...args: never[]) => unknown;

interface MetroGlobals {
  __r?: unknown;
  __d?: unknown;
  window?: unknown;
}

interface ModuleLike {
  publicModule?: { exports?: unknown };
  exports?: unknown;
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

  const captureModule = (moduleObject: unknown): void => {
    try {
      if (!isUsableModule(moduleObject)) return;
      const mod = moduleObject as ModuleLike;
      const fromPublic = isUsableModule(mod.publicModule) ? mod.publicModule.exports : undefined;
      const exportsValue = fromPublic !== undefined ? fromPublic : mod.exports;
      registry.add(exportsValue);
    } catch {
    }
  };

  const wrapFactory = (factory: unknown): unknown => {
    if (typeof factory !== "function") return factory;
    const original = factory as AnyFn & { __nyosuWrapped?: boolean };
    if (original.__nyosuWrapped) return factory;
    const wrapped = function (this: unknown, ...args: never[]): unknown {
      const result = original.apply(this, args);
      const moduleArg =
        isUsableModule(args[4]) &&
        ("exports" in (args[4] as object) || "publicModule" in (args[4] as object))
          ? args[4]
          : args[2];
      if (isUsableModule(moduleArg)) captureModule(moduleArg);
      else if (isUsableModule(args[5])) registry.add(args[5]);
      return result;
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

  try {
    let currentDefine: unknown = wrapDefine(g.__d);
    Object.defineProperty(g, "__d", {
      configurable: true,
      enumerable: false,
      get: () => currentDefine,
      set: (value: unknown) => {
        currentDefine = wrapDefine(value);
      }
    });
  } catch {
    try {
      if (typeof g.__d === "function") g.__d = wrapDefine(g.__d);
    } catch {
    }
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

  const harvest = (): number => 0;

  return { registry, harvest, requireModule };
}
