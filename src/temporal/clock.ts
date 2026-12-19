export interface Clock {
  now(): Date;
}

/** A per-instance clock for deterministic tests; never reads or changes the OS clock. */
export class ManualClock implements Clock {
  private epochMs: number;

  constructor(initialTime: Date) {
    this.epochMs = initialTime.getTime();
  }

  now(): Date {
    return new Date(this.epochMs);
  }

  advanceBy(milliseconds: number): void {
    this.epochMs += milliseconds;
  }
}
