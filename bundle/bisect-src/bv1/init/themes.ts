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

const COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function isColor(value: string): boolean {
  return typeof value === "string" && COLOR_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validateTheme(raw: ThemeDefinition): ValidatedTheme | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.id !== "string" || !raw.id) return null;
    if (typeof raw.name !== "string" || !raw.name) return null;
    if (raw.colors !== undefined && !isRecord(raw.colors)) return null;
    if (raw.semantic !== undefined && !isRecord(raw.semantic)) return null;
    const colors: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [key, value] of Object.entries(raw.colors ?? {})) {
      if (typeof value !== "string" || !isColor(value)) return null;
      colors[key] = value;
    }
    const semantic: Record<string, string> = Object.create(null) as Record<string, string>;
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

function copyTheme(theme: ValidatedTheme): ValidatedTheme {
  return {
    id: theme.id,
    name: theme.name,
    colors: { ...theme.colors },
    semantic: { ...theme.semantic }
  };
}

export class ThemeManager {
  private themes = new Map<string, ValidatedTheme>();
  private activeId: string | null = null;

  constructor(private sink: ThemeSink) {}

  add(raw: ThemeDefinition): boolean {
    const theme = validateTheme(raw);
    if (!theme) return false;
    const previous = this.themes.get(theme.id);
    this.themes.set(theme.id, theme);
    if (this.activeId === theme.id) {
      try {
        this.sink(copyTheme(theme));
      } catch {
        if (previous) this.themes.set(theme.id, previous);
        else this.themes.delete(theme.id);
        return false;
      }
    }
    return true;
  }

  apply(id: string): boolean {
    const theme = this.themes.get(id);
    if (!theme) return false;
    const previousId = this.activeId;
    this.activeId = id;
    try {
      this.sink(copyTheme(theme));
    } catch {
      this.activeId = previousId;
      return false;
    }
    return true;
  }

  clear(): boolean {
    const previousId = this.activeId;
    this.activeId = null;
    try {
      this.sink(null);
    } catch {
      this.activeId = previousId;
      return false;
    }
    return true;
  }

  get active(): ValidatedTheme | null {
    if (!this.activeId) return null;
    const theme = this.themes.get(this.activeId);
    return theme ? copyTheme(theme) : null;
  }

  list(): ValidatedTheme[] {
    return [...this.themes.values()].map(copyTheme);
  }
}
