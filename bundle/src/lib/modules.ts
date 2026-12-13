export type ModuleFilter = (mod: Record<string, unknown>) => boolean;

const MAX_MODULES = 32768;

function matches(filter: ModuleFilter, mod: Record<string, unknown>): boolean {
  try {
    return filter(mod);
  } catch {
    return false;
  }
}

export function isUsableModule(value: unknown): value is Record<string, unknown> {
  if (value === null || value === undefined) return false;
  const kind = typeof value;
  if (kind !== "object" && kind !== "function") return false;
  if (value === (globalThis as unknown as Record<string, unknown>)) return false;
  return true;
}

function defaultOf(mod: Record<string, unknown>): Record<string, unknown> | null {
  try {
    const fallback: unknown = mod["default"];
    return isUsableModule(fallback) && fallback !== mod ? fallback : null;
  } catch {
    return null;
  }
}

interface Waiter {
  filter: ModuleFilter;
  resolve: (mod: Record<string, unknown>) => void;
  reject: (cause: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export type ModuleListener = (mod: Record<string, unknown>) => void;

export class ModuleRegistry {
  private list: Record<string, unknown>[] = [];
  private seen = new Set<Record<string, unknown>>();
  private waiters = new Set<Waiter>();
  private listeners = new Set<ModuleListener>();

  add(mod: unknown): boolean {
    if (!isUsableModule(mod)) return false;
    if (this.seen.has(mod)) return false;
    const stored = this.list.length < MAX_MODULES;
    if (stored) {
      this.seen.add(mod);
      this.list.push(mod);
    }
    // Even when the registry is full, a late module can still satisfy
    // waiters and listeners; dropping it silently would hang them forever.
    const fallback = defaultOf(mod);
    if (this.waiters.size > 0) {
      for (const waiter of [...this.waiters]) {
        const matched = matches(waiter.filter, mod)
          ? mod
          : fallback && matches(waiter.filter, fallback)
            ? fallback
            : null;
        if (matched !== null) {
          this.waiters.delete(waiter);
          if (waiter.timer !== undefined) clearTimeout(waiter.timer);
          waiter.resolve(matched);
        }
      }
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(mod);
      } catch {
      }
      if (fallback) {
        try {
          listener(fallback);
        } catch {
        }
      }
    }
    return stored;
  }

  onAdd(listener: ModuleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get size(): number {
    return this.list.length;
  }

  all(): Record<string, unknown>[] {
    return [...this.list];
  }

  find(filter: ModuleFilter): Record<string, unknown> | null {
    for (let i = 0; i < this.list.length; i++) {
      const mod = this.list[i]!;
      if (matches(filter, mod)) return mod;
      const fallback = defaultOf(mod);
      if (fallback && matches(filter, fallback)) return fallback;
    }
    return null;
  }

  wait(filter: ModuleFilter, timeoutMs?: number): Promise<Record<string, unknown>> {
    const found = this.find(filter);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { filter, resolve, reject };
      if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
        waiter.timer = setTimeout(
          () => {
            this.waiters.delete(waiter);
            reject(new Error(`module wait timed out after ${timeoutMs}ms`));
          },
          Math.max(0, timeoutMs)
        );
      }
      this.waiters.add(waiter);
      // The filter may have triggered module registration re-entrantly
      // during the first find(), before this waiter existed. Re-check now
      // that the waiter is registered so that match is not lost.
      const late = this.find(filter);
      if (late && this.waiters.delete(waiter)) {
        if (waiter.timer !== undefined) clearTimeout(waiter.timer);
        resolve(late);
      }
    });
  }
}
