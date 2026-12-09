export type Cleanup = () => void;

export class PatchSet {
  private cleanups: Cleanup[] = [];

  add(cleanup: Cleanup): void {
    this.cleanups.push(cleanup);
  }

  replace<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
    const original = target[key];
    target[key] = value;
    this.add(() => {
      target[key] = original;
    });
  }

  wrap<T extends object, K extends keyof T>(
    target: T,
    key: K,
    wrapper: (original: T[K]) => T[K]
  ): void {
    const original = target[key];
    target[key] = wrapper(original);
    this.add(() => {
      target[key] = original;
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
