import assert from "node:assert/strict";
import { createMessageFix, messageFixManifest } from "../src/core/messagefix";
import { PluginStateStore, pluginStoragePrefix } from "../src/core/pluginstate";
import { evaluatePlugin, fetchRemoteIndex, loadRemotePlugins } from "../src/core/remotes";
import { createSettingsController } from "../src/core/settings";
import { applyOpacity, DiscordThemeApplier } from "../src/core/themeapply";
import { sha256Hex } from "../src/lib/sha256";
import {
  PluginRegistry,
  satisfies,
  validateManifest,
  type PluginContext,
  type PluginManifest
} from "../src/init/plugins";
import { ThemeManager, validateTheme } from "../src/init/themes";
import { ModuleRegistry } from "../src/lib/modules";
import { PatchSet } from "../src/lib/patcher";
import { BlobStorage, type KeyValueStorage } from "../src/lib/storage";
import { installBridge } from "../src/metro/bridge";
import { isBlockedUrl } from "../src/preinit/notrack";
import { Recovery } from "../src/preinit/recovery";
import { makePluginContextFactory } from "../src/start";

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}
async function checkAsync(name: string, fn: () => Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    persistent: true,
    get: (key) => data.get(key) ?? null,
    set: (key, value) => {
      data.set(key, value);
    },
    remove: (key) => {
      data.delete(key);
    }
  };
}

function manifest(id: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return { id, name: id, version: "1.0.0", spec: 3, main: "main", ...extra };
}

function fakeContext(modules = new ModuleRegistry()): PluginContext {
  return makePluginContextFactory(memoryStorage(), modules)(manifest("test.plugin"));
}

// --- patcher ---
check("patcher: external reassignment does not kill the chain", () => {
  const target = { fn: () => "base" };
  const patches = new PatchSet();
  patches.wrap(target, "fn", (orig) => () => `${orig()}+a`);
  assert.equal(target.fn(), "base+a");
  target.fn = () => "host";
  const patches2 = new PatchSet();
  patches2.wrap(target, "fn", (orig) => () => `${orig()}+b`);
  assert.equal(target.fn(), "host+a+b");
  patches2.revertAll();
  assert.equal(target.fn(), "host+a");
  patches.revertAll();
  assert.equal(target.fn(), "host");
});

check("patcher: revert restores inheritance", () => {
  const proto = { value: "proto" };
  const target = Object.create(proto) as { value: string };
  const patches = new PatchSet();
  patches.replace(target, "value", "patched");
  assert.equal(target.value, "patched");
  patches.revertAll();
  assert.equal(Object.prototype.hasOwnProperty.call(target, "value"), false);
  proto.value = "proto2";
  assert.equal(target.value, "proto2");
});

check("patcher: accessor is not destroyed", () => {
  let stored = "x";
  const target: Record<string, unknown> = {};
  Object.defineProperty(target, "value", {
    configurable: true,
    enumerable: true,
    get: () => stored,
    set: (next: string) => {
      stored = next.toUpperCase();
    }
  });
  const patches = new PatchSet();
  patches.replace(target, "value", "y");
  const desc = Object.getOwnPropertyDescriptor(target, "value");
  assert.equal(typeof desc?.get, "function");
  assert.equal(target["value"], "Y");
  patches.revertAll();
  assert.equal(typeof Object.getOwnPropertyDescriptor(target, "value")?.get, "function");
});

check("patcher: wrapper factory is not re-run for unrelated layers", () => {
  const target = { fn: () => 1, other: 1 };
  let factoryRuns = 0;
  const patches = new PatchSet();
  patches.wrap(target, "fn", (orig) => {
    factoryRuns++;
    return () => orig() + 1;
  });
  const patches2 = new PatchSet();
  patches2.wrap(target, "fn", (orig) => () => orig() + 10);
  assert.equal(factoryRuns, 1);
  assert.equal(target.fn(), 12);
  patches2.revertAll();
  assert.equal(factoryRuns, 1);
  patches.revertAll();
});

await checkAsync("patcher: async wrapper guard falls back once", async () => {
  let calls = 0;
  const target = {
    fn: async () => {
      calls++;
      return "orig";
    }
  };
  const patches = new PatchSet();
  patches.wrap(target, "fn", () => async () => {
    throw new Error("boom before delegating");
  });
  assert.equal(await target.fn(), "orig");
  assert.equal(calls, 1);
  patches.revertAll();
});

// --- modules ---
check("modules: throwing default getter does not break find", () => {
  const registry = new ModuleRegistry();
  const bad: Record<string, unknown> = {};
  Object.defineProperty(bad, "default", {
    get: () => {
      throw new Error("nope");
    }
  });
  registry.add(bad);
  registry.add({ wanted: true });
  assert.equal(registry.find((m) => m["wanted"] === true)?.["wanted"], true);
});

await checkAsync("modules: wait survives re-entrant registration", async () => {
  const registry = new ModuleRegistry();
  registry.add({ seed: true });
  let added = false;
  const pending = registry.wait((m) => {
    if (!added) {
      added = true;
      registry.add({ wanted: true });
    }
    return m["wanted"] === true;
  }, 1000);
  const found = await pending;
  assert.equal(found["wanted"], true);
});

// --- manifest validation / semver ---
check("plugins: malformed manifest fields are rejected, not thrown", () => {
  const available = new Map<string, string>();
  assert.ok(validateManifest(manifest("a", { dependencies: { x: null as never } }), available, null));
  assert.ok(
    validateManifest(
      manifest("a", { spec: 4, requires: { api: 123 as never } }),
      available,
      null
    )
  );
  assert.ok(validateManifest(manifest("__proto__"), available, null));
  assert.ok(validateManifest(manifest("a..b"), available, null));
  assert.ok(validateManifest(manifest("a", { dependencies: { a: ">=1.0.0" } }), available, null));
  assert.equal(validateManifest(manifest("a.b"), available, null), null);
});

check("plugins: semver ranges", () => {
  assert.equal(satisfies("1.2.3", "^1.0.0"), true);
  assert.equal(satisfies("2.0.0", "^1.0.0"), false);
  assert.equal(satisfies("1.2.9", "~1.2.0"), true);
  assert.equal(satisfies("1.3.0", "~1.2.0"), false);
  assert.equal(satisfies("1.5.0", ">=1.0.0 <2.0.0"), true);
  assert.equal(satisfies("2.0.0", ">= 1.0.0 < 2.0.0"), false);
  assert.equal(satisfies("276.0", ">=200.0.0"), true);
  assert.equal(satisfies("1.0.0", null as never), false);
});

// --- plugin lifecycle ---
await checkAsync("plugins: stop during start, then restart", async () => {
  const registry = new PluginRegistry();
  const events: string[] = [];
  registry.register(manifest("p"), () => ({
    start: async () => {
      events.push("start-begin");
      await sleep(30);
      events.push("start-end");
    },
    stop: () => {
      events.push("stop");
    }
  }));
  const starting = registry.startOne("p", () => fakeContext());
  const stopping = registry.stopOne("p");
  assert.equal(await starting, true);
  await stopping;
  assert.equal(registry.isRunning("p"), false);
  assert.deepEqual(events, ["start-begin", "start-end", "stop"]);
  assert.equal(await registry.startOne("p", () => fakeContext()), true);
  await registry.stopOne("p");
});

await checkAsync("plugins: dependents stop before their dependency", async () => {
  const registry = new PluginRegistry();
  const events: string[] = [];
  registry.register(manifest("dep"), () => ({
    start: () => { events.push("dep-start"); },
    stop: () => { events.push("dep-stop"); }
  }));
  registry.register(manifest("user", { dependencies: { dep: ">=1.0.0" } }), () => ({
    start: () => { events.push("user-start"); },
    stop: () => { events.push("user-stop"); }
  }));
  await registry.startOne("dep", () => fakeContext());
  await registry.startOne("user", () => fakeContext());
  await registry.stopOne("dep");
  assert.deepEqual(events, ["dep-start", "user-start", "user-stop", "dep-stop"]);
  assert.equal(registry.isRunning("user"), false);
});

check("plugins: duplicate lazy registration is rejected", () => {
  const registry = new PluginRegistry();
  assert.equal(registry.registerLazy(manifest("p"), async () => null), true);
  assert.equal(registry.registerLazy(manifest("p", { version: "2.0.0" }), async () => null), false);
  assert.equal(registry.get("p")?.version, "1.0.0");
});

// --- plugin state ---
check("pluginstate: __proto__ id cannot corrupt state", () => {
  const storage = memoryStorage();
  const store = new PluginStateStore(storage);
  store.setEnabled("__proto__", false);
  store.setEnabled("normal", false);
  const reloaded = new PluginStateStore(storage);
  assert.equal(reloaded.isEnabled("__proto__", true), false);
  assert.equal(reloaded.isEnabled("normal", true), false);
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
});

check("pluginstate: corrupt state is quarantined, not silently overwritten", () => {
  const storage = memoryStorage({ "nyosu.plugins.state": "{corrupt" });
  const store = new PluginStateStore(storage);
  store.setEnabled("a", false);
  assert.equal(storage.data.get("nyosu.plugins.state.corrupt"), "{corrupt");
  assert.equal(new PluginStateStore(storage).isEnabled("a", true), false);
});

check("pluginstate: storage prefixes cannot collide across plugins", () => {
  assert.notEqual(
    `${pluginStoragePrefix("a")}b.own`,
    `${pluginStoragePrefix("a.b")}own`
  );
});

// --- storage ---
await checkAsync("storage: async timeout does not overwrite unseen blob", async () => {
  const writes: string[] = [];
  let resolveGet: ((value: string) => void) | null = null;
  const backend = {
    get: () =>
      new Promise<string>((resolve) => {
        resolveGet = resolve;
      }),
    set: (_key: string, value: string) => {
      writes.push(value);
    },
    remove: () => {}
  };
  const blob = new BlobStorage();
  const attached = await blob.attach(backend as never, 10);
  assert.equal(attached, false);
  blob.set("local", "1");
  assert.deepEqual(writes, []);
  resolveGet!(JSON.stringify({ remote: "2", local: "old" }));
  await sleep(10);
  assert.equal(blob.get("remote"), "2");
  assert.equal(blob.get("local"), "1");
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0]!).remote, "2");
});

await checkAsync("storage: corrupt blob is quarantined", async () => {
  const data = new Map<string, string>([["nyosucord.store.v1", "{broken"]]);
  const backend = {
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => {
      data.set(key, value);
    },
    remove: (key: string) => {
      data.delete(key);
    }
  };
  const blob = new BlobStorage();
  assert.equal(await blob.attach(backend as never, 100), true);
  assert.equal(data.get("nyosucord.store.v1.corrupt"), "{broken");
});

await checkAsync("storage: async writes are coalesced in order", async () => {
  const writes: string[] = [];
  let release: (() => void) | null = null;
  const backend = {
    get: () => null,
    set: (_key: string, value: string) => {
      writes.push(value);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    remove: () => {}
  };
  const blob = new BlobStorage();
  await blob.attach(backend as never, 100);
  blob.set("a", "1");
  blob.set("a", "2");
  blob.set("a", "3");
  assert.equal(writes.length, 1);
  release!();
  await sleep(10);
  assert.equal(writes.length, 2);
  assert.equal(JSON.parse(writes[1]!).a, "3");
});

// --- recovery ---
check("recovery: hard crash during boot counts toward safe mode", () => {
  const storage = memoryStorage();
  for (let boot = 0; boot < 3; boot++) {
    const recovery = new Recovery(storage);
    assert.equal(recovery.safeMode, false);
    recovery.beginBoot();
    // process dies here: no recordSuccess/recordFailure
  }
  const fourth = new Recovery(storage);
  fourth.beginBoot();
  assert.equal(fourth.safeMode, true);
});

check("recovery: invalid and expired state is sanitized", () => {
  const storage = memoryStorage({
    "nyosu.recovery": JSON.stringify({
      failures: -5,
      safeMode: false,
      lastFailureAt: Date.now() - 30 * 24 * 60 * 60 * 1000
    })
  });
  const recovery = new Recovery(storage);
  recovery.beginBoot();
  recovery.recordSuccess();
  const after = JSON.parse(storage.data.get("nyosu.recovery")!);
  assert.equal(after.failures, 0);
  assert.equal(after.safeMode, false);
});

// --- remotes ---
check("remotes: stale global export is not adopted and is cleaned", () => {
  const holder = globalThis as unknown as { plugin?: unknown };
  holder.plugin = () => ({ start: () => {}, stop: () => {} });
  const factory = evaluatePlugin("void 0;");
  assert.equal(factory, null);
  delete holder.plugin;
  const leaker = evaluatePlugin(
    "globalThis.plugin = function () { return { start: function () {}, stop: function () {} }; }; throw new Error('x');"
  );
  assert.equal(leaker, null);
  assert.equal(holder.plugin, undefined);
});

await checkAsync("remotes: duplicate and malformed entries do not kill the index", async () => {
  const holder = globalThis as unknown as { fetch?: unknown };
  const originalFetch = holder.fetch;
  const index = {
    plugins: [
      { manifest: manifest("dup"), url: "https://example.com/a.js" },
      { manifest: manifest("dup", { version: "2.0.0" }), url: "https://example.com/b.js" },
      { manifest: { id: "bad", version: "1.0.0", dependencies: { x: null } }, url: "https://example.com/c.js" },
      { manifest: manifest("good"), url: "https://example.com/d.js" },
      { manifest: manifest("insecure"), url: "http://example.com/e.js" }
    ]
  };
  holder.fetch = async () => ({
    ok: true,
    status: 200,
    url: "https://example.com/index.json",
    text: async () => JSON.stringify(index)
  });
  try {
    const entries = await fetchRemoteIndex("https://example.com/index.json", 1000);
    assert.deepEqual(
      entries.map((entry) => entry.manifest.id),
      ["dup", "bad", "good"]
    );
    const registry = new PluginRegistry();
    const result = await loadRemotePlugins({
      plugins: registry,
      discordVersion: null,
      url: "https://example.com/index.json",
      timeoutMs: 1000
    });
    assert.deepEqual(
      result.registered.map((entry) => entry.id),
      ["dup", "good"]
    );
  } finally {
    holder.fetch = originalFetch;
  }
});

// --- notrack ---
check("notrack: url matching is normalized and host-scoped", () => {
  assert.equal(isBlockedUrl("https://discord.com/api/v10/science"), true);
  assert.equal(isBlockedUrl("https://CANARY.DISCORD.COM//api//v10//science?x=1"), true);
  assert.equal(isBlockedUrl("/api/v9/metrics"), true);
  assert.equal(isBlockedUrl("https://o1.ingest.us.sentry.io/api/1/envelope/"), true);
  assert.equal(isBlockedUrl("https://example.com/api/v10/science"), false);
  assert.equal(isBlockedUrl("https://discord.com/api/v10/experiments"), false);
  assert.equal(isBlockedUrl("https://example.com/api/1/envelope/"), false);
});

// --- themes ---
check("themes: opacity multiplies existing alpha", () => {
  assert.equal(applyOpacity("#FFFFFF14", 0.5), "#FFFFFF0a");
  assert.equal(applyOpacity("#FFF", 0.5), "#FFFFFF80");
  assert.equal(applyOpacity("#FFFFFF", 1), "#FFFFFF");
});

check("themes: __proto__ color key survives validation without pollution", () => {
  const theme = validateTheme({
    id: "t",
    name: "T",
    colors: JSON.parse('{"__proto__":"#112233"}') as Record<string, string>,
    semantic: {}
  });
  assert.ok(theme);
  assert.equal(theme!.colors["__proto__"], "#112233");
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
});

check("themes: sink failure rolls back active theme", () => {
  let fail = false;
  const manager = new ThemeManager(() => {
    if (fail) throw new Error("sink boom");
  });
  manager.add({ id: "a", name: "A", colors: {}, semantic: {} });
  manager.add({ id: "b", name: "B", colors: {}, semantic: {} });
  assert.equal(manager.apply("a"), true);
  fail = true;
  assert.equal(manager.apply("b"), false);
  assert.equal(manager.active?.id, "a");
});

// --- messagefix ---
await checkAsync("messagefix: extra args, nonce shape, stop/start generation", async () => {
  const registry = new ModuleRegistry();
  const sent: unknown[][] = [];
  const mod = {
    sendMessage: (...args: unknown[]) => {
      sent.push(args);
      return "ok";
    }
  };
  registry.add(mod);
  const factory = createMessageFix(registry, 1000);
  const instance = factory();
  const ctx = makePluginContextFactory(memoryStorage(), registry)(messageFixManifest);
  instance.start(ctx);
  await sleep(10);
  mod.sendMessage("1", "hi", {}, "extra");
  const options = sent[0]![2] as { nonce?: string };
  assert.match(options.nonce ?? "", /^\d+$/);
  assert.equal(sent[0]![3], "extra");
  instance.stop();
  ctx.patches.revertAll();
  mod.sendMessage("1", "hi2", {});
  assert.equal((sent[1]![2] as { nonce?: string }).nonce, undefined);
});

// --- settings controller ---
await checkAsync("settings: stale toggle completion cannot override newer toggle", async () => {
  const registry = new PluginRegistry();
  let releaseStart: (() => void) | null = null;
  registry.register(manifest("p"), () => ({
    start: () =>
      new Promise<void>((resolve) => {
        releaseStart = resolve;
      }),
    stop: () => {}
  }));
  const storage = memoryStorage();
  const pluginState = new PluginStateStore(storage);
  const controller = createSettingsController({
    plugins: registry,
    themes: new ThemeManager(() => {}),
    pluginState,
    storage,
    contextFactory: () => fakeContext(),
    safeMode: false,
    version: "test"
  });
  controller.setPluginEnabled("p", true);
  await sleep(10);
  controller.setPluginEnabled("p", false);
  releaseStart!();
  await sleep(30);
  assert.equal(pluginState.isEnabled("p", true), false);
  assert.equal(registry.isRunning("p"), false);
});

check("settings: theme persistence failure leaves theme unchanged", () => {
  const themes = new ThemeManager(() => {});
  themes.add({ id: "a", name: "A", colors: {}, semantic: {} });
  const storage = memoryStorage();
  const failing: KeyValueStorage = {
    ...storage,
    set: () => {
      throw new Error("disk full");
    }
  };
  const controller = createSettingsController({
    plugins: new PluginRegistry(),
    themes,
    pluginState: new PluginStateStore(storage),
    storage: failing,
    contextFactory: () => fakeContext(),
    safeMode: false,
    version: "test"
  });
  controller.setTheme("a");
  assert.equal(controller.activeThemeId(), null);
});

// --- sha256 pinning ---
check("sha256: known vectors", () => {
  assert.equal(
    sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  );
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
  assert.equal(
    sha256Hex("日本語テスト"),
    sha256Hex("日本語テスト")
  );
});

await checkAsync("remotes: sha256 pin mismatch blocks plugin code", async () => {
  const holder = globalThis as unknown as { fetch?: unknown };
  const originalFetch = holder.fetch;
  const code = "module.exports = function () { return { start: function () {}, stop: function () {} }; };";
  const index = {
    plugins: [
      { manifest: manifest("pinned.good"), url: "https://example.com/g.js", sha256: sha256Hex(code) },
      { manifest: manifest("pinned.bad"), url: "https://example.com/b.js", sha256: "0".repeat(64) },
      { manifest: manifest("pinned.invalid"), url: "https://example.com/i.js", sha256: "xyz" }
    ]
  };
  holder.fetch = async (url: string) => ({
    ok: true,
    status: 200,
    url,
    text: async () => (url.endsWith("index.json") ? JSON.stringify(index) : code)
  });
  try {
    const registry = new PluginRegistry();
    const result = await loadRemotePlugins({
      plugins: registry,
      discordVersion: null,
      url: "https://example.com/index.json",
      timeoutMs: 1000
    });
    assert.deepEqual(
      result.registered.map((entry) => entry.id),
      ["pinned.good", "pinned.bad"]
    );
    assert.equal(await registry.startOne("pinned.good", () => fakeContext()), true);
    await assert.rejects(registry.startOne("pinned.bad", () => fakeContext()));
    assert.equal(registry.isRunning("pinned.bad"), false);
  } finally {
    holder.fetch = originalFetch;
  }
});

check("themes: apply notifies host theme stores only", () => {
  const registry = new ModuleRegistry();
  let themeNotified = 0;
  let otherNotified = 0;
  registry.add({
    getTheme: () => "dark",
    emitChange: () => {
      themeNotified++;
    }
  });
  registry.add({
    emitChange: () => {
      otherNotified++;
    }
  });
  const applier = new DiscordThemeApplier(registry);
  applier.apply(null);
  assert.equal(themeNotified, 1);
  assert.equal(otherNotified, 0);
});

// --- bridge ---
check("bridge: re-install reuses the same registry", () => {
  const first = installBridge(new ModuleRegistry());
  const second = installBridge(new ModuleRegistry());
  assert.equal(second.registry, first.registry);
});

console.log(`\nTOTAL: ${passed} passed, 0 failed`);
