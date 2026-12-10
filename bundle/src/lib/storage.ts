import { isUsableModule, type ModuleRegistry } from "./modules";

export interface KeyValueStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  persistent?: boolean;
}

const BLOB_KEY = "nyosucord.store.v1";

type BackendResult = string | null | Promise<string | null>;

interface StorageBackend {
  get(key: string): BackendResult;
  set(key: string, value: string): unknown;
  remove(key: string): unknown;
}

type AnyFn = (...args: unknown[]) => unknown;

function backendFrom(candidate: unknown): StorageBackend | null {
  if (!isUsableModule(candidate)) return null;
  const getString = candidate["getString"];
  const set = candidate["set"];
  if (typeof getString === "function" && typeof set === "function") {
    const del = candidate["delete"];
    return {
      get: (key) => {
        const value = (getString as AnyFn).call(candidate, key);
        return typeof value === "string" ? value : null;
      },
      set: (key, value) => (set as AnyFn).call(candidate, key, value),
      remove: (key) => {
        if (typeof del === "function") (del as AnyFn).call(candidate, key);
      }
    };
  }
  const getItem = candidate["getItem"];
  const setItem = candidate["setItem"];
  if (typeof getItem === "function" && typeof setItem === "function") {
    const removeItem = candidate["removeItem"];
    return {
      get: (key) => (getItem as AnyFn).call(candidate, key) as BackendResult,
      set: (key, value) => (setItem as AnyFn).call(candidate, key, value),
      remove: (key) => {
        if (typeof removeItem === "function") (removeItem as AnyFn).call(candidate, key);
      }
    };
  }
  return null;
}

export function findStorageBackend(registry: ModuleRegistry): StorageBackend | null {
  for (const mod of registry.all()) {
    try {
      const direct = backendFrom(mod);
      if (direct) return direct;
      const viaDefault = backendFrom(mod["default"]);
      if (viaDefault) return viaDefault;
    } catch {
    }
  }
  return null;
}

function isThenable(value: unknown): value is Promise<string | null> {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export class BlobStorage implements KeyValueStorage {
  persistent = false;
  private data = new Map<string, string>();
  private backend: StorageBackend | null = null;

  private mergeRaw(raw: string | null, onlyMissing: boolean): void {
    if (typeof raw !== "string" || raw.length === 0) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string") continue;
      if (onlyMissing && this.data.has(key)) continue;
      this.data.set(key, value);
    }
  }

  async attach(backend: StorageBackend, timeoutMs: number): Promise<boolean> {
    try {
      const pending = backend.get(BLOB_KEY);
      if (isThenable(pending)) {
        const timedOut = Symbol("timedOut");
        let timer: ReturnType<typeof setTimeout> | undefined;
        const raced = await Promise.race([
          pending.catch(() => null),
          new Promise<null | typeof timedOut>((resolve) => {
            timer = setTimeout(() => resolve(timedOut), timeoutMs);
          })
        ]).finally(() => {
          if (timer !== undefined) clearTimeout(timer);
        });
        this.backend = backend;
        this.persistent = true;
        if (raced === timedOut) {
          void pending.then(
            (late) => {
              this.mergeRaw(late, true);
              this.flush();
            },
            () => {}
          );
          return true;
        }
        this.mergeRaw(raced, false);
        this.flush();
        return true;
      }
      this.backend = backend;
      this.persistent = true;
      this.mergeRaw(pending, false);
      this.flush();
      return true;
    } catch {
      this.backend = null;
      this.persistent = false;
      return false;
    }
  }

  get(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  set(key: string, value: string): void {
    this.data.set(key, value);
    this.flush();
  }

  remove(key: string): void {
    this.data.delete(key);
    this.flush();
  }

  private flush(): void {
    if (!this.backend) return;
    try {
      const record: Record<string, string> = {};
      for (const [key, value] of this.data) record[key] = value;
      const blob = JSON.stringify(record);
      const result = this.backend.set(BLOB_KEY, blob);
      if (isThenable(result)) void result.catch(() => {});
    } catch {
    }
  }
}

interface LoaderBridge {
  storage?: KeyValueStorage;
}

export async function resolveStorage(
  registry: ModuleRegistry,
  timeoutMs = 5000
): Promise<KeyValueStorage> {
  const g = globalThis as unknown as { nyosu?: LoaderBridge };
  if (g.nyosu?.storage) return g.nyosu.storage;
  const blob = new BlobStorage();
  let backend = findStorageBackend(registry);
  if (!backend) {
    const found = await registry
      .wait(
        (mod) => backendFrom(mod) !== null,
        timeoutMs
      )
      .catch(() => null);
    if (found) backend = backendFrom(found);
  }
  if (backend) await blob.attach(backend, timeoutMs);
  return blob;
}
