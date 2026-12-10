export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, cause?: unknown): void;
}

export function createLogger(scope: string): Logger {
  const prefix = `[nyosu:${scope}]`;
  return {
    info: (message) => console.log(prefix, message),
    warn: (message) => console.warn(prefix, message),
    error: (message, cause) => console.error(prefix, message, cause ?? "")
  };
}
