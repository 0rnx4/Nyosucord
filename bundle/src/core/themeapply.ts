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

function extractSemanticName(colorObject: unknown): string | null {
  if (!isUsableModule(colorObject)) return null;
  try {
    for (const symbol of Object.getOwnPropertySymbols(colorObject)) {
      const value = (colorObject as Record<symbol, unknown>)[symbol];
      if (typeof value === "string" && value.length > 0) return value;
    }
  } catch {
  }
  return null;
}

export function applyOpacity(hex: string, opacity: number | undefined): string {
  if (opacity === undefined || !Number.isFinite(opacity) || opacity >= 1) return hex;
  const clamped = Math.max(0, Math.min(1, opacity));
  let body = hex.slice(1);
  if (/^[0-9a-fA-F]{3}$/.test(body)) {
    body = body
      .split("")
      .map((ch) => ch + ch)
      .join("");
  }
  if (/^[0-9a-fA-F]{8}$/.test(body)) body = body.slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(body)) return hex;
  const alpha = Math.round(clamped * 255)
    .toString(16)
    .padStart(2, "0");
  return `#${body}${alpha}`;
}

function findResolverInHolder(holder: Record<string, unknown>): Record<string, unknown> | null {
  const nested = [holder["meta"], holder["internal"], holder];
  for (const candidate of nested) {
    if (isUsableModule(candidate) && typeof candidate["resolveSemanticColor"] === "function") {
      return candidate;
    }
  }
  return null;
}

function normalizeToken(mod: Record<string, unknown>): TokenBinding | null {
  const holders: Record<string, unknown>[] = [mod];
  const fallback = mod["default"];
  if (isUsableModule(fallback) && fallback !== mod) holders.push(fallback);
  let rawColor: Record<string, unknown> | null = null;
  let semanticColor: TokenBinding["semanticColor"] = null;
  let resolver: Record<string, unknown> | null = null;
  for (const holder of holders) {
    if (!rawColor && isUsableModule(holder["RawColor"])) {
      rawColor = holder["RawColor"] as Record<string, unknown>;
    }
    if (!semanticColor && isUsableModule(holder["SemanticColor"])) {
      semanticColor = holder["SemanticColor"] as TokenBinding["semanticColor"];
    }
    if (!resolver) {
      resolver = findResolverInHolder(holder);
    }
  }
  if (!rawColor && !semanticColor && !resolver) return null;
  return { rawColor, semanticColor, resolver };
}

export class DiscordThemeApplier {
  private current: ValidatedTheme | null = null;
  private binding: TokenBinding = { rawColor: null, semanticColor: null, resolver: null };
  private resolverPatched = false;
  private semanticWaitPromise: Promise<void> | null = null;
  private rawWaitPromise: Promise<void> | null = null;
  private savedRaw = new Map<string, string>();
  private patches = new PatchSet();

  constructor(private registry: ModuleRegistry) {}

  apply(theme: ValidatedTheme | null): void {
    this.current = theme;
    this.pushRaw();
    void this.ensureBound();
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
    }
  }

  private patchResolver(resolver: Record<string, unknown>): void {
    if (this.resolverPatched) return;
    this.resolverPatched = true;
    const self = this;
    try {
      this.patches.wrap(resolver, "resolveSemanticColor", (original) => {
        const fn = original as AnyFn;
        return function (this: unknown, ...args: never[]) {
          const theme = self.current;
          if (theme) {
            try {
              const name = extractSemanticName(args[1]);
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
    } catch {
      this.resolverPatched = false;
      logger.warn("resolveSemanticColor patch failed");
    }
  }

  private ensureBound(): Promise<void> {
    const tasks: Promise<void>[] = [];

    if (!this.binding.resolver && !this.semanticWaitPromise) {
      this.semanticWaitPromise = this.registry
        .wait(
          (m) =>
            findResolverInHolder(m) !== null ||
            (isUsableModule(m["SemanticColor"]) && typeof m["resolveSemanticColor"] === "function"),
          20000
        )
        .then(
          (mod) => {
            this.mergeBinding(normalizeToken(mod));
            if (!this.binding.rawColor) void this.ensureRawBound();
          },
          () => {}
        )
        .finally(() => {
          if (!this.binding.resolver) this.semanticWaitPromise = null;
        });
    }
    if (this.semanticWaitPromise) tasks.push(this.semanticWaitPromise);

    if (!this.binding.semanticColor && this.binding.resolver) {
      const existingSemantic = this.registry.find((m) => isUsableModule(m["SemanticColor"]));
      if (existingSemantic) this.mergeBinding(normalizeToken(existingSemantic));
    }

    if (!this.binding.rawColor) {
      const existingRaw = this.registry.find((m) => isUsableModule(m["RawColor"]));
      if (existingRaw) {
        this.mergeBinding(normalizeToken(existingRaw));
      } else if (this.binding.resolver) {
        tasks.push(this.ensureRawBound());
      }
    }

    return Promise.all(tasks).then(() => undefined);
  }

  private ensureRawBound(): Promise<void> {
    if (this.binding.rawColor) return Promise.resolve();
    if (!this.rawWaitPromise) {
      this.rawWaitPromise = this.registry
        .wait((m) => isUsableModule(m["RawColor"]), 20000)
        .then(
          (mod) => {
            this.mergeBinding(normalizeToken(mod));
          },
          () => {}
        )
        .finally(() => {
          if (!this.binding.rawColor) this.rawWaitPromise = null;
        });
    }
    return this.rawWaitPromise;
  }

  private semanticDef(name: string, themeKey: unknown): SemanticDef | null {
    const semantic = this.binding.semanticColor;
    if (!semantic) return null;
    const entry = semantic[name];
    if (!entry || typeof entry !== "object") return null;
    if (typeof themeKey === "string") {
      const byKey = entry[themeKey];
      if (byKey && typeof byKey === "object") return byKey;
    }
    for (const value of Object.values(entry)) {
      if (value && typeof value === "object") return value;
    }
    return null;
  }

  private pushRaw(): void {
    const raw = this.binding.rawColor;
    if (!raw) return;
    for (const [key, value] of this.savedRaw) {
      try {
        raw[key] = value;
      } catch {
      }
    }
    this.savedRaw.clear();
    if (!this.current) return;
    for (const [key, value] of Object.entries(this.current.colors)) {
      if (!(key in raw)) continue;
      const original = raw[key];
      if (typeof original !== "string") continue;
      try {
        raw[key] = value;
        if (raw[key] === value) this.savedRaw.set(key, original);
      } catch {
      }
    }
  }
}
