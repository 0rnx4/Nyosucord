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

type SendMessage = (
  this: unknown,
  channelId: string,
  message: unknown,
  options?: MessageOptions
) => unknown;

let nonceCounter: number | null = null;

function nextNonce(): string {
  const elapsed = Date.now() - 1420070400000;
  const time = BigInt(elapsed > 0 ? elapsed : 0);
  if (nonceCounter === null) nonceCounter = Math.floor(Math.random() * 4194304);
  nonceCounter = (nonceCounter + 1) % 4194304;
  return ((time << BigInt(22)) | BigInt(nonceCounter)).toString();
}

export function createMessageFix(modules: ModuleRegistry, waitTimeoutMs = 30000): PluginFactory {
  return () => {
    let stopped = false;
    return {
      start(ctx) {
        stopped = false;
        modules
          .wait((m) => typeof m["sendMessage"] === "function", waitTimeoutMs)
          .then((mod) => {
            if (stopped) return;
            ctx.patches.wrap(mod, "sendMessage", (original) => {
              const send = original as SendMessage;
              return function (
                this: unknown,
                channelId: string,
                message: unknown,
                options?: MessageOptions
              ) {
                let next: MessageOptions | undefined;
                try {
                  next = { ...(options ?? {}) };
                  if (!next.nonce) next.nonce = nextNonce();
                } catch {
                  next = undefined;
                }
                return send.call(this, channelId, message, next ?? options);
              } as typeof original;
            });
            ctx.logger.info("messagefix active");
          })
          .catch((cause: unknown) => {
            if (stopped) return;
            const detail = cause instanceof Error ? cause.message : String(cause);
            ctx.logger.warn(`messagefix inactive: ${detail}`);
          });
      },
      stop() {
        stopped = true;
      }
    };
  };
}
