import type { Subscription } from "./types.js";

/**
 * Demo only. Renewal is anchored to the original UTC day and time. If the
 * target month has no such day, the intended policy is its last UTC day.
 */
export function monthlyRenewalAt(subscription: Subscription, monthsFromStart = 1): Date {
  const renewal = new Date(subscription.startedAt.getTime());
  // Seeded bug: Date normalizes February 31 into March instead of clamping it.
  renewal.setUTCMonth(renewal.getUTCMonth() + monthsFromStart);
  return renewal;
}
