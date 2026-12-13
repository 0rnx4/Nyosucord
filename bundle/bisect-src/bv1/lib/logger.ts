export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, cause?: unknown): void;
}

export function createLogger(scope: string): Logger {
  const prefix = `[nyosu:${scope}]`;
  const emit = (method: "log" | "warn" | "error", args: unknown[]): void => {
    try {
      const fn = console?.[method];
      if (typeof fn === "function") fn.call(console, prefix, ...args);
    } catch {
      // A broken/replaced console must never break boot or error handling.
    }
  };
  return {
    info: (message) => emit("log", [message]),
    warn: (message) => emit("warn", [message]),
    error: (message, cause) => emit("error", [message, cause ?? ""])
  };
}
