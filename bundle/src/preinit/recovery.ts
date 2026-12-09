import type { KeyValueStorage } from "../lib/storage";

const KEY = "nyosu.recovery";

export interface RecoveryState {
  failures: number;
  safeMode: boolean;
  lastFailureAt: number;
}

const THRESHOLD = 3;

function read(storage: KeyValueStorage): RecoveryState {
  try {
    const raw = storage.get(KEY);
    if (!raw) return { failures: 0, safeMode: false, lastFailureAt: 0 };
    const parsed = JSON.parse(raw) as Partial<RecoveryState>;
    return {
      failures: typeof parsed.failures === "number" ? parsed.failures : 0,
      safeMode: parsed.safeMode === true,
      lastFailureAt: typeof parsed.lastFailureAt === "number" ? parsed.lastFailureAt : 0
    };
  } catch {
    return { failures: 0, safeMode: false, lastFailureAt: 0 };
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

  constructor(private storage: KeyValueStorage) {
    this.state = read(storage);
  }

  get safeMode(): boolean {
    return this.state.safeMode;
  }

  get persistent(): boolean {
    return this.storage.persistent !== false;
  }

  recordFailure(): void {
    const failures = this.state.failures + 1;
    this.state = {
      failures,
      safeMode: this.state.safeMode || failures >= THRESHOLD,
      lastFailureAt: Date.now()
    };
    write(this.storage, this.state);
  }

  recordSuccess(): void {
    if (this.state.failures === 0 && !this.state.safeMode) return;
    this.state = { failures: 0, safeMode: false, lastFailureAt: this.state.lastFailureAt };
    write(this.storage, this.state);
  }
}
