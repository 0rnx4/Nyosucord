import type { ModuleRegistry } from "../lib/modules";
import { PatchSet } from "../lib/patcher";
import { parseUrlParts } from "../lib/url";

function isDiscordHost(hostname: string): boolean {
  return (
    hostname === "discord.com" ||
    hostname.endsWith(".discord.com") ||
    hostname === "discordapp.com" ||
    hostname.endsWith(".discordapp.com")
  );
}

function isSentryHost(hostname: string): boolean {
  return hostname === "sentry.io" || hostname.endsWith(".sentry.io");
}

export function isBlockedUrl(url: string): boolean {
  const parsed = parseUrlParts(url);
  if (!parsed) return false;
  const relative = parsed.relative;
  const hostname = parsed.hostname;
  let pathname = parsed.pathname.toLowerCase();
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
  }
  pathname = pathname.replace(/\/{2,}/g, "/");
  if ((relative || isDiscordHost(hostname)) && /^\/api\/v\d+\/(science|metrics)(\/|$)/.test(pathname)) {
    return true;
  }
  if (isSentryHost(hostname)) {
    if (hostname.startsWith("ingest.") || hostname.includes(".ingest.")) return true;
    if (/^\/api\/\d+\/envelope(\/|$)/.test(pathname)) return true;
  }
  return false;
}

interface XhrLike {
  open(method: string, url: string, ...rest: unknown[]): void;
  send(body?: unknown): void;
  readyState?: number;
  status?: number;
  dispatchEvent?: (event: unknown) => boolean;
}

interface XhrState {
  __nyosuUrl?: string;
  __nyosuSettled?: boolean;
}

function makeEvent(type: string): unknown {
  const Ctor = (globalThis as { Event?: new (type: string) => unknown }).Event;
  if (typeof Ctor === "function") {
    try {
      return new Ctor(type);
    } catch {
    }
  }
  return { type };
}

function clearSettled(xhr: XhrLike & XhrState): void {
  if (!xhr.__nyosuSettled) return;
  xhr.__nyosuSettled = false;
  const holder = xhr as unknown as Record<string, unknown>;
  for (const key of ["readyState", "status"]) {
    try {
      if (Object.prototype.hasOwnProperty.call(holder, key)) delete holder[key];
    } catch {
    }
  }
}

function settleBlocked(xhr: XhrLike & XhrState): void {
  const holder = xhr as unknown as Record<string, unknown>;
  xhr.__nyosuSettled = true;
  try {
    Object.defineProperty(holder, "readyState", { value: 4, configurable: true, writable: true });
  } catch {
    try {
      xhr.readyState = 4;
    } catch {
    }
  }
  try {
    Object.defineProperty(holder, "status", { value: 0, configurable: true, writable: true });
  } catch {
    try {
      xhr.status = 0;
    } catch {
    }
  }
  const fire = (type: string): void => {
    const event = makeEvent(type);
    if (typeof xhr.dispatchEvent === "function") {
      try {
        xhr.dispatchEvent(event);
        return;
      } catch {
      }
    }
    const handler = holder[`on${type}`];
    if (typeof handler === "function") {
      try {
        (handler as (e: unknown) => void).call(xhr, event);
      } catch {
      }
    }
  };
  fire("readystatechange");
  fire("error");
  fire("loadend");
}

export function installNoTrack(patches: PatchSet): void {
  const g = globalThis as unknown as {
    XMLHttpRequest?: { prototype: XhrLike };
    fetch?: (input: unknown, init?: unknown) => Promise<unknown>;
  };

  if (g.XMLHttpRequest) {
    const proto = g.XMLHttpRequest.prototype;
    patches.wrap(proto, "open", (original) =>
      function (this: XhrLike & XhrState, method: string, url: unknown, ...rest: unknown[]) {
        clearSettled(this);
        const result = original.call(this, method, url as string, ...rest);
        // Only record the URL after open() actually succeeded, so a
        // throwing open does not poison a later send().
        try {
          this.__nyosuUrl = typeof url === "string" ? url : url != null ? String(url) : "";
        } catch {
          this.__nyosuUrl = "";
        }
        return result;
      }
    );
    patches.wrap(proto, "send", (original) =>
      function (this: XhrLike & XhrState, body?: unknown) {
        if (this.__nyosuUrl && isBlockedUrl(this.__nyosuUrl)) {
          settleBlocked(this);
          return;
        }
        return original.call(this, body);
      }
    );
  }

  if (typeof g.fetch === "function") {
    const originalFetch = g.fetch;
    patches.replace(g as { fetch: typeof originalFetch }, "fetch", (input: unknown, init?: unknown) => {
      let url = "";
      if (typeof input === "string") url = input;
      else if (input && typeof (input as { url?: unknown }).url === "string") {
        url = (input as { url: string }).url;
      } else if (input) {
        try {
          url = String(input);
        } catch {
        }
      }
      if (url && isBlockedUrl(url)) {
        return Promise.reject(new TypeError("Network request failed"));
      }
      return originalFetch(input, init);
    });
  }
}

const MAX_NEUTRALIZE_ROUNDS = 64;

export function installTrackNeutralizer(registry: ModuleRegistry, patches: PatchSet): void {
  const done = new WeakSet<object>();
  const failed = new Set<Record<string, unknown>>();
  let rounds = 0;
  let unsubscribe: (() => void) | null = null;

  const neutralize = (mod: Record<string, unknown>): void => {
    if (rounds >= MAX_NEUTRALIZE_ROUNDS || done.has(mod)) return;
    let isTarget = false;
    let allPatched = true;
    try {
      if (typeof mod["initSentry"] === "function") {
        isTarget = true;
        const before = mod["initSentry"];
        patches.replace(mod, "initSentry", (() => undefined) as never);
        if (mod["initSentry"] === before) allPatched = false;
      }
      if (typeof mod["track"] === "function" && typeof mod["trackMaker"] === "function") {
        isTarget = true;
        const beforeTrack = mod["track"];
        const beforeMaker = mod["trackMaker"];
        patches.replace(mod, "track", (() => Promise.resolve()) as never);
        patches.replace(
          mod,
          "trackMaker",
          (() => () => Promise.resolve()) as never
        );
        if (mod["track"] === beforeTrack || mod["trackMaker"] === beforeMaker) {
          allPatched = false;
        }
      }
    } catch {
      allPatched = false;
    }
    if (!isTarget) return;
    if (!allPatched) {
      failed.add(mod);
      return;
    }
    failed.delete(mod);
    done.add(mod);
    rounds++;
    if (rounds >= MAX_NEUTRALIZE_ROUNDS && unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    // On patch failure the module stays in `failed`, so a later module
    // registration retries instead of giving up silently.
  };

  for (const mod of registry.all()) {
    neutralize(mod);
    try {
      const fallback = mod["default"];
      if (fallback && typeof fallback === "object") {
        neutralize(fallback as Record<string, unknown>);
      }
    } catch {
    }
  }
  // Synchronous on capture: no microtask gap for the host to call
  // initSentry()/track() before neutralization lands.
  unsubscribe = registry.onAdd((mod) => {
    neutralize(mod);
    for (const pending of [...failed]) {
      if (pending !== mod) neutralize(pending);
    }
  });
}
