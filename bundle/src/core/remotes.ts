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

const logger = createLogger("remotes");

export const PLUGIN_INDEX_URL =
  "https://raw.githubusercontent.com/0rnx4/Nyosucord/main/plugins/index.json";

interface RemoteEntry {
  manifest: PluginManifest;
  url: string;
}

type FetchFn = (url: string) => Promise<{
  ok?: boolean;
  status?: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}>;

function getFetch(): FetchFn | null {
  const g = globalThis as unknown as { fetch?: unknown };
  return typeof g.fetch === "function" ? (g.fetch as FetchFn) : null;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause: unknown) => {
        clearTimeout(timer);
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    );
  });
}

const MAX_REMOTE_BYTES = 2 * 1024 * 1024;

async function fetchText(url: string, timeoutMs: number): Promise<string> {
  const fetchFn = getFetch();
  if (!fetchFn) throw new Error("fetch is not available");
  const response = await withTimeout(fetchFn(url), timeoutMs);
  if (response.ok === false) throw new Error(`http ${response.status ?? "error"}`);
  const text = await withTimeout(response.text(), timeoutMs);
  if (text.length > MAX_REMOTE_BYTES) throw new Error("remote payload too large");
  return text;
}

function parseEntry(item: unknown): RemoteEntry | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  const url = record["url"];
  if (typeof url !== "string" || !url.startsWith("https://")) return null;
  const manifest = (record["manifest"] ?? record) as PluginManifest;
  if (!manifest || typeof manifest !== "object") return null;
  if (typeof manifest.id !== "string" || typeof manifest.version !== "string") return null;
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
      : (data as { plugins?: unknown } | null)?.plugins;
    if (!Array.isArray(list)) return [];
    const entries: RemoteEntry[] = [];
    for (const item of list) {
      const entry = parseEntry(item);
      if (entry) entries.push(entry);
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
  try {
    delete holder.plugin;
  } catch {
  }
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
      if (holder.plugin !== undefined) {
        exported = holder.plugin;
        delete holder.plugin;
      }
    }
    if (typeof exported === "function") return exported as PluginFactory;
    if (exported && typeof exported === "object") {
      const instance = exported as PluginInstance;
      if (typeof instance.start === "function" && typeof instance.stop === "function") {
        return () => instance;
      }
    }
    return null;
  } catch {
    try {
      delete holder.plugin;
    } catch {
    }
    return null;
  }
}

function orderByDependencies(entries: RemoteEntry[]): RemoteEntry[] {
  const byId = new Map(entries.map((entry) => [entry.manifest.id, entry]));
  const done = new Set<string>();
  const ordered: RemoteEntry[] = [];
  const visit = (entry: RemoteEntry, trail: Set<string>): void => {
    if (done.has(entry.manifest.id) || trail.has(entry.manifest.id)) return;
    trail.add(entry.manifest.id);
    for (const depId of Object.keys(entry.manifest.dependencies ?? {})) {
      const dep = depId === entry.manifest.id ? undefined : byId.get(depId);
      if (dep) visit(dep, trail);
    }
    trail.delete(entry.manifest.id);
    done.add(entry.manifest.id);
    ordered.push(entry);
  };
  for (const entry of entries) visit(entry, new Set<string>());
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
  const entries = orderByDependencies(acyclic.slice(0, 100));
  const optimistic = new Map(options.plugins.versions());
  for (const entry of entries) {
    if (!optimistic.has(entry.manifest.id)) optimistic.set(entry.manifest.id, entry.manifest.version);
  }
  for (const entry of entries) {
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
    options.plugins.registerLazy(entry.manifest, async () => {
      const code = await fetchText(url, timeoutMs);
      return evaluatePlugin(code);
    });
    registered.push(entry.manifest);
  }
  return { registered };
}
