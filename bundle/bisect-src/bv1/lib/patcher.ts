export type Cleanup = () => void;

interface Layer {
  active: boolean;
  apply: (below: unknown) => unknown;
  cachedBelow?: unknown;
  cachedValue?: unknown;
  hasCache: boolean;
}

interface Chain {
  base: unknown;
  layers: Layer[];
  current: unknown;
  hadOwn: boolean;
}

const chains = new WeakMap<object, Map<unknown, Chain>>();

export interface PatchStats {
  applied: number;
  writeFailures: number;
  guardedCalls: number;
}

const stats: PatchStats = { applied: 0, writeFailures: 0, guardedCalls: 0 };

export function getPatchStats(): PatchStats {
  return { ...stats };
}

function chainFor(target: object, key: unknown): Chain {
  let byKey = chains.get(target);
  if (!byKey) {
    byKey = new Map<unknown, Chain>();
    chains.set(target, byKey);
  }
  let chain = byKey.get(key);
  if (!chain) {
    const holder = target as Record<PropertyKey, unknown>;
    const initial = holder[key as PropertyKey];
    chain = {
      base: initial,
      layers: [],
      current: initial,
      hadOwn: Object.prototype.hasOwnProperty.call(holder, key as PropertyKey)
    };
    byKey.set(key, chain);
  }
  return chain;
}

function refresh(target: object, key: unknown, chain: Chain): void {
  try {
    const holder = target as Record<PropertyKey, unknown>;
    const prop = key as PropertyKey;
    const present = holder[prop];
    if (present !== chain.current) {
      // The host replaced the value after we patched it (or our previous
      // write never landed). Adopt the host's current value as the new
      // base instead of letting the chain die permanently: active layers
      // are re-applied on top of it, and a revert leaves it untouched.
      chain.base = present;
      chain.current = present;
      chain.hadOwn = Object.prototype.hasOwnProperty.call(holder, prop);
      for (const layer of chain.layers) layer.hasCache = false;
    }
    let value = chain.base;
    for (const layer of chain.layers) {
      if (!layer.active) continue;
      if (layer.hasCache && layer.cachedBelow === value) {
        value = layer.cachedValue;
        continue;
      }
      try {
        const next = layer.apply(value);
        layer.cachedBelow = value;
        layer.cachedValue = next;
        layer.hasCache = true;
        value = next;
      } catch {
        layer.hasCache = false;
      }
    }
    const previous = chain.current;
    chain.current = value;
    if (value === present) return;
    // Removing the last layer from a property we only shadowed must
    // restore inheritance instead of pinning a stale own copy.
    if (chain.layers.length === 0 && !chain.hadOwn) {
      try {
        if (Object.prototype.hasOwnProperty.call(holder, prop) && holder[prop] === previous) {
          delete holder[prop];
          chain.base = holder[prop];
          chain.current = holder[prop];
          return;
        }
      } catch {
      }
    }
    try {
      holder[prop] = value;
      if (holder[prop] === value) {
        stats.applied++;
        return;
      }
    } catch {
    }
    try {
      const desc = Object.getOwnPropertyDescriptor(holder, prop);
      // Never replace an accessor with a data property: that would
      // silently destroy the host's getter/setter.
      const isAccessor = !!desc && !("value" in desc);
      if (!isAccessor && (!desc || desc.configurable)) {
        Object.defineProperty(holder, prop, {
          value,
          configurable: desc?.configurable ?? true,
          writable: desc && "writable" in desc ? desc.writable : true,
          enumerable: desc?.enumerable ?? true
        });
        if (holder[prop] === value) {
          stats.applied++;
          return;
        }
      }
    } catch {
    }
    stats.writeFailures++;
    // The write did not land; keep chain.current honest so the next
    // refresh retries against the value actually present.
    chain.current = holder[prop];
  } catch {
  }
}

type AnyCallable = (this: unknown, ...args: unknown[]) => unknown;

function isThenable(value: unknown): value is Promise<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export class PatchSet {
  private cleanups: Cleanup[] = [];

  add(cleanup: Cleanup): void {
    this.cleanups.push(cleanup);
  }

  private track(target: object, key: unknown, chain: Chain, layer: Layer): void {
    this.add(() => {
      if (!layer.active) return;
      layer.active = false;
      const index = chain.layers.indexOf(layer);
      if (index >= 0) chain.layers.splice(index, 1);
      refresh(target, key, chain);
    });
  }

  replace<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
    const chain = chainFor(target, key);
    const layer: Layer = { active: true, apply: () => value, hasCache: false };
    chain.layers.push(layer);
    refresh(target, key, chain);
    this.track(target, key, chain, layer);
  }

  wrap<T extends object, K extends keyof T>(
    target: T,
    key: K,
    wrapper: (original: T[K]) => T[K]
  ): void {
    const chain = chainFor(target, key);
    const layer: Layer = {
      active: true,
      hasCache: false,
      apply: (below) => {
        if (typeof below !== "function") return wrapper(below as T[K]);
        const belowFn = below as AnyCallable;
        const frames: { delegated: boolean }[] = [];
        const tracked = function (this: unknown, ...args: unknown[]) {
          const frame = frames[frames.length - 1];
          if (frame) frame.delegated = true;
          return belowFn.apply(this, args);
        };
        const produced = wrapper(tracked as T[K]);
        if (typeof produced !== "function") return produced;
        const producedFn = produced as unknown as AnyCallable;
        return function (this: unknown, ...args: unknown[]) {
          const frame = { delegated: false };
          frames.push(frame);
          const pop = (): void => {
            const index = frames.indexOf(frame);
            if (index >= 0) frames.splice(index, 1);
          };
          let result: unknown;
          try {
            result = producedFn.apply(this, args);
          } catch (cause) {
            pop();
            if (!frame.delegated) {
              stats.guardedCalls++;
              return belowFn.apply(this, args);
            }
            throw cause;
          }
          if (isThenable(result)) {
            // Async wrappers get the same guard: a rejection before the
            // wrapper ever delegated falls back to the original once.
            return Promise.resolve(result).then(
              (value) => {
                pop();
                return value;
              },
              (cause: unknown) => {
                pop();
                if (!frame.delegated) {
                  stats.guardedCalls++;
                  return belowFn.apply(this, args);
                }
                throw cause;
              }
            );
          }
          pop();
          return result;
        };
      }
    };
    chain.layers.push(layer);
    refresh(target, key, chain);
    this.track(target, key, chain, layer);
  }

  revertAll(): void {
    const pending = this.cleanups.splice(0).reverse();
    for (const cleanup of pending) {
      try {
        cleanup();
      } catch {
      }
    }
  }

  get size(): number {
    return this.cleanups.length;
  }
}
