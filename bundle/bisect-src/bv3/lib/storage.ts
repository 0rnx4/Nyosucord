import { isUsableModule, type ModuleRegistry } from "./modules";

export interface KeyValueStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  persistent?: boolean;
}

const BLOB_KEY = "nyosucord.store.v1";
const CORRUPT_KEY = `${BLOB_KEY}.corrupt`;

type BackendResult = string | null | Promise<string | null>;

interface StorageBackend {
  get(key: string): BackendResult;
  set(key: string, value: string): unknown;
  remove(key: string): unknown;
}

type AnyFn = (...args: unknown[]) => unknown;

function backendFrom(candidate: unknown): StorageBackend | null {
  if (!isUsableModule(candidate)) return null;
  let getString: unknown;
  let set: unknown;
  let del: unknown;
  let getItem: unknown;
  let setItem: unknown;
  let removeItem: unknown;
  try {
    getString = candidate["getString"];
    set = candidate["set"];
    del = candidate["delete"];
    getItem = candidate["getItem"];
    setItem = candidate["setItem"];
    removeItem = candidate["removeItem"];
  } catch {
    return null;
  }
  // Require the full shape (including removal) so an unrelated module that
  // merely happens to expose getString/set is not mistaken for storage.
  if (typeof getString === "function" && typeof set === "function" && typeof del === "function") {
    return {
      get: (key) => {
        const value = (getString as AnyFn).call(candidate, key);
        return typeof value === "string" ? value : null;
      },
      set: (key, value) => (set as AnyFn).call(candidate, key, value),
      remove: (key) => (del as AnyFn).call(candidate, key)
    };
  }
  if (
    typeof getItem === "function" &&
    typeof setItem === "function" &&
    typeof removeItem === "function"
  ) {
    return {
      get: (key) => (getItem as AnyFn).call(candidate, key) as BackendResult,
      set: (key, value) => (setItem as AnyFn).call(candidate, key, value),
      remove: (key) => (removeItem as AnyFn).call(candidate, key)
    };
  }
  return null;
}

export function findStorageBackends(registry: ModuleRegistry): StorageBackend[] {
  const backends: StorageBackend[] = [];
  const seen = new Set<unknown>();
  for (const mod of registry.all()) {
    for (const candidate of [mod, safeDefault(mod)]) {
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      const backend = backendFrom(candidate);
      if (backend) backends.push(backend);
    }
  }
  return backends;
}

function safeDefault(mod: Record<string, unknown>): unknown {
  try {
    return mod["default"];
  } catch {
    return null;
  }
}

export function findStorageBackend(registry: ModuleRegistry): StorageBackend | null {
  return findStorageBackends(registry)[0] ?? null;
}

function isThenable(value: unknown): value is Promise<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export class BlobStorage implements KeyValueStorage {
  persistent = false;
  private data = new Map<string, string>();
  private tombstones = new Set<string>();
  private backend: StorageBackend | null = null;
  private writeInFlight: Promise<void> | null = null;
  private writeDirty = false;

  /** Returns false when the stored blob is corrupt and must not be overwritten. */
  private mergeRaw(raw: unknown): boolean {
    if (raw === null || raw === undefined) return true;
    if (typeof raw !== "string") return false;
    if (raw.length === 0) return true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return false;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "string") continue;
      // Writes/removals made before attach are newer than the stored blob.
      if (this.data.has(key) || this.tombstones.has(key)) continue;
      this.data.set(key, value);
    }
    return true;
  }

  private adopt(backend: StorageBackend, raw: unknown): boolean {
    if (!this.mergeRaw(raw)) {
      // Preserve the corrupt blob for recovery instead of destroying it.
      try {
        const quarantined = backend.set(CORRUPT_KEY, typeof raw === "string" ? raw : String(raw));
        if (isThenable(quarantined)) void quarantined.catch(() => {});
      } catch {
        return false;
      }
    }
    this.backend = backend;
    this.persistent = true;
    this.tombstones.clear();
    this.flush();
    return true;
  }

  async attach(backend: StorageBackend, timeoutMs: number): Promise<boolean> {
    let pending: BackendResult;
    try {
      pending = backend.get(BLOB_KEY);
    } catch {
      return false;
    }
    if (!isThenable(pending)) {
      try {
        return this.adopt(backend, pending);
      } catch {
        this.backend = null;
        this.persistent = false;
        return false;
      }
    }
    const timedOut = Symbol("timedOut");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raced = await Promise.race([
      Promise.resolve(pending).then(
        (value) => ({ ok: true as const, value }),
        () => ({ ok: false as const, value: null })
      ),
      new Promise<typeof timedOut>((resolve) => {
        timer = setTimeout(() => resolve(timedOut), Math.max(0, timeoutMs));
      })
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    if (raced === timedOut) {
      // Do not write anything until the stored blob has actually been
      // read; flushing early would overwrite settings we have not seen.
      void Promise.resolve(pending).then(
        (late) => {
          if (!this.backend) this.adopt(backend, late);
        },
        () => {}
      );
      return false;
    }
    if (!raced.ok) return false;
    try {
      return this.adopt(backend, raced.value);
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
    this.tombstones.delete(key);
    this.flush();
  }

  remove(key: string): void {
    this.data.delete(key);
    if (!this.backend) this.tombstones.add(key);
    this.flush();
  }

  private flush(): void {
    if (!this.backend) return;
    if (this.writeInFlight) {
      // Coalesce: one follow-up write of the latest blob, never a queue
      // of stale snapshots that could land out of order.
      this.writeDirty = true;
      return;
    }
    const record: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [key, value] of this.data) record[key] = value;
    let result: unknown;
    try {
      result = this.backend.set(BLOB_KEY, JSON.stringify(record));
    } catch {
      this.persistent = false;
      return;
    }
    if (isThenable(result)) {
      this.writeInFlight = Promise.resolve(result).then(
        () => {
          this.persistent = true;
        },
        () => {
          this.persistent = false;
        }
      ).then(() => {
        this.writeInFlight = null;
        if (this.writeDirty) {
          this.writeDirty = false;
          this.flush();
        }
      });
    } else {
      this.persistent = true;
    }
  }
}

interface LoaderBridge {
  storage?: unknown;
}

function isKeyValueStorage(value: unknown): value is KeyValueStorage {
  if (!value || (typeof value !== "object" && typeof value !== "function")) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["get"] === "function" &&
    typeof record["set"] === "function" &&
    typeof record["remove"] === "function"
  );
}

export async function resolveStorage(
  registry: ModuleRegistry,
  timeoutMs = 5000
): Promise<KeyValueStorage> {
  try {
    const g = globalThis as unknown as { nyosu?: LoaderBridge };
    if (isKeyValueStorage(g.nyosu?.storage)) return g.nyosu.storage;
  } catch {
  }
  const blob = new BlobStorage();
  let backends = findStorageBackends(registry);
  if (backends.length === 0) {
    const found = await registry
      .wait(
        (mod) => backendFrom(mod) !== null || backendFrom(safeDefault(mod)) !== null,
        timeoutMs
      )
      .catch(() => null);
    if (found) {
      const direct = backendFrom(found);
      const viaDefault = backendFrom(safeDefault(found));
      backends = [direct, viaDefault].filter(
        (backend): backend is StorageBackend => backend !== null
      );
      // The waited-for module may not be the only candidate by now.
      for (const backend of findStorageBackends(registry)) {
        if (!backends.includes(backend)) backends.push(backend);
      }
    }
  }
  for (const backend of backends) {
    if (await blob.attach(backend, timeoutMs)) break;
  }
  return blob;
}
