import { readFileSync } from "node:fs";
import vm from "node:vm";

const bundleCode = readFileSync(new URL("../dist/nyosucord.js", import.meta.url), "utf8");

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition) {
  if (condition) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`FAIL ${name}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const hostState = { dormantFetches: 0 };

async function waitFor(fn, timeoutMs = 9000) {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) return null;
    await sleep(50);
  }
}

const METRO_SRC = `
globalThis.__mock = { sent: [], mmkv: new Map(), remoteStarted: 0, remoteStopped: 0, startOrder: [] };
const __records = new Map();
globalThis.__mockDefine = function (factory, id) {
  __records.set(id, { factory: factory, isInitialized: false, hasError: false, publicModule: { exports: {} } });
};
globalThis.__mockRequire = function (id) {
  const rec = __records.get(id);
  if (!rec) throw new Error("no module " + id);
  if (!rec.isInitialized) {
    rec.isInitialized = true;
    rec.factory(globalThis, globalThis.__mockRequire, rec.publicModule, rec.publicModule.exports);
  }
  return rec.publicModule.exports;
};
globalThis.__mockClearCalls = 0;
// Discord's Metro __c() returns the module table (Revenge relies on it).
globalThis.__c = function () { globalThis.__mockClearCalls++; return __records; };
globalThis.XMLHttpRequest = class {
  constructor() { this.__events = []; this.__sentNormal = false; }
  open(method, url) { this.__url = url; }
  send() { this.__sentNormal = true; }
  dispatchEvent(event) { this.__events.push(event.type); return true; }
};
`;

const MODULES_SRC = `
__d(function (g, r, module, exports) {
  exports.getString = function (key) { return __mock.mmkv.has(key) ? __mock.mmkv.get(key) : null; };
  exports.set = function (key, value) { __mock.mmkv.set(key, value); };
  exports.delete = function (key) { __mock.mmkv.delete(key); };
}, 1);
__d(function (g, r, module, exports) {
  exports.sendMessage = function (channelId, message, options) {
    __mock.sent.push({ channelId: channelId, message: message, options: options, rest: Array.prototype.slice.call(arguments, 3) });
    return "ok";
  };
}, 2);
__d(function (g, r, module, exports) {
  exports.createElement = function (type, props) {
    return { type: type, props: props, children: Array.prototype.slice.call(arguments, 2) };
  };
  exports.Component = class {
    constructor(props) { this.props = props; }
    setState() {}
  };
  exports.useState = function (initial) { return [initial, function () {}]; };
}, 3);
__d(function (g, r, module, exports) {
  exports.View = {};
  exports.Text = {};
  exports.Switch = {};
  exports.ScrollView = {};
  exports.TouchableOpacity = {};
}, 4);
__d(function (g, r, module, exports) {
  exports.SETTING_RENDERER_CONFIG = { ACCOUNT: { type: "section" } };
}, 5);
__d(function (g, r, module, exports) {
  exports.createList = function (config) { return { sections: (config.sections || []).map(function (section) { return { label: section.label, settings: section.settings.slice() }; }) }; };
}, 6);
__d(function (g, r, module, exports) {
  exports.RawColor = { BRAND: "#123456" };
  exports.SemanticColor = { BACKGROUND_PRIMARY: { dark: { raw: "BRAND", opacity: 1 } } };
  exports.resolveSemanticColor = function (themeKey, colorObject) { return "#111111"; };
}, 7);
__d(function (g, r, module, exports) {
  exports.initSentry = function () { __mock.sentryInit = true; };
  exports.track = function () { __mock.trackCalled = true; };
  exports.trackMaker = function () { return exports.track; };
  __mock.origInitSentry = exports.initSentry;
  __mock.origTrack = exports.track;
}, 8);
__d(function (g, r, module, exports) {
  exports.ping = function () { __mock.pingCalls = (__mock.pingCalls || 0) + 1; return "pong"; };
}, 9);
for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9]) __mockRequire(id);
`;

const MODULES_DEF_SRC = MODULES_SRC.replace(
  "for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9]) __mockRequire(id);",
  ""
);

function makeFetch(kind) {
  return async (input) => {
    const url = typeof input === "string" ? input : String(input?.url ?? "");
    if (url.includes("plugins/index.json")) {
      const good = {
        manifest: {
          id: "remote.good",
          name: "Good",
          version: "1.0.0",
          spec: 3,
          main: "good",
          settings: [
            { key: "greeting", type: "string", label: "あいさつ", default: "hello" },
            { key: "loud", type: "boolean", label: "大きく", default: false },
            {
              key: "mode",
              type: "select",
              label: "モード",
              default: "a",
              options: [
                { value: "a", label: "A" },
                { value: "b", label: "B" }
              ]
            }
          ]
        },
        url: "https://plugins.example/good.js"
      };
      const guardA = {
        manifest: { id: "guard.a", name: "GuardA", version: "1.0.0", spec: 3, main: "guarda" },
        url: "https://plugins.example/guarda.js"
      };
      const guardB = {
        manifest: { id: "guard.b", name: "GuardB", version: "1.0.0", spec: 3, main: "guardb" },
        url: "https://plugins.example/guardb.js"
      };
      const bad = {
        manifest: { id: "remote.bad", name: "Bad", version: "1.0.0", spec: 4, main: "bad" },
        url: "https://plugins.example/bad.js"
      };
      const boom = {
        manifest: { id: "remote.boom", name: "Boom", version: "1.0.0", spec: 3, main: "boom" },
        url: "https://plugins.example/boom.js"
      };
      const dependent = {
        manifest: {
          id: "remote.dependent",
          name: "Dependent",
          version: "1.0.0",
          spec: 3,
          main: "dependent",
          dependencies: { "remote.dep": ">=1.0.0" }
        },
        url: "https://plugins.example/dependent.js"
      };
      const dep = {
        manifest: { id: "remote.dep", name: "Dep", version: "1.0.0", spec: 3, main: "dep" },
        url: "https://plugins.example/dep.js"
      };
      const leaker = {
        manifest: { id: "remote.leaker", name: "Leaker", version: "1.0.0", spec: 3, main: "leaker" },
        url: "https://plugins.example/leaker.js"
      };
      const needy = {
        manifest: { id: "remote.needy", name: "Needy", version: "1.0.0", spec: 3, main: "needy" },
        url: "https://plugins.example/needy.js"
      };
      const dormant = {
        manifest: { id: "remote.dormant", name: "Dormant", version: "1.0.0", spec: 3, main: "dormant" },
        url: "https://plugins.example/dormant.js"
      };
      const cycA = {
        manifest: {
          id: "remote.cycA",
          name: "CycA",
          version: "1.0.0",
          spec: 3,
          main: "cycA",
          dependencies: { "remote.cycB": ">=1.0.0" }
        },
        url: "https://plugins.example/cycA.js"
      };
      const cycB = {
        manifest: {
          id: "remote.cycB",
          name: "CycB",
          version: "1.0.0",
          spec: 3,
          main: "cycB",
          dependencies: { "remote.cycA": ">=1.0.0" }
        },
        url: "https://plugins.example/cycB.js"
      };
      const cycC = {
        manifest: {
          id: "remote.cycC",
          name: "CycC",
          version: "1.0.0",
          spec: 3,
          main: "cycC",
          dependencies: { "remote.cycA": ">=1.0.0" }
        },
        url: "https://plugins.example/cycC.js"
      };
      const list =
        kind === "boom"
          ? [boom]
          : kind === "deps"
            ? [dependent, dep, leaker, needy, dormant, cycA, cycB, cycC]
            : kind === "guard"
              ? [guardA, guardB]
              : [good, bad];
      return { ok: true, status: 200, text: async () => JSON.stringify({ plugins: list }) };
    }
    if (url.includes("dormant.js")) {
      hostState.dormantFetches++;
      return {
        ok: true,
        status: 200,
        text: async () =>
          "module.exports = function () { return { start: function () {}, stop: function () {} }; };"
      };
    }
    if (url.includes("cyc")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          "module.exports = function () { return { start: function () {}, stop: function () {} }; };"
      };
    }
    if (url.includes("guarda.js")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          "module.exports = function () { return { start: function (ctx) { return ctx.modules.wait(function (m) { return typeof m.sendMessage === 'function'; }).then(function (mod) { ctx.patches.wrap(mod, 'sendMessage', function () { return function () { throw new Error('wrapper boom'); }; }); }); }, stop: function () {} }; };"
      };
    }
    if (url.includes("guardb.js")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          "module.exports = function () { return { start: function (ctx) { return ctx.modules.wait(function (m) { return typeof m.ping === 'function'; }).then(function (mod) { ctx.patches.wrap(mod, 'ping', function (orig) { return function () { const r = orig.apply(null, arguments); throw new Error('after boom'); }; }); }); }, stop: function () {} }; };"
      };
    }
    if (url.includes("dep.js")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          "module.exports = function () { return { start: function () { __mock.startOrder.push('remote.dep'); }, stop: function () {} }; };"
      };
    }
    if (url.includes("dependent.js")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          "module.exports = function () { return { start: function () { __mock.startOrder.push('remote.dependent'); }, stop: function () {} }; };"
      };
    }
    if (url.includes("leaker.js")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          "globalThis.plugin = function () { return { start: function () {}, stop: function () {} }; }; throw new Error('leak');"
      };
    }
    if (url.includes("needy.js")) {
      return { ok: true, status: 200, text: async () => "void 0;" };
    }
    if (url.includes("good.js")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          "module.exports = function () { return { start: function (ctx) { __mock.remoteStarted++; __mock.settingGreeting = ctx.settings.get('greeting'); __mock.settingLoud = ctx.settings.get('loud'); __mock.scopedLeak = ctx.storage.get('nyosu.recovery'); ctx.storage.set('own', '1'); }, stop: function () {} }; };"
      };
    }
    if (url.includes("boom.js")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          "module.exports = function () { return { start: function () { throw new Error('boom'); }, stop: function () { __mock.remoteStopped++; } }; };"
      };
    }
    return { ok: true, status: 200, text: async () => "{}" };
  };
}

function makeContext(kind) {
  const timerDelays = [];
  const sandbox = {
    console,
    Event,
    setTimeout: (fn, ms, ...args) => {
      timerDelays.push(ms);
      return setTimeout(fn, ms, ...args);
    },
    clearTimeout
  };
  if (kind !== "empty") sandbox.fetch = makeFetch(kind);
  const context = vm.createContext(sandbox);
  return { context, sandbox, timerDelays };
}

function run(context, code) {
  return vm.runInContext(code, context);
}

async function scenarioNormal() {
  const { context, sandbox, timerDelays } = makeContext("normal");
  const bootStart = Date.now();
  run(context, METRO_SRC);
  run(context, bundleCode);
  run(context, "globalThis.__d = globalThis.__mockDefine; globalThis.__r = globalThis.__mockRequire;");
  run(context, MODULES_SRC);

  const nyosu = await waitFor(() => sandbox.nyosu?.controller && sandbox.nyosu);
  const bootMs = Date.now() - bootStart;
  check("normal: boot completes", !!nyosu);
  if (!nyosu) return;
  const controller = nyosu.controller;

  check("normal: __r passes through untouched", run(context, "globalThis.__r === globalThis.__mockRequire"));
  check("normal: registry populated from executed modules", nyosu.registrySize() >= 7);
  check("normal: metro module table harvested via __c", run(context, "globalThis.__mockClearCalls") > 0);

  const mock = sandbox.__mock;
  const messages = run(context, "__mockRequire(2)");
  messages.sendMessage("100", "hello", {});
  const first = mock.sent[mock.sent.length - 1];
  check("normal: messagefix adds nonce", typeof first?.options?.nonce === "string" && /^\d+$/.test(first.options.nonce));
  messages.sendMessage("100", "again", { nonce: "keepme" });
  const second = mock.sent[mock.sent.length - 1];
  check("normal: messagefix keeps existing nonce", second?.options?.nonce === "keepme");

  let scienceBlocked = false;
  try {
    await sandbox.fetch("https://discord.com/api/v10/science");
  } catch {
    scienceBlocked = true;
  }
  check("normal: science requests blocked", scienceBlocked);
  let sentryBlocked = false;
  try {
    await sandbox.fetch("https://o1.ingest.us.sentry.io/api/123/envelope/");
  } catch {
    sentryBlocked = true;
  }
  check("normal: sentry requests blocked", sentryBlocked);
  const experiments = await sandbox.fetch("https://discord.com/api/v10/experiments");
  check("normal: experiments requests pass", experiments.ok === true);
  const store = await sandbox.fetch("https://discord.com/api/v10/store/skus");
  check("normal: store requests pass", store.ok === true);

  const xhr = run(context, "const x = new XMLHttpRequest(); x.open('POST', 'https://discord.com/api/v10/science'); x.send(); x");
  check(
    "normal: blocked xhr settles with error",
    xhr.__sentNormal === false && xhr.__events.includes("error") && xhr.__events.includes("loadend")
  );
  const xhr2 = run(context, "const y = new XMLHttpRequest(); y.open('GET', 'https://discord.com/api/v10/users/@me'); y.send(); y");
  check("normal: normal xhr passes through", xhr2.__sentNormal === true);
  const xhrReuse = run(context, "const z = new XMLHttpRequest(); z.open('POST', 'https://discord.com/api/v10/science'); z.send(); const blockedState = z.readyState; z.open('GET', 'https://discord.com/api/v10/users/@me'); z.send(); ({ blockedState: blockedState, sentNormal: z.__sentNormal, readyState: z.readyState, status: z.status });");
  check(
    "normal: blocked xhr can be reused without stuck state",
    xhrReuse.blockedState === 4 && xhrReuse.sentNormal === true && xhrReuse.readyState === undefined && xhrReuse.status === undefined
  );
  messages.sendMessage("100", "extra", {}, "keep-this-arg");
  check(
    "normal: messagefix forwards extra arguments",
    mock.sent[mock.sent.length - 1]?.rest?.[0] === "keep-this-arg"
  );

  const installed = await waitFor(() =>
    run(context, "Object.prototype.hasOwnProperty.call(__mockRequire(5).SETTING_RENDERER_CONFIG, 'NYOSUCORD_MAIN')")
  );
  check("normal: settings entry injected", !!installed);
  check(
    "normal: settings config identity is stable",
    run(context, "__mockRequire(5).SETTING_RENDERER_CONFIG === __mockRequire(5).SETTING_RENDERER_CONFIG")
  );
  const sectionsResult = run(context, `
    const createList = __mockRequire(6).createList;
    const config = { sections: [{ label: "アカウント", settings: ["ACCOUNT"] }] };
    const first = createList(config);
    const second = createList(config);
    ({
      first: first.sections.filter((s) => s.label === "Nyosucord").length,
      second: second.sections.filter((s) => s.label === "Nyosucord").length,
      config: config.sections.filter((s) => s.label === "Nyosucord").length
    });
  `);
  check(
    "normal: settings section in first createList result exactly once",
    sectionsResult.first === 1 && sectionsResult.second === 1 && sectionsResult.config === 1
  );

  const colorObject = run(context, "const o = {}; o[Symbol('semantic')] = 'BACKGROUND_PRIMARY'; o");
  const tokens = run(context, "__mockRequire(7)");
  controller.setTheme("nyosu.midnight");
  await waitFor(() => tokens.resolveSemanticColor("dark", colorObject) === "#000000");
  check("normal: theme changes semantic color", tokens.resolveSemanticColor("dark", colorObject) === "#000000");
  controller.setTheme(null);
  check("normal: clearing theme restores color", tokens.resolveSemanticColor("dark", colorObject) === "#111111");
  controller.setTheme("nyosu.sakura");
  const blobAfterTheme = mock.mmkv.get("nyosucord.store.v1") ?? "";
  check("normal: theme choice persisted", blobAfterTheme.includes("nyosu.theme.active"));
  controller.setTheme(null);

  controller.setPluginEnabled("nyosu.messagefix", false);
  const blobAfterToggle = mock.mmkv.get("nyosucord.store.v1") ?? "";
  check("normal: plugin state persisted", blobAfterToggle.includes("nyosu.plugins.state"));
  controller.setPluginEnabled("nyosu.messagefix", true);

  const pluginIds = controller.listPlugins().map((p) => p.id);
  check("normal: remote plugin registered", pluginIds.includes("remote.good"));
  check("normal: remote plugin started", mock.remoteStarted >= 1);
  check("normal: invalid remote plugin rejected", !pluginIds.includes("remote.bad"));

  check(
    "normal: freeze is neutralized",
    run(context, "(() => { const o = {}; Object.freeze(o); o.added = 5; return o.added; })()") === 5
  );

  const neutralized = await waitFor(
    () => run(context, "__mockRequire(8).initSentry !== __mock.origInitSentry"),
    6000
  );
  check("normal: initSentry neutralized", !!neutralized);
  run(context, "__mockRequire(8).initSentry()");
  check("normal: neutralized initSentry does nothing", mock.sentryInit === undefined);
  const trackResult = run(context, "__mockRequire(8).track()");
  check(
    "normal: track neutralized to resolved promise",
    mock.trackCalled === undefined && !!trackResult && typeof trackResult.then === "function"
  );

  const textColorObject = run(context, "const o2 = {}; o2[Symbol('semantic')] = 'TEXT_PRIMARY'; o2");
  controller.setTheme("nyosu.midnight");
  await waitFor(() => tokens.resolveSemanticColor("dark", textColorObject) === "#F2F3F5");
  check(
    "normal: semantic fallback maps new name to old key",
    tokens.resolveSemanticColor("dark", textColorObject) === "#F2F3F5"
  );
  controller.setTheme(null);

  const settingEntries = controller.listPluginSettings("remote.good");
  check("normal: plugin settings declared", settingEntries.length === 3);
  check(
    "normal: plugin setting defaults resolved",
    settingEntries.find((s) => s.key === "greeting")?.value === "hello" &&
      settingEntries.find((s) => s.key === "loud")?.value === false &&
      settingEntries.find((s) => s.key === "mode")?.value === "a"
  );
  check(
    "normal: plugin ctx.settings returns defaults",
    mock.settingGreeting === "hello" && mock.settingLoud === false
  );
  check("normal: plugin storage is scoped", mock.scopedLeak === null);
  const blobAfterOwn = mock.mmkv.get("nyosucord.store.v1") ?? "";
  check("normal: plugin storage written under its prefix", blobAfterOwn.includes("plugin.remote%2Egood.own"));
  controller.setPluginSetting("remote.good", "greeting", "hi");
  check(
    "normal: plugin setting updated via controller",
    controller.listPluginSettings("remote.good").find((s) => s.key === "greeting")?.value === "hi"
  );
  controller.setPluginSetting("remote.good", "mode", "zzz");
  check(
    "normal: invalid select value rejected",
    controller.listPluginSettings("remote.good").find((s) => s.key === "mode")?.value === "a"
  );
  controller.setPluginSetting("remote.good", "mode", "b");
  check(
    "normal: valid select value accepted",
    controller.listPluginSettings("remote.good").find((s) => s.key === "mode")?.value === "b"
  );
  check("normal: version exposed", typeof controller.version === "string" && controller.version.length > 0);
  check("normal: not in safe mode", controller.safeMode === false);
  check("normal: timer count stays small", timerDelays.length <= 16);
  check("normal: boot time bounded", bootMs < 9000);
  console.log(`INFO normal: timers=${timerDelays.length} bootMs=${bootMs} registrySize=${nyosu.registrySize()}`);
}

async function scenarioEmpty() {
  const { context, sandbox } = makeContext("empty");
  let evalThrew = false;
  try {
    run(context, bundleCode);
  } catch {
    evalThrew = true;
  }
  check("empty: bundle eval does not throw", !evalThrew);
  const nyosu = await waitFor(() => sandbox.nyosu?.controller && sandbox.nyosu, 9000);
  check("empty: boot completes with no modules", !!nyosu);
  check(
    "empty: plugin list still works",
    !!nyosu && nyosu.controller.listPlugins().some((p) => p.id === "nyosu.messagefix")
  );
}

async function scenarioBoom() {
  const { context, sandbox } = makeContext("boom");
  run(context, METRO_SRC);
  run(context, bundleCode);
  run(context, "globalThis.__d = globalThis.__mockDefine; globalThis.__r = globalThis.__mockRequire;");
  run(context, MODULES_SRC);
  const nyosu = await waitFor(() => sandbox.nyosu?.controller && sandbox.nyosu);
  check("boom: boot completes despite failing plugin", !!nyosu);
  if (!nyosu) return;
  await waitFor(() => nyosu.failed.includes("remote.boom"), 4000);
  check("boom: failing plugin recorded as failed", nyosu.failed.includes("remote.boom"));
  check("boom: other plugins still started", nyosu.started.includes("nyosu.messagefix"));
  const mock = sandbox.__mock;
  check("boom: stop attempted after failed start", mock.remoteStopped >= 1);
}

async function scenarioDeps() {
  const { context, sandbox } = makeContext("deps");
  run(context, METRO_SRC);
  run(
    context,
    `__mock.mmkv.set("nyosucord.store.v1", JSON.stringify({ "nyosu.plugins.state": JSON.stringify({ "remote.dormant": false }) }));`
  );
  run(context, bundleCode);
  run(context, "globalThis.__d = globalThis.__mockDefine; globalThis.__r = globalThis.__mockRequire;");
  run(context, MODULES_SRC);
  const nyosu = await waitFor(() => sandbox.nyosu?.controller && sandbox.nyosu);
  check("deps: boot completes", !!nyosu);
  if (!nyosu) return;
  const mock = sandbox.__mock;
  await waitFor(() => mock.startOrder.includes("remote.dependent"), 6000);
  await waitFor(() => nyosu.failed.includes("remote.needy"), 6000);
  const pluginIds = nyosu.controller.listPlugins().map((p) => p.id);
  check("deps: dependency registered", pluginIds.includes("remote.dep"));
  check("deps: dependent registered despite listed first", pluginIds.includes("remote.dependent"));
  check(
    "deps: dependency started before dependent",
    mock.startOrder.indexOf("remote.dep") >= 0 &&
      mock.startOrder.indexOf("remote.dep") < mock.startOrder.indexOf("remote.dependent")
  );
  check(
    "deps: throwing plugin fails to start",
    !nyosu.started.includes("remote.leaker") && nyosu.failed.includes("remote.leaker")
  );
  check(
    "deps: stale global export not adopted",
    !nyosu.started.includes("remote.needy") && nyosu.failed.includes("remote.needy")
  );
  check("deps: disabled plugin manifest is listed", pluginIds.includes("remote.dormant"));
  check("deps: disabled plugin code is never fetched", hostState.dormantFetches === 0);
  check("deps: disabled plugin not started", !nyosu.started.includes("remote.dormant"));
  check(
    "deps: circular plugins rejected",
    !pluginIds.includes("remote.cycA") && !pluginIds.includes("remote.cycB")
  );
  check("deps: dependent of circular plugin rejected", !pluginIds.includes("remote.cycC"));
}

async function scenarioGuard() {
  const { context, sandbox } = makeContext("guard");
  run(context, METRO_SRC);
  run(context, bundleCode);
  run(context, "globalThis.__d = globalThis.__mockDefine; globalThis.__r = globalThis.__mockRequire;");
  run(context, MODULES_SRC);
  const nyosu = await waitFor(() => sandbox.nyosu?.controller && sandbox.nyosu);
  check("guard: boot completes", !!nyosu);
  if (!nyosu) return;
  await waitFor(
    () => nyosu.started.includes("guard.a") && nyosu.started.includes("guard.b"),
    6000
  );
  const mock = sandbox.__mock;
  const messages = run(context, "__mockRequire(2)");
  const before = mock.sent.length;
  let threw = false;
  let result;
  try {
    result = messages.sendMessage("100", "guarded", {});
  } catch {
    threw = true;
  }
  check("guard: wrapper throwing before delegating falls back to original", !threw && result === "ok");
  check("guard: original called exactly once on fallback", mock.sent.length === before + 1);
  const pingMod = run(context, "__mockRequire(9)");
  let pingThrew = false;
  try {
    pingMod.ping();
  } catch {
    pingThrew = true;
  }
  check("guard: wrapper throwing after delegating propagates", pingThrew);
  check("guard: no double call when delegating wrapper throws", (mock.pingCalls ?? 0) === 1);
}

async function scenarioLate() {
  const { context, sandbox } = makeContext("normal");
  // Metro globals exist before the bundle loads (the loader still injects
  // before the host bundle registers or runs its modules, so definitions
  // and executions after this point are the supported path).
  run(context, METRO_SRC);
  run(context, "globalThis.__d = globalThis.__mockDefine; globalThis.__r = globalThis.__mockRequire;");
  run(context, bundleCode);
  run(context, MODULES_SRC);
  const nyosu = await waitFor(() => sandbox.nyosu?.controller && sandbox.nyosu);
  check("late: boot completes when metro already loaded", !!nyosu);
  if (!nyosu) return;
  check("late: registry populated", nyosu.registrySize() >= 7);
  const messages = run(context, "__mockRequire(2)");
  messages.sendMessage("100", "late", {});
  const mock = sandbox.__mock;
  const last = mock.sent[mock.sent.length - 1];
  check("late: messagefix works", typeof last?.options?.nonce === "string" && last.options.nonce.length > 0);
}

const rejections = [];
process.on("unhandledRejection", (cause) => rejections.push(cause));

await scenarioNormal();
await scenarioEmpty();
await scenarioBoom();
await scenarioDeps();
await scenarioGuard();
await scenarioLate();
check("global: no unhandled rejections leaked", rejections.length === 0);
if (rejections.length > 0) console.log("INFO rejections:", rejections);

console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
if (failures.length > 0) console.log("FAILED:", failures.join(" | "));
process.exit(failed > 0 ? 1 : 0);
