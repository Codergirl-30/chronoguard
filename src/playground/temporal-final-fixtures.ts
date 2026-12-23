const billion = 1_000_000_000n;
const min = -(1n << 63n) + 1n;
const max = (1n << 63n) - 1n;
const withinRange = (value: bigint) => value >= min && value <= max;
const floor = (value: bigint, unit: bigint) => value / unit - (value % unit < 0n ? 1n : 0n);

export function checkedGapShift(wall: string, shift: bigint, offset: bigint, rule: string) {
  const shifted = BigInt(Date.parse(wall)) * 1_000_000n + shift;
  if (rule !== "legacy" && !withinRange(shifted)) return "OutOfBoundsDatetime";
  const utc = shifted - offset;
  if (rule === "check-both" && !withinRange(utc)) return "OutOfBoundsDatetime";
  const wrapped = BigInt.asIntN(64, utc);
  const whole = floor(wrapped, billion);
  return `${new Date(Number(whole * 1000n)).toISOString().slice(0, 19)}.${String(wrapped - whole * billion).padStart(9, "0")}`;
}

export function transitionCacheOffset(query: bigint, fallback: number, leading: number, rule: string) {
  // Minimal Eastern transition table: a pre-range zic entry and the first representable transition.
  const rows = [[-(1n << 59n), leading], [-2_717_650_800n, -18_000]] as const;
  const entries: [bigint, number][] = [[min, fallback]];
  for (const [seconds, offset] of rows) {
    const ns = seconds * billion;
    if (rule !== "legacy" && ns < min) {
      if (rule === "carry-leading-offset") entries[0][1] = offset;
    } else entries.push([BigInt.asIntN(64, ns), offset]);
  }
  let lo = 0, hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid][0] <= query) lo = mid + 1;
    else hi = mid;
  }
  return String(entries[Math.max(0, lo - 1)][1]);
}

export function distantBrusselsHour(input: string, rule: string) {
  const date = new Date(input);
  const cutoff = rule === "legacy" ? 2100 : 2263;
  if (rule !== "rule-fallback" && date.getUTCFullYear() >= cutoff) return String((date.getUTCHours() + 1) % 24).padStart(2, "0");
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Brussels", hour: "2-digit", hourCycle: "h23" }).format(date);
}

export function nanosecondDowncast(value: bigint, rule: string) {
  return String(rule === "legacy" ? value / 1000n : rule === "float-floor" ? BigInt(Math.floor(Number(value) / 1000)) : floor(value, 1000n));
}

export function wireTimestamp(value: bigint, unit: bigint, rule: string) {
  return String(rule === "legacy" || (rule === "fix-ns-only" && unit !== 1n) ? BigInt(Math.trunc(Number(value) / Number(unit))) : floor(value, unit));
}

export function missedWeekdaySlot(first: string, second: string, cutoff: string, rule: string) {
  const from = Date.parse(first), next = Date.parse(second), to = Date.parse(cutoff);
  const stride = next - from;
  if (!Number.isFinite(stride) || stride <= 0 || !Number.isFinite(to) || to - from > 10 * 86_400_000) throw new RangeError("Use a ten-day fixture.");
  if (to < from) return null;
  if (rule === "legacy") return new Date(from + Math.floor((to - from) / stride) * stride).toISOString();
  const cursor = new Date(from);
  cursor.setUTCHours(0, 0, 0, 0);
  let latest: number | undefined;
  for (; cursor.getTime() <= to; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    if (rule === "exact-weekday-slots" && (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6)) continue;
    for (const hour of [6, 10, 14]) {
      const scheduled = cursor.getTime() + hour * 3_600_000 + 1_800_000;
      if (from <= scheduled && scheduled <= to) latest = scheduled;
    }
  }
  return latest === undefined ? null : new Date(latest).toISOString();
}

export function compactClock(input: string, rule: string) {
  const match = /^(\d{3,4}) (AM|PM)$/.exec(input);
  if (!match || match[0] !== input) return "parse error";
  const [, digits, meridiem] = match;
  const prefix = Number(digits.slice(0, 2));
  const width = rule === "fixed-minute-width" ? digits.length - 2 : rule === "bound-hour-token" && prefix > 12 ? 1 : 2;
  const h = Number(digits.slice(0, width)), minutes = digits.slice(width);
  if (h < 1 || h > 12) return "hour out of range";
  if (minutes.length !== 2 || Number(minutes) > 59) return "parse error";
  return `${String(h % 12 + (meridiem === "PM" ? 12 : 0)).padStart(2, "0")}:${minutes}`;
}
