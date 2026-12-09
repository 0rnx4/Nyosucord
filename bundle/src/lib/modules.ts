export type ModuleFilter = (mod: Record<string, unknown>) => boolean;

function matches(filter: ModuleFilter, mod: Record<string, unknown>): boolean {
  try {
    return filter(mod);
  } catch {
    return false;
  }
}

export class ModuleRegistry {
  private modules: Record<string, unknown>[] = [];
  private waiters: { filter: ModuleFilter; resolve: (mod: Record<string, unknown>) => void }[] = [];

  add(mod: Record<string, unknown>): void {
    this.modules.push(mod);
    const pending = this.waiters;
    this.waiters = [];
    for (const waiter of pending) {
      if (matches(waiter.filter, mod)) waiter.resolve(mod);
      else this.waiters.push(waiter);
    }
  }

  find(filter: ModuleFilter): Record<string, unknown> | null {
    for (const mod of this.modules) {
      if (matches(filter, mod)) return mod;
    }
    return null;
  }

  wait(filter: ModuleFilter): Promise<Record<string, unknown>> {
    const found = this.find(filter);
    if (found) return Promise.resolve(found);
    return new Promise((resolve) => {
      this.waiters.push({ filter, resolve });
    });
  }
}
