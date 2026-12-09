export interface KeyValueStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const memory = new Map<string, string>();

export const memoryStorage: KeyValueStorage = {
  get: (key) => memory.get(key) ?? null,
  set: (key, value) => {
    memory.set(key, value);
  },
  remove: (key) => {
    memory.delete(key);
  }
};

interface LoaderBridge {
  storage?: KeyValueStorage;
}

export function resolveStorage(): KeyValueStorage {
  const g = globalThis as unknown as { nyosu?: LoaderBridge };
  if (g.nyosu?.storage) return g.nyosu.storage;
  return memoryStorage;
}
