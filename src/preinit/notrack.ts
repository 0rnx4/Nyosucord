import type { ModuleRegistry } from "../lib/modules";
import { PatchSet } from "../lib/patcher";

const BLOCKED: RegExp[] = [
  /\/api\/v\d+\/science\b/,
  /\/api\/v\d+\/metrics\b/,
  /ingest\.[a-z.]*sentry\.io/,
  /\/api\/\d+\/envelope\//
];

export function isBlockedUrl(url: string): boolean {
  return BLOCKED.some((pattern) => pattern.test(url));
}

interface XhrLike {
  open(method: string, url: string, ...rest: unknown[]): void;
  send(body?: unknown): void;
  readyState?: number;
  status?: number;
  dispatchEvent?: (event: unknown) => boolean;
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

function settleBlocked(xhr: XhrLike & { __nyosuUrl?: string }): void {
  const holder = xhr as unknown as Record<string, unknown>;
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
      function (this: { __nyosuUrl?: string }, method: string, url: unknown, ...rest: unknown[]) {
        try {
          this.__nyosuUrl = typeof url === "string" ? url : url != null ? String(url) : "";
        } catch {
          this.__nyosuUrl = "";
        }
        return original.call(this, method, url as string, ...rest);
      }
    );
    patches.wrap(proto, "send", (original) =>
      function (this: XhrLike & { __nyosuUrl?: string }, body?: unknown) {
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
      if (url && isBlockedUrl(url)) return Promise.reject(new Error("blocked"));
      return originalFetch(input, init);
    });
  }
}

const MAX_NEUTRALIZE_ROUNDS = 64;

export function installTrackNeutralizer(registry: ModuleRegistry, patches: PatchSet): void {
  const seen = new WeakSet<object>();
  let rounds = 0;
  const step = (): void => {
    if (rounds >= MAX_NEUTRALIZE_ROUNDS) return;
    registry
      .wait((mod) => {
        if (seen.has(mod)) return false;
        return (
          typeof mod["initSentry"] === "function" ||
          (typeof mod["track"] === "function" && typeof mod["trackMaker"] === "function")
        );
      })
      .then((mod) => {
        rounds++;
        seen.add(mod);
        try {
          if (typeof mod["initSentry"] === "function") {
            patches.replace(mod, "initSentry", (() => undefined) as never);
          }
          if (typeof mod["track"] === "function" && typeof mod["trackMaker"] === "function") {
            patches.replace(mod, "track", (() => Promise.resolve()) as never);
          }
        } catch {
        }
        step();
      })
      .catch(() => {});
  };
  step();
}
