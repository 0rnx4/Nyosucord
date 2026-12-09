import type { PluginFactory, PluginManifest } from "../init/plugins";
import type { ModuleRegistry } from "../lib/modules";

export const messageFixManifest: PluginManifest = {
  id: "nyosu.messagefix",
  name: "MessageFix",
  version: "1.0.0",
  spec: 4,
  main: "messagefix",
  requires: { api: "^1.0.0" }
};

interface MessageOptions {
  nonce?: string;
  [key: string]: unknown;
}

type SendMessage = (channelId: string, message: unknown, options?: MessageOptions) => unknown;

function nextNonce(): string {
  const time = BigInt(Date.now()) - 1420070400000n;
  const random = BigInt(Math.floor(Math.random() * 4096));
  return ((time << 22n) | random).toString();
}

export function createMessageFix(modules: ModuleRegistry): PluginFactory {
  return () => {
    let stopped = false;
    return {
      start(ctx) {
        stopped = false;
        void modules
          .wait((m) => typeof m["sendMessage"] === "function")
          .then((mod) => {
            if (stopped) return;
            ctx.patches.wrap(mod, "sendMessage", (original) => {
              const send = original as SendMessage;
              return ((channelId: string, message: unknown, options?: MessageOptions) => {
                const next: MessageOptions = { ...(options ?? {}) };
                if (!next.nonce) next.nonce = nextNonce();
                return send(channelId, message, next);
              }) as typeof original;
            });
            ctx.logger.info("messagefix active");
          });
      },
      stop() {
        stopped = true;
      }
    };
  };
}
