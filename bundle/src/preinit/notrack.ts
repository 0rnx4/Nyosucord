import { PatchSet } from "../lib/patcher";

const BLOCKED: RegExp[] = [
  /\/api\/v\d+\/science\b/,
  /\/api\/v\d+\/metrics\b/,
  /\/api\/v\d+\/experiments\b/,
  /ingest\.[a-z.]*sentry\.io/,
  /\/api\/\d+\/envelope\//,
  /\/api\/\d+\/store\//
];

export function isBlockedUrl(url: string): boolean {
  return BLOCKED.some((pattern) => pattern.test(url));
}

interface XhrLike {
  open(method: string, url: string, ...rest: unknown[]): void;
  send(body?: unknown): void;
}

export function installNoTrack(patches: PatchSet): void {
  const g = globalThis as unknown as {
    XMLHttpRequest?: { prototype: XhrLike };
    fetch?: (input: unknown, init?: unknown) => Promise<unknown>;
  };

  if (g.XMLHttpRequest) {
    const proto = g.XMLHttpRequest.prototype;
    patches.wrap(proto, "open", (original) =>
      function (this: { __nyosuUrl?: string }, method: string, url: string, ...rest: unknown[]) {
        this.__nyosuUrl = url;
        return original.call(this, method, url, ...rest);
      }
    );
    patches.wrap(proto, "send", (original) =>
      function (this: { __nyosuUrl?: string }, body?: unknown) {
        if (this.__nyosuUrl && isBlockedUrl(this.__nyosuUrl)) return;
        return original.call(this, body);
      }
    );
  }

  if (typeof g.fetch === "function") {
    const originalFetch = g.fetch;
    patches.replace(g as { fetch: typeof originalFetch }, "fetch", (input: unknown, init?: unknown) => {
      const url = typeof input === "string" ? input : String((input as { url?: string })?.url ?? "");
      if (url && isBlockedUrl(url)) return Promise.reject(new Error("blocked"));
      return originalFetch(input, init);
    });
  }
}
