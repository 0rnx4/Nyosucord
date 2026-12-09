export interface ThemeDefinition {
  id: string;
  name: string;
  colors: Record<string, string>;
  semantic?: Record<string, string>;
}

export interface ValidatedTheme {
  id: string;
  name: string;
  colors: Record<string, string>;
  semantic: Record<string, string>;
}

const COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function isColor(value: string): boolean {
  return COLOR_PATTERN.test(value);
}

export function validateTheme(raw: ThemeDefinition): ValidatedTheme | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.id !== "string" || !raw.id) return null;
    if (typeof raw.name !== "string" || !raw.name) return null;
    const colors: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw.colors ?? {})) {
      if (typeof value !== "string" || !isColor(value)) return null;
      colors[key] = value;
    }
    const semantic: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw.semantic ?? {})) {
      if (typeof value !== "string") return null;
      if (value.startsWith("#")) {
        if (!isColor(value)) return null;
        semantic[key] = value;
      } else if (colors[value] !== undefined) {
        semantic[key] = colors[value] as string;
      } else {
        return null;
      }
    }
    return { id: raw.id, name: raw.name, colors, semantic };
  } catch {
    return null;
  }
}

export type ThemeSink = (theme: ValidatedTheme | null) => void;

export class ThemeManager {
  private themes = new Map<string, ValidatedTheme>();
  private activeId: string | null = null;

  constructor(private sink: ThemeSink) {}

  add(raw: ThemeDefinition): boolean {
    const theme = validateTheme(raw);
    if (!theme) return false;
    this.themes.set(theme.id, theme);
    if (this.activeId === theme.id) this.sink(theme);
    return true;
  }

  apply(id: string): boolean {
    const theme = this.themes.get(id);
    if (!theme) return false;
    this.activeId = id;
    this.sink(theme);
    return true;
  }

  clear(): void {
    this.activeId = null;
    this.sink(null);
  }

  get active(): ValidatedTheme | null {
    if (!this.activeId) return null;
    return this.themes.get(this.activeId) ?? null;
  }

  list(): ValidatedTheme[] {
    return [...this.themes.values()];
  }
}
