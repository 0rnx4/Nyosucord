export type Cleanup = () => void;

interface Layer {
  active: boolean;
  apply: (below: unknown) => unknown;
}

interface Chain {
  base: unknown;
  layers: Layer[];
  current: unknown;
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
    chain = { base: holder[key as PropertyKey], layers: [], current: holder[key as PropertyKey] };
    byKey.set(key, chain);
  }
  return chain;
}

function refresh(target: object, key: unknown, chain: Chain): void {
  try {
    const holder = target as Record<PropertyKey, unknown>;
    const attached = holder[key as PropertyKey] === chain.current;
    let value = chain.base;
    for (const layer of chain.layers) {
      if (!layer.active) continue;
      try {
        value = layer.apply(value);
      } catch {
      }
    }
    chain.current = value;
    if (attached) {
      try {
        holder[key as PropertyKey] = value;
        if (holder[key as PropertyKey] === value) {
          stats.applied++;
          return;
        }
      } catch {
      }
      try {
        const desc = Object.getOwnPropertyDescriptor(holder, key as PropertyKey);
        if (!desc || desc.configurable) {
          Object.defineProperty(holder, key as PropertyKey, {
            value,
            configurable: true,
            writable: true,
            enumerable: desc ? desc.enumerable : true
          });
          if (holder[key as PropertyKey] === value) {
            stats.applied++;
            return;
          }
        }
      } catch {
      }
      stats.writeFailures++;
    }
  } catch {
  }
}

type AnyCallable = (this: unknown, ...args: unknown[]) => unknown;

export class PatchSet {
  private cleanups: Cleanup[] = [];

  add(cleanup: Cleanup): void {
    this.cleanups.push(cleanup);
  }

  replace<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
    const chain = chainFor(target, key);
    const layer: Layer = { active: true, apply: () => value };
    chain.layers.push(layer);
    refresh(target, key, chain);
    this.add(() => {
      if (!layer.active) return;
      layer.active = false;
      const index = chain.layers.indexOf(layer);
      if (index >= 0) chain.layers.splice(index, 1);
      refresh(target, key, chain);
    });
  }

  wrap<T extends object, K extends keyof T>(
    target: T,
    key: K,
    wrapper: (original: T[K]) => T[K]
  ): void {
    const chain = chainFor(target, key);
    const layer: Layer = {
      active: true,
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
          try {
            return producedFn.apply(this, args);
          } catch (cause) {
            if (!frame.delegated) {
              stats.guardedCalls++;
              return belowFn.apply(this, args);
            }
            throw cause;
          } finally {
            frames.pop();
          }
        };
      }
    };
    chain.layers.push(layer);
    refresh(target, key, chain);
    this.add(() => {
      if (!layer.active) return;
      layer.active = false;
      const index = chain.layers.indexOf(layer);
      if (index >= 0) chain.layers.splice(index, 1);
      refresh(target, key, chain);
    });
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
