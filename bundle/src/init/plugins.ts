import type { Logger } from "../lib/logger";
import type { PatchSet } from "../lib/patcher";
import type { KeyValueStorage } from "../lib/storage";

export const API_VERSION = "1.0.0";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  spec: number;
  main: string;
  dependencies?: Record<string, string>;
  requires?: {
    api?: string;
    discord?: string;
  };
}

export interface PluginContext {
  logger: Logger;
  storage: KeyValueStorage;
  patches: PatchSet;
}

export interface PluginInstance {
  start(ctx: PluginContext): void | Promise<void>;
  stop(): void | Promise<void>;
}

export type PluginFactory = () => PluginInstance;

export interface RejectedPlugin {
  id: string;
  reason: string;
}

export interface LoadResult {
  loaded: PluginManifest[];
  rejected: RejectedPlugin[];
}

interface Semver {
  major: number;
  minor: number;
  patch: number;
}

export function parseSemver(raw: string): Semver | null {
  if (typeof raw !== "string") return null;
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3])
  };
}

function compare(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function satisfies(version: string, range: string): boolean {
  const v = parseSemver(version);
  if (!v) return false;
  const trimmed = range.trim();
  if (trimmed.startsWith("^")) {
    const base = parseSemver(trimmed.slice(1));
    if (!base) return false;
    if (compare(v, base) < 0) return false;
    if (base.major > 0) return v.major === base.major;
    if (base.minor > 0) return v.major === 0 && v.minor === base.minor;
    return compare(v, base) === 0;
  }
  if (trimmed.startsWith(">=")) {
    const base = parseSemver(trimmed.slice(2));
    if (!base) return false;
    return compare(v, base) >= 0;
  }
  const exact = parseSemver(trimmed);
  if (!exact) return false;
  return compare(v, exact) === 0;
}

function dependencyFailure(
  manifest: PluginManifest,
  available: ReadonlyMap<string, string>
): string | null {
  for (const [depId, range] of Object.entries(manifest.dependencies ?? {})) {
    const depVersion = depId === manifest.id ? manifest.version : available.get(depId);
    if (!depVersion) return `missing dependency: ${depId}`;
    if (!satisfies(depVersion, range)) return `dependency not satisfied: ${depId}@${range}`;
  }
  return null;
}

export function validateManifest(
  manifest: PluginManifest,
  available: ReadonlyMap<string, string>,
  discordVersion: string | null
): string | null {
  if (!manifest.id || typeof manifest.id !== "string") return "missing id";
  if (!parseSemver(manifest.version)) return "invalid version";
  if (manifest.spec !== 3 && manifest.spec !== 4) return "unsupported spec";
  if (manifest.spec === 4) {
    if (!manifest.requires?.api) return "spec 4 requires an api dependency declaration";
    if (!satisfies(API_VERSION, manifest.requires.api)) return "api version not satisfied";
    if (manifest.requires.discord && discordVersion) {
      if (!satisfies(discordVersion, manifest.requires.discord)) {
        return "discord version not satisfied";
      }
    }
  }
  return dependencyFailure(manifest, available);
}

export class PluginRegistry {
  private manifests = new Map<string, PluginManifest>();
  private factories = new Map<string, PluginFactory>();
  private running = new Map<string, { instance: PluginInstance; ctx: PluginContext }>();
  private starting = new Map<string, Promise<boolean>>();

  register(manifest: PluginManifest, factory: PluginFactory): void {
    this.manifests.set(manifest.id, manifest);
    this.factories.set(manifest.id, factory);
  }

  versions(): ReadonlyMap<string, string> {
    const map = new Map<string, string>();
    for (const [id, manifest] of this.manifests) map.set(id, manifest.version);
    return map;
  }

  plan(discordVersion: string | null): LoadResult {
    const rejected = new Map<string, string>();
    const available = this.versions();
    const surviving = new Map<string, PluginManifest>();
    for (const manifest of this.manifests.values()) {
      const reason = validateManifest(manifest, available, discordVersion);
      if (reason) rejected.set(manifest.id, reason);
      else surviving.set(manifest.id, manifest);
    }
    let changed = true;
    while (changed) {
      changed = false;
      const survivingVersions = new Map<string, string>();
      for (const [id, manifest] of surviving) survivingVersions.set(id, manifest.version);
      for (const manifest of [...surviving.values()]) {
        const reason = dependencyFailure(manifest, survivingVersions);
        if (reason) {
          rejected.set(manifest.id, reason);
          surviving.delete(manifest.id);
          changed = true;
        }
      }
    }
    return {
      loaded: [...surviving.values()],
      rejected: [...rejected.entries()].map(([id, reason]) => ({ id, reason }))
    };
  }

  startOne(
    id: string,
    makeContext: (manifest: PluginManifest) => PluginContext
  ): Promise<boolean> {
    if (this.running.has(id)) return Promise.resolve(false);
    const pending = this.starting.get(id);
    if (pending) return pending;
    const manifest = this.manifests.get(id);
    const factory = this.factories.get(id);
    if (!manifest || !factory) return Promise.resolve(false);
    const task = (async (): Promise<boolean> => {
      const ctx = makeContext(manifest);
      try {
        const instance = factory();
        await instance.start(ctx);
        this.running.set(id, { instance, ctx });
        return true;
      } catch (cause) {
        ctx.patches.revertAll();
        throw cause;
      } finally {
        this.starting.delete(id);
      }
    })();
    this.starting.set(id, task);
    return task;
  }

  async stopOne(id: string): Promise<void> {
    const pending = this.starting.get(id);
    if (pending) {
      try {
        await pending;
      } catch {
      }
    }
    const entry = this.running.get(id);
    if (!entry) return;
    this.running.delete(id);
    try {
      await entry.instance.stop();
    } finally {
      entry.ctx.patches.revertAll();
    }
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.running.keys()].reverse()) {
      await this.stopOne(id);
    }
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }
}
