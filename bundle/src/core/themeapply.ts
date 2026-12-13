import type { ValidatedTheme } from "../init/themes";
import { createLogger } from "../lib/logger";
import { isUsableModule, type ModuleRegistry } from "../lib/modules";
import { PatchSet } from "../lib/patcher";

const logger = createLogger("theme");

type AnyFn = (this: unknown, ...args: never[]) => unknown;

interface SemanticDef {
  raw?: string;
  opacity?: number;
}

interface TokenBinding {
  rawColor: Record<string, unknown> | null;
  semanticColor: Record<string, Record<string, SemanticDef>> | null;
  resolver: Record<string, unknown> | null;
}

const SEMANTIC_FALLBACK: Record<string, string> = {
  BACKGROUND_PRIMARY: "BG_BASE_PRIMARY",
  BG_BASE_PRIMARY: "BACKGROUND_PRIMARY",
  BACKGROUND_SECONDARY: "BG_BASE_SECONDARY",
  BG_BASE_SECONDARY: "BACKGROUND_SECONDARY",
  BACKGROUND_TERTIARY: "BG_BASE_TERTIARY",
  BG_BASE_TERTIARY: "BACKGROUND_TERTIARY",
  BACKGROUND_MODAL: "BG_MODAL_PRIMARY",
  BG_MODAL_PRIMARY: "BACKGROUND_MODAL",
  TEXT_NORMAL: "TEXT_PRIMARY",
  TEXT_PRIMARY: "TEXT_NORMAL"
};

function lookupSemantic(theme: ValidatedTheme, name: string): string | undefined {
  const direct = theme.semantic[name];
  if (direct !== undefined) return direct;
  const alternate = SEMANTIC_FALLBACK[name];
  return alternate ? theme.semantic[alternate] : undefined;
}

function extractSemanticName(colorObject: unknown, theme: ValidatedTheme): string | null {
  if (!isUsableModule(colorObject)) return null;
  const candidates: string[] = [];
  try {
    for (const symbol of Object.getOwnPropertySymbols(colorObject)) {
      const value = (colorObject as Record<symbol, unknown>)[symbol];
      if (typeof value === "string" && value.length > 0) candidates.push(value);
    }
  } catch {
  }
  if (candidates.length === 0) return null;
  // Prefer a value that is actually a semantic token this theme knows,
  // over an unrelated string symbol that happens to come first.
  const known = candidates.find(
    (candidate) =>
      theme.semantic[candidate] !== undefined || SEMANTIC_FALLBACK[candidate] !== undefined
  );
  if (known) return known;
  return candidates.find((candidate) => /^[A-Z][A-Z0-9_]*$/.test(candidate)) ?? candidates[0]!;
}

export function applyOpacity(hex: string, opacity: number | undefined): string {
  if (opacity === undefined || !Number.isFinite(opacity) || opacity >= 1) return hex;
  const clamped = Math.max(0, Math.min(1, opacity));
  let body = hex.startsWith("#") ? hex.slice(1) : hex;
  if (/^[0-9a-fA-F]{3}$/.test(body) || /^[0-9a-fA-F]{4}$/.test(body)) {
    body = body
      .split("")
      .map((ch) => ch + ch)
      .join("");
  }
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(body)) return hex;
  const rgb = body.slice(0, 6);
  const existingAlpha = body.length === 8 ? parseInt(body.slice(6, 8), 16) / 255 : 1;
  const alpha = Math.round(existingAlpha * clamped * 255)
    .toString(16)
    .padStart(2, "0");
  return `#${rgb}${alpha}`;
}

function findResolverInHolder(holder: Record<string, unknown>): Record<string, unknown> | null {
  let nested: unknown[];
  try {
    nested = [holder["meta"], holder["internal"], holder];
  } catch {
    nested = [holder];
  }
  for (const candidate of nested) {
    try {
      if (isUsableModule(candidate) && typeof candidate["resolveSemanticColor"] === "function") {
        return candidate;
      }
    } catch {
    }
  }
  return null;
}

function normalizeToken(mod: Record<string, unknown>): TokenBinding | null {
  const holders: Record<string, unknown>[] = [mod];
  try {
    const fallback = mod["default"];
    if (isUsableModule(fallback) && fallback !== mod) holders.push(fallback);
  } catch {
  }
  let rawColor: Record<string, unknown> | null = null;
  let semanticColor: TokenBinding["semanticColor"] = null;
  let resolver: Record<string, unknown> | null = null;
  for (const holder of holders) {
    try {
      if (!rawColor && isUsableModule(holder["RawColor"])) {
        rawColor = holder["RawColor"] as Record<string, unknown>;
      }
      if (!semanticColor && isUsableModule(holder["SemanticColor"])) {
        semanticColor = holder["SemanticColor"] as TokenBinding["semanticColor"];
      }
      if (!resolver) resolver = findResolverInHolder(holder);
    } catch {
    }
  }
  if (!rawColor && !semanticColor && !resolver) return null;
  return { rawColor, semanticColor, resolver };
}

export class DiscordThemeApplier {
  private current: ValidatedTheme | null = null;
  private binding: TokenBinding = { rawColor: null, semanticColor: null, resolver: null };
  private resolverPatched = false;
  private unsubscribe: (() => void) | null = null;
  private savedRaw = new Map<string, { original: string; themed: string }>();
  private patches = new PatchSet();
  private patchAttempts = new WeakMap<object, number>();

  constructor(private registry: ModuleRegistry) {}

  apply(theme: ValidatedTheme | null): void {
    this.current = theme;
    this.pushRaw();
    this.ensureBound();
    this.notifyHostThemeStores();
  }

  /**
   * Best-effort redraw nudge: already-rendered screens keep resolved
   * colors until something invalidates them. Flux-style theme stores
   * expose emitChange(); only modules that also look like a theme store
   * (getTheme/theme) are notified, each guarded, so an unrelated store
   * is not disturbed. If the host has no such store this is a no-op and
   * new renders still pick up the patched resolver/raw colors.
   */
  private notifyHostThemeStores(): void {
    const notified = new Set<object>();
    for (const mod of this.registry.all()) {
      if (notified.size >= 8) break;
      try {
        if (typeof mod["emitChange"] !== "function") continue;
        const looksLikeThemeStore =
          typeof mod["getTheme"] === "function" || typeof mod["theme"] === "string";
        if (!looksLikeThemeStore || notified.has(mod)) continue;
        notified.add(mod);
        (mod["emitChange"] as () => void).call(mod);
      } catch {
      }
    }
  }

  private get fullyBound(): boolean {
    return (
      this.binding.rawColor !== null &&
      this.binding.semanticColor !== null &&
      this.binding.resolver !== null &&
      this.resolverPatched
    );
  }

  private ensureBound(): void {
    if (!this.fullyBound) {
      for (const mod of this.registry.all()) {
        this.mergeBinding(normalizeToken(mod));
        if (this.fullyBound) break;
      }
    }
    if (this.fullyBound) {
      this.unsubscribe?.();
      this.unsubscribe = null;
      return;
    }
    if (!this.unsubscribe) {
      // No timeout: token modules that load minutes later still bind.
      // Each part (raw/semantic/resolver) binds independently as it
      // appears, instead of one wait gating the others.
      this.unsubscribe = this.registry.onAdd((mod) => {
        this.mergeBinding(normalizeToken(mod));
        if (this.fullyBound && this.unsubscribe) {
          this.unsubscribe();
          this.unsubscribe = null;
        }
      });
    }
  }

  private mergeBinding(part: TokenBinding | null): void {
    if (!part) return;
    if (!this.binding.rawColor && part.rawColor) {
      this.binding.rawColor = part.rawColor;
      this.pushRaw();
    }
    if (!this.binding.semanticColor && part.semanticColor) {
      this.binding.semanticColor = part.semanticColor;
    }
    if (!this.binding.resolver && part.resolver) {
      this.binding.resolver = part.resolver;
      this.patchResolver(part.resolver);
    } else if (this.binding.resolver && !this.resolverPatched) {
      this.patchResolver(this.binding.resolver);
    }
  }

  private patchResolver(resolver: Record<string, unknown>): void {
    if (this.resolverPatched) return;
    const attempts = (this.patchAttempts.get(resolver) ?? 0) + 1;
    this.patchAttempts.set(resolver, attempts);
    if (attempts > 3) {
      this.binding.resolver = null;
      return;
    }
    const self = this;
    try {
      const before = resolver["resolveSemanticColor"];
      this.patches.wrap(resolver, "resolveSemanticColor", (original) => {
        const fn = original as AnyFn;
        return function (this: unknown, ...args: never[]) {
          const theme = self.current;
          if (theme) {
            try {
              const name = extractSemanticName(args[1], theme);
              if (name) {
                const override = lookupSemantic(theme, name);
                if (override) {
                  const def = self.semanticDef(name, args[0]);
                  return applyOpacity(override, def?.opacity);
                }
              }
            } catch {
            }
          }
          return fn.apply(this, args);
        } as typeof original;
      });
      if (resolver["resolveSemanticColor"] === before) {
        // Write did not land (frozen exports etc). Do not mark patched;
        // a later module or apply() retries.
        this.binding.resolver = null;
        logger.warn("resolveSemanticColor patch did not land, will retry");
        return;
      }
      this.resolverPatched = true;
    } catch {
      this.binding.resolver = null;
      logger.warn("resolveSemanticColor patch failed, will retry");
    }
  }

  private semanticDef(name: string, themeKey: unknown): SemanticDef | null {
    const semantic = this.binding.semanticColor;
    if (!semantic) return null;
    const names = [name, SEMANTIC_FALLBACK[name]].filter(
      (candidate): candidate is string => typeof candidate === "string"
    );
    for (const candidate of names) {
      const entry = semantic[candidate];
      if (!entry || typeof entry !== "object") continue;
      if (typeof themeKey === "string") {
        const byKey = entry[themeKey];
        if (byKey && typeof byKey === "object") return byKey;
      }
      const values = Object.values(entry).filter(
        (value): value is SemanticDef => !!value && typeof value === "object"
      );
      if (values.length === 0) continue;
      // Only fall back to an arbitrary variant when opacity agrees across
      // variants; otherwise guessing would apply the wrong alpha.
      const opacities = new Set(values.map((value) => value.opacity));
      if (opacities.size === 1) return values[0]!;
      return null;
    }
    return null;
  }

  private pushRaw(): void {
    const raw = this.binding.rawColor;
    if (!raw) return;
    for (const [key, saved] of [...this.savedRaw]) {
      try {
        // Only restore values we actually overwrote; if the host changed
        // the color meanwhile, its newer value wins.
        if (raw[key] === saved.themed) {
          raw[key] = saved.original;
          if (raw[key] !== saved.original) continue;
        }
        this.savedRaw.delete(key);
      } catch {
      }
    }
    if (!this.current) return;
    for (const [key, value] of Object.entries(this.current.colors)) {
      if (!(key in raw)) continue;
      const original = raw[key];
      if (typeof original !== "string") continue;
      try {
        raw[key] = value;
        if (raw[key] === value) {
          this.savedRaw.set(key, { original, themed: value });
        }
      } catch {
      }
    }
  }
}
