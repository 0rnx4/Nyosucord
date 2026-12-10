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
      const nested = [holder["meta"], holder["internal"], holder];
      for (const candidate of nested) {
        if (isUsableModule(candidate) && typeof candidate["resolveSemanticColor"] === "function") {
          resolver = candidate;
          break;
        }
      }
    }
  }
  if (!rawColor && !resolver) return null;
  return { rawColor, semanticColor, resolver };
}

export class DiscordThemeApplier {
  private current: ValidatedTheme | null = null;
  private binding: TokenBinding | null = null;
  private bindingPromise: Promise<boolean> | null = null;
  private savedRaw = new Map<string, string>();
  private patches = new PatchSet();

  constructor(private registry: ModuleRegistry) {}

  apply(theme: ValidatedTheme | null): void {
    this.current = theme;
    this.pushRaw();
    void this.ensureBound();
  }

  private ensureBound(): Promise<boolean> {
    if (this.binding) return Promise.resolve(true);
    if (!this.bindingPromise) {
      this.bindingPromise = this.bind().then(
        (ok) => {
          if (!ok) this.bindingPromise = null;
          return ok;
        },
        () => {
          this.bindingPromise = null;
          return false;
        }
      );
    }
    return this.bindingPromise;
  }

  private async bind(): Promise<boolean> {
    const mod = await this.registry
      .wait((m) => isUsableModule(m["SemanticColor"]) || isUsableModule(m["RawColor"]), 20000)
      .catch(() => null);
    if (!mod) return false;
    let binding: TokenBinding | null;
    try {
      binding = normalizeToken(mod);
    } catch {
      return false;
    }
    if (!binding) return false;
    this.binding = binding;
    if (binding.resolver) {
      const self = this;
      try {
        this.patches.wrap(binding.resolver, "resolveSemanticColor", (original) => {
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
        logger.warn("resolveSemanticColor patch failed");
      }
    }
    this.pushRaw();
    return true;
  }

  private semanticDef(name: string, themeKey: unknown): SemanticDef | null {
    const semantic = this.binding?.semanticColor;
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
    const raw = this.binding?.rawColor;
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
