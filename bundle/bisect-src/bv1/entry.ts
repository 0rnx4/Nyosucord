import { ModuleRegistry } from "./lib/modules";
import { VERSION } from "./lib/version";
import { installBridge } from "./metro/bridge";

const registry = new ModuleRegistry();

try {
  installBridge(registry);
} catch {
}

const g = globalThis as unknown as { nyosu: Record<string, unknown> };
g.nyosu = {
  ...(g.nyosu ?? {}),
  version: VERSION,
  bisect: "bridge-only",
  registrySize: () => registry.size
};
