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

interface Waiter {
  filter: ModuleFilter;
  resolve: (mod: Record<string, unknown>) => void;
  reject: (cause: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class ModuleRegistry {
  private list: Record<string, unknown>[] = [];
  private seen = new Set<Record<string, unknown>>();
  private waiters = new Set<Waiter>();

  add(mod: unknown): boolean {
    if (!isUsableModule(mod)) return false;
    if (this.seen.has(mod)) return false;
    if (this.list.length >= MAX_MODULES) return false;
    this.seen.add(mod);
    this.list.push(mod);
    if (this.waiters.size > 0) {
      let fallback: unknown;
      try {
        fallback = mod["default"];
      } catch {
        fallback = undefined;
      }
      const hasFallback = isUsableModule(fallback) && fallback !== mod;
      for (const waiter of [...this.waiters]) {
        const matched = matches(waiter.filter, mod)
          ? mod
          : hasFallback && matches(waiter.filter, fallback)
            ? fallback
            : null;
        if (matched !== null) {
          this.waiters.delete(waiter);
          if (waiter.timer !== undefined) clearTimeout(waiter.timer);
          waiter.resolve(matched);
        }
      }
    }
    return true;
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
      const fallback = mod["default"];
      if (isUsableModule(fallback) && fallback !== mod && matches(filter, fallback)) {
        return fallback;
      }
    }
    return null;
  }

  wait(filter: ModuleFilter, timeoutMs?: number): Promise<Record<string, unknown>> {
    const found = this.find(filter);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { filter, resolve, reject };
      if (timeoutMs !== undefined) {
        waiter.timer = setTimeout(() => {
          this.waiters.delete(waiter);
          reject(new Error(`module wait timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.waiters.add(waiter);
    });
  }
}
