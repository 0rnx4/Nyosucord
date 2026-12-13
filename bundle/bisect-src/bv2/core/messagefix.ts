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
  options?: MessageOptions,
  ...rest: unknown[]
) => unknown;

let nonceCounter: number | null = null;

/** Decimal-string snowflake: (elapsedMs << 22) | counter, without BigInt. */
function nextNonce(): string {
  const elapsed = Math.max(0, Date.now() - 1420070400000);
  if (nonceCounter === null) nonceCounter = Math.floor(Math.random() * 4194304);
  nonceCounter = (nonceCounter + 1) % 4194304;
  // Multiply the decimal string by 2^22, then add the counter.
  const digits = String(elapsed).split("").map((ch) => ch.charCodeAt(0) - 48);
  let carry = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    const value = digits[i]! * 4194304 + carry;
    digits[i] = value % 10;
    carry = Math.floor(value / 10);
  }
  while (carry > 0) {
    digits.unshift(carry % 10);
    carry = Math.floor(carry / 10);
  }
  let remaining = nonceCounter;
  for (let i = digits.length - 1; i >= 0 && remaining > 0; i--) {
    const value = digits[i]! + (remaining % 10);
    digits[i] = value % 10;
    remaining = Math.floor(remaining / 10) + Math.floor(value / 10);
  }
  while (remaining > 0) {
    digits.unshift(remaining % 10);
    remaining = Math.floor(remaining / 10);
  }
  return digits.join("");
}

function isPlainOptions(value: unknown): value is MessageOptions {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function createMessageFix(modules: ModuleRegistry, waitTimeoutMs = 30000): PluginFactory {
  return () => {
    let generation = 0;
    return {
      start(ctx) {
        const mine = ++generation;
        modules
          .wait((m) => typeof m["sendMessage"] === "function", waitTimeoutMs)
          .then((mod) => {
            if (mine !== generation) return;
            const before = mod["sendMessage"];
            ctx.patches.wrap(mod, "sendMessage", (original) => {
              const send = original as SendMessage;
              return function (
                this: unknown,
                channelId: string,
                message: unknown,
                options?: MessageOptions,
                ...rest: unknown[]
              ) {
                let next: MessageOptions | undefined;
                try {
                  if (options === undefined || options === null) {
                    next = { nonce: nextNonce() };
                  } else if (isPlainOptions(options)) {
                    next = { ...options };
                    if (!next.nonce) next.nonce = nextNonce();
                  }
                } catch {
                  next = undefined;
                }
                return send.call(this, channelId, message, next ?? options, ...rest);
              } as typeof original;
            });
            if (mod["sendMessage"] === before) {
              ctx.logger.warn("messagefix inactive: sendMessage could not be patched");
              return;
            }
            ctx.logger.info("messagefix active");
          })
          .catch((cause: unknown) => {
            if (mine !== generation) return;
            const detail = cause instanceof Error ? cause.message : String(cause);
            ctx.logger.warn(`messagefix inactive: ${detail}`);
          });
      },
      stop() {
        generation++;
      }
    };
  };
}
