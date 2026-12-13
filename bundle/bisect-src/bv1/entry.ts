import { ModuleRegistry } from "./lib/modules";
import { VERSION } from "./lib/version";
import { installBridge } from "./metro/bridge";

// Bisect stage 1: bridge only. Everything else is the fixed main code,
// but none of it runs in this stage.
let registry = new ModuleRegistry();
try {
  registry = installBridge(registry).registry;
} catch {
}

const g = globalThis as unknown as { nyosu: Record<string, unknown> };
g.nyosu = {
  ...(g.nyosu ?? {}),
  version: VERSION,
  bisect: "bridge-only",
  registrySize: () => registry.size
};
