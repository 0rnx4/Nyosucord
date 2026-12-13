import type { KeyValueStorage } from "../lib/storage";

const KEY = "nyosu.recovery";

export interface RecoveryState {
  failures: number;
  safeMode: boolean;
  lastFailureAt: number;
  pendingBoot: boolean;
}

const THRESHOLD = 3;
const FAILURE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

function sanitize(parsed: Partial<RecoveryState>): RecoveryState {
  const failures =
    typeof parsed.failures === "number" && Number.isFinite(parsed.failures)
      ? Math.min(100, Math.max(0, Math.floor(parsed.failures)))
      : 0;
  const lastFailureAt =
    typeof parsed.lastFailureAt === "number" &&
    Number.isFinite(parsed.lastFailureAt) &&
    parsed.lastFailureAt > 0
      ? parsed.lastFailureAt
      : 0;
  const safeMode = parsed.safeMode === true;
  const pendingBoot = parsed.pendingBoot === true;
  // Old, isolated failures must not accumulate across months into safe mode.
  const expired =
    !safeMode &&
    !pendingBoot &&
    lastFailureAt > 0 &&
    Date.now() - lastFailureAt > FAILURE_EXPIRY_MS;
  return {
    failures: expired ? 0 : failures,
    safeMode,
    lastFailureAt,
    pendingBoot
  };
}

function read(storage: KeyValueStorage): RecoveryState {
  try {
    const raw = storage.get(KEY);
    if (!raw) return { failures: 0, safeMode: false, lastFailureAt: 0, pendingBoot: false };
    const parsed = JSON.parse(raw) as Partial<RecoveryState>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { failures: 0, safeMode: false, lastFailureAt: 0, pendingBoot: false };
    }
    return sanitize(parsed);
  } catch {
    return { failures: 0, safeMode: false, lastFailureAt: 0, pendingBoot: false };
  }
}

function write(storage: KeyValueStorage, state: RecoveryState): void {
  try {
    storage.set(KEY, JSON.stringify(state));
  } catch {
  }
}

export class Recovery {
  private state: RecoveryState;
  private countedThisBoot = false;

  constructor(private storage: KeyValueStorage) {
    this.state = read(storage);
  }

  get safeMode(): boolean {
    return this.state.safeMode;
  }

  get persistent(): boolean {
    return this.storage.persistent !== false;
  }

  /**
   * Mark the start of a boot attempt before any risky work. If the process
   * dies hard during boot, the failure is already recorded; a caught
   * exception alone would never trip crash-loop protection.
   */
  beginBoot(): void {
    if (this.countedThisBoot) return;
    this.countedThisBoot = true;
    if (this.state.safeMode || this.state.failures >= THRESHOLD) {
      this.state = { ...this.state, safeMode: true, pendingBoot: true };
    } else {
      const failures = this.state.failures + 1;
      this.state = {
        failures,
        safeMode: false,
        lastFailureAt: Date.now(),
        pendingBoot: true
      };
    }
    write(this.storage, this.state);
  }

  recordFailure(): void {
    if (this.countedThisBoot) {
      // beginBoot already counted this attempt; do not double-count.
      this.state = {
        ...this.state,
        safeMode: this.state.safeMode || this.state.failures >= THRESHOLD,
        lastFailureAt: Date.now(),
        pendingBoot: false
      };
    } else {
      const failures = this.state.failures + 1;
      this.state = {
        failures,
        safeMode: this.state.safeMode || failures >= THRESHOLD,
        lastFailureAt: Date.now(),
        pendingBoot: false
      };
    }
    write(this.storage, this.state);
  }

  recordSuccess(): void {
    if (this.state.failures === 0 && !this.state.safeMode && !this.state.pendingBoot) return;
    this.state = {
      failures: 0,
      safeMode: false,
      lastFailureAt: this.state.lastFailureAt,
      pendingBoot: false
    };
    write(this.storage, this.state);
  }
}
