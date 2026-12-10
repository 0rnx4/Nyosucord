import type { Logger } from "../lib/logger";
import type { ModuleRegistry } from "../lib/modules";
import type { PatchSet } from "../lib/patcher";
import type { KeyValueStorage } from "../lib/storage";

export const API_VERSION = "1.0.0";

export type PluginSettingType = "boolean" | "string" | "number" | "select";

export interface PluginSettingOption {
  value: string;
  label: string;
}

export interface PluginSettingDeclaration {
  key: string;
  type: PluginSettingType;
  label: string;
  description?: string;
  default?: boolean | string | number;
  options?: PluginSettingOption[];
}

export type PluginSettingValue = boolean | string | number;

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
  settings?: PluginSettingDeclaration[];
}

export interface PluginSettingsAccessor {
  get(key: string): PluginSettingValue | undefined;
  set(key: string, value: PluginSettingValue): void;
}

export interface PluginContext {
  logger: Logger;
  storage: KeyValueStorage;
  patches: PatchSet;
  modules: ModuleRegistry;
  api: string;
  settings: PluginSettingsAccessor;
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

export function parseVersion(raw: string): Semver | null {
  if (typeof raw !== "string") return null;
  const strict = parseSemver(raw);
  if (strict) return strict;
  const trimmed = raw.trim();
  const pair = /^(\d+)\.(\d+)$/.exec(trimmed);
  if (pair) return { major: Number(pair[1]), minor: Number(pair[2]), patch: 0 };
  return null;
}

function withTimeout<T>(run: () => Promise<T> | T, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    Promise.resolve()
      .then(run)
      .then(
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

const START_TIMEOUT_MS = 15000;
const STOP_TIMEOUT_MS = 10000;

export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (!v) return false;
  const trimmed = range.trim();
  if (trimmed.startsWith("^")) {
    const base = parseVersion(trimmed.slice(1));
    if (!base) return false;
    if (compare(v, base) < 0) return false;
    if (base.major > 0) return v.major === base.major;
    if (base.minor > 0) return v.major === 0 && v.minor === base.minor;
    return compare(v, base) === 0;
  }
  if (trimmed.startsWith(">=")) {
    const base = parseVersion(trimmed.slice(2));
    if (!base) return false;
    return compare(v, base) >= 0;
  }
  const exact = parseVersion(trimmed);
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

const SETTING_TYPES: ReadonlySet<string> = new Set(["boolean", "string", "number", "select"]);

export function validateSettingDeclarations(manifest: PluginManifest): string | null {
  if (manifest.settings === undefined) return null;
  if (!Array.isArray(manifest.settings)) return "settings must be an array";
  const keys = new Set<string>();
  for (const declaration of manifest.settings) {
    if (!declaration || typeof declaration !== "object") return "invalid setting declaration";
    if (typeof declaration.key !== "string" || !declaration.key) return "setting missing key";
    if (keys.has(declaration.key)) return `duplicate setting key: ${declaration.key}`;
    keys.add(declaration.key);
    if (!SETTING_TYPES.has(declaration.type)) return `invalid setting type: ${declaration.key}`;
    if (typeof declaration.label !== "string" || !declaration.label) {
      return `setting missing label: ${declaration.key}`;
    }
    if (declaration.type === "select") {
      if (!Array.isArray(declaration.options) || declaration.options.length === 0) {
        return `select setting needs options: ${declaration.key}`;
      }
      for (const option of declaration.options) {
        if (!option || typeof option.value !== "string" || typeof option.label !== "string") {
          return `invalid select option: ${declaration.key}`;
        }
      }
      if (
        declaration.default !== undefined &&
        !declaration.options.some((option) => option.value === declaration.default)
      ) {
        return `select default not in options: ${declaration.key}`;
      }
    }
    if (declaration.default !== undefined) {
      const kind = typeof declaration.default;
      if (declaration.type === "boolean" && kind !== "boolean") {
        return `setting default type mismatch: ${declaration.key}`;
      }
      if (declaration.type === "number" && (kind !== "number" || !Number.isFinite(declaration.default))) {
        return `setting default type mismatch: ${declaration.key}`;
      }
      if ((declaration.type === "string" || declaration.type === "select") && kind !== "string") {
        return `setting default type mismatch: ${declaration.key}`;
      }
    }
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
  const settingProblem = validateSettingDeclarations(manifest);
  if (settingProblem) return settingProblem;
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

export function findCycleMembers(manifests: Map<string, PluginManifest>): Set<string> {
  const state = new Map<string, number>();
  const members = new Set<string>();
  const stack: string[] = [];
  const visit = (id: string): void => {
    state.set(id, 1);
    stack.push(id);
    const manifest = manifests.get(id);
    for (const depId of Object.keys(manifest?.dependencies ?? {})) {
      if (depId === id || !manifests.has(depId)) continue;
      const depState = state.get(depId) ?? 0;
      if (depState === 0) {
        visit(depId);
      } else if (depState === 1) {
        const start = stack.indexOf(depId);
        for (let i = start; i < stack.length; i++) members.add(stack[i] as string);
      }
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const id of manifests.keys()) {
    if ((state.get(id) ?? 0) === 0) visit(id);
  }
  return members;
}

function sortByDependencies(manifests: PluginManifest[]): PluginManifest[] {
  const byId = new Map(manifests.map((m) => [m.id, m]));
  const done = new Set<string>();
  const ordered: PluginManifest[] = [];
  const visit = (manifest: PluginManifest, trail: Set<string>): void => {
    if (done.has(manifest.id) || trail.has(manifest.id)) return;
    trail.add(manifest.id);
    for (const depId of Object.keys(manifest.dependencies ?? {})) {
      const dep = depId === manifest.id ? undefined : byId.get(depId);
      if (dep) visit(dep, trail);
    }
    trail.delete(manifest.id);
    done.add(manifest.id);
    ordered.push(manifest);
  };
  for (const manifest of manifests) visit(manifest, new Set<string>());
  return ordered;
}

export type PluginFactoryLoader = () => Promise<PluginFactory | null>;

export class PluginRegistry {
  private manifests = new Map<string, PluginManifest>();
  private factories = new Map<string, PluginFactory>();
  private lazyLoaders = new Map<string, PluginFactoryLoader>();
  private lazyPending = new Map<string, Promise<PluginFactory | null>>();
  private running = new Map<string, { instance: PluginInstance; ctx: PluginContext }>();
  private starting = new Map<string, Promise<boolean>>();

  register(manifest: PluginManifest, factory: PluginFactory): void {
    this.manifests.set(manifest.id, manifest);
    this.factories.set(manifest.id, factory);
    this.lazyLoaders.delete(manifest.id);
    this.lazyPending.delete(manifest.id);
  }

  registerLazy(manifest: PluginManifest, loader: PluginFactoryLoader): void {
    this.manifests.set(manifest.id, manifest);
    if (!this.factories.has(manifest.id)) this.lazyLoaders.set(manifest.id, loader);
  }

  private async resolveFactory(id: string): Promise<PluginFactory | null> {
    const direct = this.factories.get(id);
    if (direct) return direct;
    const loader = this.lazyLoaders.get(id);
    if (!loader) return null;
    let pending = this.lazyPending.get(id);
    if (!pending) {
      pending = loader().catch(() => null);
      this.lazyPending.set(id, pending);
    }
    const factory = await pending;
    if (factory) {
      this.factories.set(id, factory);
      this.lazyLoaders.delete(id);
      this.lazyPending.delete(id);
    } else if (this.lazyPending.get(id) === pending) {
      this.lazyPending.delete(id);
    }
    return factory;
  }

  has(id: string): boolean {
    return this.manifests.has(id);
  }

  list(): PluginManifest[] {
    return [...this.manifests.values()];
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
    for (const id of findCycleMembers(surviving)) {
      rejected.set(id, "circular dependency");
      surviving.delete(id);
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
      loaded: sortByDependencies([...surviving.values()]),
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
    if (!manifest) return Promise.resolve(false);
    if (!this.factories.has(id) && !this.lazyLoaders.has(id)) return Promise.resolve(false);
    const task = (async (): Promise<boolean> => {
      let ctx: PluginContext | null = null;
      let instance: PluginInstance | null = null;
      try {
        const factory = await this.resolveFactory(id);
        if (!factory) throw new Error(`plugin code could not be loaded: ${id}`);
        const createdCtx = makeContext(manifest);
        const created = factory();
        ctx = createdCtx;
        instance = created;
        await withTimeout(
          () => created.start(createdCtx),
          START_TIMEOUT_MS,
          `plugin start timed out: ${id}`
        );
        this.running.set(id, { instance: created, ctx: createdCtx });
        return true;
      } catch (cause) {
        if (instance) {
          try {
            await withTimeout(
              () => (instance as PluginInstance).stop(),
              STOP_TIMEOUT_MS,
              `plugin stop timed out: ${id}`
            );
          } catch {
          }
        }
        if (ctx) ctx.patches.revertAll();
        throw cause;
      }
    })();
    this.starting.set(id, task);
    const clear = (): void => {
      if (this.starting.get(id) === task) this.starting.delete(id);
    };
    void task.then(clear, clear);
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
      await withTimeout(
        () => entry.instance.stop(),
        STOP_TIMEOUT_MS,
        `plugin stop timed out: ${id}`
      );
    } catch {
    } finally {
      entry.ctx.patches.revertAll();
    }
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }
}
