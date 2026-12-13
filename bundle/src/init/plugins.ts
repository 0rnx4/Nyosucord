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

function toSemver(parts: (string | undefined)[]): Semver | null {
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((n) => !Number.isSafeInteger(n) || n < 0)) return null;
  return { major: numbers[0]!, minor: numbers[1]!, patch: numbers[2] ?? 0 };
}

export function parseSemver(raw: string): Semver | null {
  if (typeof raw !== "string") return null;
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (!match) return null;
  return toSemver([match[1], match[2], match[3]]);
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
  if (pair) return toSemver([pair[1], pair[2], "0"]);
  const single = /^(\d+)$/.exec(trimmed);
  if (single) return toSemver([single[1], "0", "0"]);
  return null;
}

class TimeoutError extends Error {}

function raceTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(message)), timeoutMs);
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

const START_TIMEOUT_MS = 15000;
const STOP_TIMEOUT_MS = 10000;

function satisfiesOne(v: Semver, range: string): boolean {
  const trimmed = range.trim();
  if (trimmed === "*" || trimmed === "x" || trimmed === "X") return true;
  if (trimmed.startsWith("^")) {
    const base = parseVersion(trimmed.slice(1));
    if (!base) return false;
    if (compare(v, base) < 0) return false;
    if (base.major > 0) return v.major === base.major;
    if (base.minor > 0) return v.major === 0 && v.minor === base.minor;
    return compare(v, base) === 0;
  }
  if (trimmed.startsWith("~")) {
    const base = parseVersion(trimmed.slice(1));
    if (!base) return false;
    return compare(v, base) >= 0 && v.major === base.major && v.minor === base.minor;
  }
  for (const op of [">=", "<=", ">", "<", "="] as const) {
    if (trimmed.startsWith(op)) {
      const base = parseVersion(trimmed.slice(op.length));
      if (!base) return false;
      const cmp = compare(v, base);
      if (op === ">=") return cmp >= 0;
      if (op === "<=") return cmp <= 0;
      if (op === ">") return cmp > 0;
      if (op === "<") return cmp < 0;
      return cmp === 0;
    }
  }
  const exact = parseVersion(trimmed);
  if (!exact) return false;
  return compare(v, exact) === 0;
}

export function satisfies(version: string, range: string): boolean {
  if (typeof version !== "string" || typeof range !== "string") return false;
  const v = parseVersion(version);
  if (!v) return false;
  const parts = range.trim().split(/\s+/).filter((part) => part.length > 0);
  if (parts.length === 0) return false;
  // Merge a bare operator with the following version (">= 1.0.0").
  const merged: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (/^(>=|<=|>|<|=|\^|~)$/.test(part) && i + 1 < parts.length) {
      merged.push(part + parts[++i]);
    } else {
      merged.push(part);
    }
  }
  return merged.every((part) => satisfiesOne(v, part));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export const PLUGIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/;
export const SETTING_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function dependencyFailure(
  manifest: PluginManifest,
  available: ReadonlyMap<string, string>
): string | null {
  if (manifest.dependencies !== undefined && !isPlainRecord(manifest.dependencies)) {
    return "dependencies must be an object";
  }
  for (const [depId, range] of Object.entries(manifest.dependencies ?? {})) {
    if (depId === manifest.id) return "circular dependency: self";
    if (typeof range !== "string" || range.length === 0) {
      return `invalid dependency range: ${depId}`;
    }
    const depVersion = available.get(depId);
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
    if (typeof declaration.key !== "string" || !SETTING_KEY_PATTERN.test(declaration.key)) {
      return `invalid setting key: ${String(declaration.key)}`;
    }
    if (keys.has(declaration.key)) return `duplicate setting key: ${declaration.key}`;
    keys.add(declaration.key);
    if (!SETTING_TYPES.has(declaration.type)) return `invalid setting type: ${declaration.key}`;
    if (typeof declaration.label !== "string" || !declaration.label) {
      return `setting missing label: ${declaration.key}`;
    }
    if (declaration.description !== undefined && typeof declaration.description !== "string") {
      return `invalid setting description: ${declaration.key}`;
    }
    if (declaration.type === "select") {
      if (!Array.isArray(declaration.options) || declaration.options.length === 0) {
        return `select setting needs options: ${declaration.key}`;
      }
      const values = new Set<string>();
      for (const option of declaration.options) {
        if (!option || typeof option.value !== "string" || typeof option.label !== "string") {
          return `invalid select option: ${declaration.key}`;
        }
        if (values.has(option.value)) {
          return `duplicate select option: ${declaration.key}`;
        }
        values.add(option.value);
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
  if (!manifest || typeof manifest !== "object") return "invalid manifest";
  if (typeof manifest.id !== "string" || !PLUGIN_ID_PATTERN.test(manifest.id)) {
    return "invalid id";
  }
  if (typeof manifest.name !== "string" || !manifest.name) return "missing name";
  if (typeof manifest.main !== "string" || !manifest.main) return "missing main";
  if (!parseSemver(manifest.version)) return "invalid version";
  if (manifest.spec !== 3 && manifest.spec !== 4) return "unsupported spec";
  const settingProblem = validateSettingDeclarations(manifest);
  if (settingProblem) return settingProblem;
  if (manifest.requires !== undefined && !isPlainRecord(manifest.requires)) {
    return "requires must be an object";
  }
  if (
    manifest.requires?.api !== undefined &&
    (typeof manifest.requires.api !== "string" || !manifest.requires.api)
  ) {
    return "invalid api requirement";
  }
  if (
    manifest.requires?.discord !== undefined &&
    (typeof manifest.requires.discord !== "string" || !manifest.requires.discord)
  ) {
    return "invalid discord requirement";
  }
  if (manifest.spec === 4) {
    if (!manifest.requires?.api) return "spec 4 requires an api dependency declaration";
    if (!satisfies(API_VERSION, manifest.requires.api)) return "api version not satisfied";
    // Unknown Discord version stays fail-open by design: the loader does
    // not always know it, and runtime detection is preferred over
    // rejecting every plugin on a new Discord build.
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
  for (const root of manifests.keys()) {
    if ((state.get(root) ?? 0) !== 0) continue;
    // Iterative DFS: deep dependency chains must not overflow the stack.
    const stack: { id: string; deps: string[]; index: number }[] = [];
    const path: string[] = [];
    const push = (id: string): void => {
      state.set(id, 1);
      path.push(id);
      const manifest = manifests.get(id);
      const deps =
        manifest && isPlainRecord(manifest.dependencies)
          ? Object.keys(manifest.dependencies)
          : [];
      stack.push({ id, deps, index: 0 });
    };
    push(root);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      if (frame.index >= frame.deps.length) {
        stack.pop();
        path.pop();
        state.set(frame.id, 2);
        continue;
      }
      const depId = frame.deps[frame.index++]!;
      if (depId === frame.id) {
        members.add(frame.id);
        continue;
      }
      if (!manifests.has(depId)) continue;
      const depState = state.get(depId) ?? 0;
      if (depState === 0) {
        push(depId);
      } else if (depState === 1) {
        const start = path.indexOf(depId);
        for (let i = Math.max(0, start); i < path.length; i++) members.add(path[i]!);
      }
    }
  }
  return members;
}

function sortByDependencies(manifests: PluginManifest[]): PluginManifest[] {
  const byId = new Map(manifests.map((m) => [m.id, m]));
  const done = new Set<string>();
  const ordered: PluginManifest[] = [];
  for (const root of manifests) {
    if (done.has(root.id)) continue;
    const stack: { manifest: PluginManifest; deps: string[]; index: number }[] = [];
    const trail = new Set<string>();
    const push = (manifest: PluginManifest): void => {
      trail.add(manifest.id);
      const deps = isPlainRecord(manifest.dependencies)
        ? Object.keys(manifest.dependencies)
        : [];
      stack.push({ manifest, deps, index: 0 });
    };
    push(root);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      if (frame.index >= frame.deps.length) {
        stack.pop();
        trail.delete(frame.manifest.id);
        if (!done.has(frame.manifest.id)) {
          done.add(frame.manifest.id);
          ordered.push(frame.manifest);
        }
        continue;
      }
      const depId = frame.deps[frame.index++]!;
      if (depId === frame.manifest.id || done.has(depId) || trail.has(depId)) continue;
      const dep = byId.get(depId);
      if (dep) push(dep);
    }
  }
  return ordered;
}

export type PluginFactoryLoader = () => Promise<PluginFactory | null>;

export class PluginRegistry {
  private manifests = new Map<string, PluginManifest>();
  private factories = new Map<string, PluginFactory>();
  private lazyLoaders = new Map<string, PluginFactoryLoader>();
  private lazyPending = new Map<string, Promise<PluginFactory | null>>();
  private generations = new Map<string, number>();
  private running = new Map<string, { instance: PluginInstance; ctx: PluginContext }>();
  private starting = new Map<string, Promise<boolean>>();
  private stopping = new Map<string, Promise<void>>();

  private bumpGeneration(id: string): number {
    const next = (this.generations.get(id) ?? 0) + 1;
    this.generations.set(id, next);
    return next;
  }

  register(manifest: PluginManifest, factory: PluginFactory): boolean {
    if (!manifest || typeof manifest.id !== "string") return false;
    if (this.running.has(manifest.id) || this.starting.has(manifest.id)) return false;
    this.bumpGeneration(manifest.id);
    this.manifests.set(manifest.id, manifest);
    this.factories.set(manifest.id, factory);
    this.lazyLoaders.delete(manifest.id);
    this.lazyPending.delete(manifest.id);
    return true;
  }

  registerLazy(manifest: PluginManifest, loader: PluginFactoryLoader): boolean {
    if (!manifest || typeof manifest.id !== "string") return false;
    if (this.running.has(manifest.id) || this.starting.has(manifest.id)) return false;
    if (this.manifests.has(manifest.id)) return false;
    this.bumpGeneration(manifest.id);
    this.manifests.set(manifest.id, manifest);
    this.lazyLoaders.set(manifest.id, loader);
    return true;
  }

  private async resolveFactory(id: string): Promise<PluginFactory | null> {
    const direct = this.factories.get(id);
    if (direct) return direct;
    const loader = this.lazyLoaders.get(id);
    if (!loader) return null;
    const generation = this.generations.get(id) ?? 0;
    let pending = this.lazyPending.get(id);
    if (!pending) {
      pending = Promise.resolve()
        .then(loader)
        .catch(() => null);
      this.lazyPending.set(id, pending);
    }
    const factory = await pending;
    // A re-registration during the load supersedes this result; never let
    // a stale loader overwrite the newer factory/manifest pairing.
    if ((this.generations.get(id) ?? 0) !== generation) {
      return this.factories.get(id) ?? null;
    }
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

  get(id: string): PluginManifest | null {
    return this.manifests.get(id) ?? null;
  }

  list(): PluginManifest[] {
    return [...this.manifests.values()];
  }

  versions(): ReadonlyMap<string, string> {
    const map = new Map<string, string>();
    for (const [id, manifest] of this.manifests) map.set(id, manifest.version);
    return map;
  }

  /** Transitive dependencies of `id`, dependencies first, excluding `id`. */
  dependencyOrder(id: string): string[] {
    const manifests: PluginManifest[] = [];
    const seen = new Set<string>([id]);
    const queue = [id];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const manifest = this.manifests.get(current);
      if (!manifest) continue;
      manifests.push(manifest);
      if (isPlainRecord(manifest.dependencies)) {
        for (const depId of Object.keys(manifest.dependencies)) {
          if (!seen.has(depId)) {
            seen.add(depId);
            queue.push(depId);
          }
        }
      }
    }
    return sortByDependencies(manifests)
      .map((manifest) => manifest.id)
      .filter((depId) => depId !== id);
  }

  missingRunningDependencies(id: string): string[] {
    const manifest = this.manifests.get(id);
    if (!manifest || !isPlainRecord(manifest.dependencies)) return [];
    return Object.keys(manifest.dependencies).filter(
      (depId) => depId !== id && !this.running.has(depId)
    );
  }

  plan(discordVersion: string | null): LoadResult {
    const rejected = new Map<string, string>();
    const available = this.versions();
    const surviving = new Map<string, PluginManifest>();
    for (const manifest of this.manifests.values()) {
      let reason: string | null;
      try {
        reason = validateManifest(manifest, available, discordVersion);
      } catch {
        reason = "invalid manifest";
      }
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
    if (this.running.has(id)) return Promise.resolve(true);
    const pending = this.starting.get(id);
    if (pending) return pending;
    const manifest = this.manifests.get(id);
    if (!manifest) return Promise.resolve(false);
    if (!this.factories.has(id) && !this.lazyLoaders.has(id)) return Promise.resolve(false);
    const task = (async (): Promise<boolean> => {
      const stopping = this.stopping.get(id);
      if (stopping) {
        try {
          await stopping;
        } catch {
        }
      }
      if (this.running.has(id)) return true;
      let ctx: PluginContext | null = null;
      let instance: PluginInstance | null = null;
      let startPromise: Promise<void> | null = null;
      try {
        const factory = await this.resolveFactory(id);
        if (!factory) throw new Error(`plugin code could not be loaded: ${id}`);
        const createdCtx = makeContext(manifest);
        const created = factory();
        if (
          !created ||
          typeof created.start !== "function" ||
          typeof created.stop !== "function"
        ) {
          throw new Error(`plugin factory returned an invalid instance: ${id}`);
        }
        ctx = createdCtx;
        instance = created;
        startPromise = Promise.resolve().then(() => created.start(createdCtx));
        await raceTimeout(startPromise, START_TIMEOUT_MS, `plugin start timed out: ${id}`);
        this.running.set(id, { instance: created, ctx: createdCtx });
        return true;
      } catch (cause) {
        const cleanup = async (): Promise<void> => {
          if (instance) {
            try {
              await raceTimeout(
                Promise.resolve().then(() => (instance as PluginInstance).stop()),
                STOP_TIMEOUT_MS,
                `plugin stop timed out: ${id}`
              );
            } catch {
            }
          }
          if (ctx) ctx.patches.revertAll();
        };
        if (cause instanceof TimeoutError && startPromise) {
          // The start is still running in the background. Stop/revert only
          // once it settles, otherwise late side effects and patches would
          // land after cleanup with nothing tracking them.
          void startPromise.then(cleanup, cleanup);
        } else {
          await cleanup();
        }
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

  stopOne(id: string): Promise<void> {
    const existing = this.stopping.get(id);
    if (existing) return existing;
    let settle!: () => void;
    const task = new Promise<void>((resolve) => {
      settle = resolve;
    });
    // Register before running the body so cyclic dependents cannot
    // recurse into a second stop for the same id.
    this.stopping.set(id, task);
    void (async (): Promise<void> => {
      // Dependents stop before the plugin they depend on.
      for (const other of [...this.running.keys()]) {
        if (other === id) continue;
        const manifest = this.manifests.get(other);
        if (
          manifest &&
          isPlainRecord(manifest.dependencies) &&
          Object.prototype.hasOwnProperty.call(manifest.dependencies, id)
        ) {
          await this.stopOne(other);
        }
      }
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
      const stopPromise = Promise.resolve().then(() => entry.instance.stop());
      try {
        await raceTimeout(stopPromise, STOP_TIMEOUT_MS, `plugin stop timed out: ${id}`);
      } catch {
        // Revert again once the late stop actually settles, in case it
        // installed patches while finishing.
        void stopPromise.then(
          () => entry.ctx.patches.revertAll(),
          () => entry.ctx.patches.revertAll()
        );
      } finally {
        entry.ctx.patches.revertAll();
      }
    })().then(settle, settle);
    const clear = (): void => {
      if (this.stopping.get(id) === task) this.stopping.delete(id);
    };
    void task.then(clear, clear);
    return task;
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }
}
