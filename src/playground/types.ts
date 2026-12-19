/**
 * Night Shift demonstration fixture only. This isolated playground uses synthetic
 * data and deliberately incorrect temporal logic. It is not wired into Omega
 * and must not be used for real billing, scheduling, or authentication.
 */
export interface Subscription {
  readonly startedAt: Date;
}

export interface DailyJob {
  readonly lastRunAt: Date;
  /** IANA zone in which the daily job should keep its local wall-clock time. */
  readonly timeZone: string;
}

/** An expiry timestamp only; no session token or credentials. */
export interface DemoSession {
  readonly expiresAt: Date;
}
