import {
  API_VERSION,
  findCycleMembers,
  validateManifest,
  type PluginFactory,
  type PluginInstance,
  type PluginManifest,
  type PluginRegistry
} from "../init/plugins";
import { createLogger } from "../lib/logger";
import { sha256Hex } from "../lib/sha256";
import { decodeUtf8, parseUrlParts, utf8ByteLength } from "../lib/url";

const logger = createLogger("remotes");

export const PLUGIN_INDEX_URL =
  "https://raw.githubusercontent.com/0rnx4/Nyosucord/main/plugins/index.json";

const MAX_REMOTE_PLUGINS = 100;
const MAX_REMOTE_BYTES = 2 * 1024 * 1024;

interface RemoteEntry {
  manifest: PluginManifest;
  url: string;
  /** Optional SHA-256 (hex) of the plugin source; verified before eval. */
  sha256?: string;
}

interface FetchResponse {
  ok?: boolean;
  status?: number;
  url?: string;
  body?: {
    getReader?: () => {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel?: () => Promise<void> | void;
    };
  } | null;
  text(): Promise<string>;
}

type FetchFn = (
  url: string,
  init?: { signal?: unknown; redirect?: string }
) => Promise<FetchResponse>;

function getFetch(): FetchFn | null {
  const g = globalThis as unknown as { fetch?: unknown };
  return typeof g.fetch === "function" ? (g.fetch as FetchFn) : null;
}

async function fetchText(url: string, timeoutMs: number): Promise<string> {
  const fetchFn = getFetch();
  if (!fetchFn) throw new Error("fetch is not available");
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const remaining = (): number => Math.max(0, deadline - Date.now());

  const AbortCtor = (globalThis as { AbortController?: new () => {
    signal: unknown;
    abort(): void;
  } }).AbortController;
  const controller = typeof AbortCtor === "function" ? new AbortCtor() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      try {
        controller?.abort();
      } catch {
      }
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, remaining());
  });
  try {
    const init: { signal?: unknown; redirect?: string } = { redirect: "follow" };
    if (controller) init.signal = controller.signal;
    const response = await Promise.race([fetchFn(url, init), timedOut]);
    if (response.ok === false) throw new Error(`http ${response.status ?? "error"}`);
    if (typeof response.url === "string" && response.url.length > 0) {
      // A redirect must not downgrade plugin code to plaintext.
      const finalUrl = parseUrlParts(response.url);
      if (!finalUrl || finalUrl.relative || finalUrl.protocol !== "https:") {
        throw new Error("remote payload redirected to a non-https url");
      }
    }
    const reader =
      response.body && typeof response.body.getReader === "function"
        ? response.body.getReader()
        : null;
    if (reader) {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), timedOut]);
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_REMOTE_BYTES) {
            try {
              await reader.cancel?.();
            } catch {
            }
            throw new Error("remote payload too large");
          }
          chunks.push(value);
        }
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return decodeUtf8(merged);
    }
    const text = await Promise.race([response.text(), timedOut]);
    if (typeof text !== "string") throw new Error("remote payload is not text");
    // Without a stream the cap can only be checked after the fact; count
    // UTF-8 bytes, not UTF-16 code units.
    if (utf8ByteLength(text) > MAX_REMOTE_BYTES) {
      throw new Error("remote payload too large");
    }
    return text;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function parseEntry(item: unknown): RemoteEntry | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;
  const url = record["url"];
  if (typeof url !== "string") return null;
  const parsedUrl = parseUrlParts(url);
  if (!parsedUrl || parsedUrl.relative) return null;
  if (parsedUrl.protocol !== "https:" || !parsedUrl.hostname) return null;
  if (parsedUrl.username || parsedUrl.password) return null;
  const manifest = (record["manifest"] ?? record) as PluginManifest;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;
  if (typeof manifest.id !== "string" || typeof manifest.version !== "string") return null;
  const sha256 = record["sha256"];
  if (sha256 !== undefined) {
    if (typeof sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(sha256)) return null;
    return { manifest, url, sha256: sha256.toLowerCase() };
  }
  return { manifest, url };
}

export async function fetchRemoteIndex(
  url: string,
  timeoutMs = 10000
): Promise<RemoteEntry[]> {
  try {
    const text = await fetchText(url, timeoutMs);
    const data = JSON.parse(text) as unknown;
    const list = Array.isArray(data)
      ? data
      : data && typeof data === "object"
        ? (data as { plugins?: unknown }).plugins
        : null;
    if (!Array.isArray(list)) return [];
    const entries: RemoteEntry[] = [];
    const seenIds = new Set<string>();
    for (const item of list) {
      const entry = parseEntry(item);
      if (!entry) continue;
      // First entry for an id wins everywhere (cycle check, ordering,
      // registration), so a duplicate cannot make those disagree.
      if (seenIds.has(entry.manifest.id)) {
        logger.warn(`remote plugin rejected: ${entry.manifest.id} (duplicate entry)`);
        continue;
      }
      seenIds.add(entry.manifest.id);
      entries.push(entry);
    }
    return entries;
  } catch (cause) {
    logger.warn("plugin index fetch failed");
    void cause;
    return [];
  }
}

type PluginModuleFn = (
  module: { exports: unknown },
  exports: unknown,
  nyosu: { version: string }
) => void;

export function evaluatePlugin(code: string): PluginFactory | null {
  const holder = globalThis as unknown as { plugin?: unknown };
  let stale: unknown;
  try {
    stale = holder.plugin;
    delete holder.plugin;
    if (holder.plugin !== undefined) stale = holder.plugin;
    else stale = undefined;
  } catch {
    stale = holder.plugin;
  }
  const cleanupGlobal = (): void => {
    try {
      if (holder.plugin !== stale) delete holder.plugin;
    } catch {
      try {
        if (holder.plugin !== stale) holder.plugin = stale;
      } catch {
      }
    }
  };
  try {
    const factory = new Function("module", "exports", "nyosu", code) as unknown as PluginModuleFn;
    const exportsObj: Record<string, unknown> = {};
    const moduleObject: { exports: unknown } = { exports: exportsObj };
    factory(moduleObject, exportsObj, { version: API_VERSION });
    let exported = moduleObject.exports;
    if (
      exported === undefined ||
      (exported === exportsObj && Object.keys(exportsObj).length === 0)
    ) {
      // Only adopt a global export this evaluation actually set; a stale
      // or undeletable pre-existing value is not this plugin's export.
      if (holder.plugin !== undefined && holder.plugin !== stale) {
        exported = holder.plugin;
      }
    }
    cleanupGlobal();
    if (typeof exported === "function") return exported as PluginFactory;
    if (exported && typeof exported === "object") {
      const instance = exported as PluginInstance;
      if (typeof instance.start === "function" && typeof instance.stop === "function") {
        return () => instance;
      }
    }
    return null;
  } catch {
    cleanupGlobal();
    return null;
  }
}

function dependencyIds(entry: RemoteEntry): string[] {
  const deps = entry.manifest.dependencies;
  return deps && typeof deps === "object" && !Array.isArray(deps) ? Object.keys(deps) : [];
}

/** Select up to the cap, keeping each selected plugin's dependency closure. */
function selectWithinCap(entries: RemoteEntry[]): RemoteEntry[] {
  const byId = new Map(entries.map((entry) => [entry.manifest.id, entry]));
  const selected = new Map<string, RemoteEntry>();
  for (const entry of entries) {
    if (selected.has(entry.manifest.id)) continue;
    const closure: RemoteEntry[] = [];
    const seen = new Set<string>();
    const stack = [entry];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (seen.has(current.manifest.id)) continue;
      seen.add(current.manifest.id);
      if (!selected.has(current.manifest.id)) closure.push(current);
      for (const depId of dependencyIds(current)) {
        const dep = byId.get(depId);
        if (dep && !seen.has(depId)) stack.push(dep);
      }
    }
    if (selected.size + closure.length > MAX_REMOTE_PLUGINS) {
      logger.warn(
        `remote plugin rejected: ${entry.manifest.id} (plugin limit ${MAX_REMOTE_PLUGINS})`
      );
      continue;
    }
    for (const item of closure) selected.set(item.manifest.id, item);
  }
  return entries.filter((entry) => selected.has(entry.manifest.id));
}

function orderByDependencies(entries: RemoteEntry[]): RemoteEntry[] {
  const byId = new Map(entries.map((entry) => [entry.manifest.id, entry]));
  const done = new Set<string>();
  const ordered: RemoteEntry[] = [];
  for (const root of entries) {
    if (done.has(root.manifest.id)) continue;
    const stack: { entry: RemoteEntry; deps: string[]; index: number }[] = [];
    const trail = new Set<string>();
    const push = (entry: RemoteEntry): void => {
      trail.add(entry.manifest.id);
      stack.push({ entry, deps: dependencyIds(entry), index: 0 });
    };
    push(root);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      if (frame.index >= frame.deps.length) {
        stack.pop();
        trail.delete(frame.entry.manifest.id);
        if (!done.has(frame.entry.manifest.id)) {
          done.add(frame.entry.manifest.id);
          ordered.push(frame.entry);
        }
        continue;
      }
      const depId = frame.deps[frame.index++]!;
      if (depId === frame.entry.manifest.id || done.has(depId) || trail.has(depId)) continue;
      const dep = byId.get(depId);
      if (dep) push(dep);
    }
  }
  return ordered;
}

export interface RemoteLoadResult {
  registered: PluginManifest[];
}

export async function loadRemotePlugins(options: {
  plugins: PluginRegistry;
  discordVersion: string | null;
  url?: string;
  timeoutMs?: number;
}): Promise<RemoteLoadResult> {
  const registered: PluginManifest[] = [];
  const timeoutMs = options.timeoutMs ?? 10000;
  const fetched = await fetchRemoteIndex(options.url ?? PLUGIN_INDEX_URL, timeoutMs);
  const cycleMembers = findCycleMembers(
    new Map(fetched.map((entry) => [entry.manifest.id, entry.manifest]))
  );
  const acyclic = fetched.filter((entry) => {
    if (cycleMembers.has(entry.manifest.id)) {
      logger.warn(`remote plugin rejected: ${entry.manifest.id} (circular dependency)`);
      return false;
    }
    return true;
  });
  const entries = orderByDependencies(selectWithinCap(acyclic));
  const optimistic = new Map(options.plugins.versions());
  for (const entry of entries) {
    if (!optimistic.has(entry.manifest.id)) optimistic.set(entry.manifest.id, entry.manifest.version);
  }
  for (const entry of entries) {
    try {
      if (options.plugins.has(entry.manifest.id)) continue;
      const optimisticReason = validateManifest(entry.manifest, optimistic, options.discordVersion);
      if (optimisticReason) {
        logger.warn(`remote plugin rejected: ${entry.manifest.id} (${optimisticReason})`);
        continue;
      }
      const reason = validateManifest(
        entry.manifest,
        options.plugins.versions(),
        options.discordVersion
      );
      if (reason) {
        logger.warn(`remote plugin rejected: ${entry.manifest.id} (${reason})`);
        continue;
      }
      const url = entry.url;
      const pinned = entry.sha256;
      const accepted = options.plugins.registerLazy(entry.manifest, async () => {
        const code = await fetchText(url, timeoutMs);
        if (pinned && sha256Hex(code) !== pinned) {
          logger.warn(`remote plugin rejected: ${entry.manifest.id} (sha256 mismatch)`);
          return null;
        }
        return evaluatePlugin(code);
      });
      if (accepted) registered.push(entry.manifest);
    } catch (cause) {
      // One malformed entry must not take down the whole remote load.
      logger.warn(`remote plugin rejected: ${entry.manifest.id} (invalid entry)`);
      void cause;
    }
  }
  return { registered };
}
