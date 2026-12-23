// Synthetic contracts only. No upstream code, live billing, or auth state.
const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const parts = (ms: number, zone: string) => {
  const values = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(ms);
  const get = (type: string) => Number(values.find(value => value.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"), ms % 1000);
};

function monthAt(ms: number, count: number) {
  const value = new Date(ms);
  const anchor = value.getUTCDate();
  value.setUTCDate(1);
  value.setUTCMonth(value.getUTCMonth() + count);
  const last = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0)).getUTCDate();
  value.setUTCDate(Math.min(anchor, last));
  return value.getTime();
}

export function renewal(anchor: string, periods: number, rule: "rolling" | "anchor") {
  let ms = Date.parse(anchor);
  if (rule === "anchor") return iso(monthAt(ms, periods));
  for (let n = 0; n < periods; n++) ms = monthAt(ms, 1);
  return iso(ms);
}

export function expiry(start: string, count: number, unit: "month" | "day", zone: string,
  rule: "utc" | "fixed-offset" | "resolve-target") {
  const ms = Date.parse(start);
  // Legacy expiration used UTC calendar arithmetic for months and elapsed time for days.
  if (rule === "utc") {
    if (unit === "day") return iso(ms + count * day);
    const value = new Date(ms);
    value.setUTCMonth(value.getUTCMonth() + count);
    return value.toISOString();
  }
  const local = parts(ms, zone);
  const target = unit === "day" ? local + count * day : monthAt(local, count);
  if (rule === "fixed-offset") return iso(target - (local - ms));
  // Bounded resolver for the tested modern zones; reject unsupported gaps/folds instead of guessing.
  const samples = [target - day, target, target + day];
  const offsets = [...new Set(samples.map(sample => parts(sample, zone) - sample))];
  const choices = offsets.map(offset => target - offset).filter(candidate => parts(candidate, zone) === target);
  if (choices.length !== 1) return null;
  return iso(choices[0]);
}

// Bounded scheduler for the synthetic five-minute wall-clock rule.
export function lordHoweOccurrences(start: string, stop: string, skipWholeHour: boolean) {
  const zone = "Australia/Lord_Howe";
  const step = 60_000;
  const from = Date.parse(start);
  const result: string[] = [];
  for (let instant = from + step; instant <= Date.parse(stop); instant += step) {
    const local = parts(instant, zone);
    const date = new Date(local);
    if (skipWholeHour && date.getUTCHours() === 2 && local - instant > parts(from, zone) - from) continue;
    if (date.getUTCMinutes() % 5 === 0) result.push(iso(instant));
  }
  return result.join(", ");
}

// Bounded minute-aligned daily fixture, not a general cron implementation.
export function dailyOccurrence(start: string, stop: string, wall: string, zone: string,
  rule: "legacy" | "exact-only" | "catch-gap") {
  const minute = 60_000;
  const from = Date.parse(start), end = Date.parse(stop), target = Date.parse(wall);
  if (![from, end, target].every(n => Number.isFinite(n) && n % minute === 0) || end <= from || end - from > day) {
    throw new RangeError("Use minute-aligned instants and a window of at most one day.");
  }
  let previous = parts(from, zone);
  let gap: { instant: number; duration: number; containsTarget: boolean } | undefined;
  for (let instant = from + minute; instant <= end; instant += minute) {
    const local = parts(instant, zone);
    const jump = local - previous - minute;
    if (jump > 0) {
      gap = { instant, duration: jump, containsTarget: previous < target && target < local };
      if (gap.containsTarget && rule === "catch-gap") return iso(instant);
    }
    // Model the reported half-hour early alias, not the upstream implementation.
    if (rule === "legacy" && gap?.duration === 30 * minute && instant < gap.instant + 60 * minute &&
        (local === target || (gap.containsTarget && local === target + gap.duration))) {
      const early = instant - gap.duration;
      return (early > from ? [early, instant] : [instant]).map(iso).join(", ");
    }
    if (local === target) return iso(instant);
    previous = local;
  }
  return null;
}

// These fixtures model one reported behavior each; they do not implement the upstream APIs.
export function invoiceEnd(month: string, proposed: number, anchor: number, rule: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const chosen = rule === "legacy" ? (proposed < anchor && anchor <= last ? anchor : proposed) :
    rule === "copy-anchor" ? anchor : Math.min(anchor, last);
  return iso(Date.UTC(year, monthNumber - 1, chosen)).slice(0, 10);
}

export function offsetTimestamp(input: string, rule: string) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?)(Z|([+-])(\d\d):(\d\d)(?::(\d\d))?)$/.exec(input);
  if (!match || match[0] !== input) return null;
  const [, label, offset, sign, h = "0", m = "0", s = "0"] = match;
  const utc = Date.parse(`${label}Z`);
  if (!Number.isFinite(utc) || iso(utc).slice(0, label.length) !== label) return null;
  const hours = Number(h), minutes = Number(m), seconds = Number(s);
  if (rule !== "legacy" && (hours > 23 || minutes > 59 || (rule === "all-components" && seconds > 59))) return null;
  const delta = offset === "Z" ? 0 : (hours * 3600 + minutes * 60 + seconds) * (sign === "-" ? -1 : 1);
  return iso(utc - delta * 1000);
}

export function intervalDuration(start: string, stop: string, rule: string) {
  const from = new Date(start), to = new Date(stop);
  let months = 12 * (to.getUTCFullYear() - from.getUTCFullYear()) + to.getUTCMonth() - from.getUTCMonth();
  const dayOfMonth = to.getUTCDate();
  const landsAtMonthEnd = new Date(to.getTime() + day).getUTCDate() === 1;
  const incomplete = rule === "legacy" ? !(months === 1 && landsAtMonthEnd) && dayOfMonth < from.getUTCDate() :
    rule === "date-only" ? renewal(start, months, "anchor").slice(0, 10) > stop.slice(0, 10) :
    Date.parse(renewal(start, months, "anchor")) > to.getTime();
  if (months > 0 && incomplete) months--;
  let left = (to.getTime() - Date.parse(renewal(start, months, "anchor"))) / 60_000;
  const days = Math.trunc(left / 1440);
  left -= days * 1440;
  const hours = Math.trunc(left / 60);
  return `${months}m ${days}d ${hours}h ${left - hours * 60}min`;
}

export function nextFoldLabel(cursor: string, wall: string, zone: string, rule: string) {
  const target = Date.parse(wall), from = Date.parse(cursor);
  const samples = [target - day, target, target + day];
  const aliases = [...new Set(samples.map(ms => target - (parts(ms, zone) - ms)))].filter(ms => parts(ms, zone) === target).sort((a, b) => a - b);
  const next = rule === "legacy" ? aliases[0] : rule === "discard-earliest" ? (aliases[0] > from ? aliases[0] : undefined) : aliases.find(ms => ms > from);
  return next === undefined ? null : iso(next);
}

export function availableAt(deadline: string, now: number) {
  return now < Date.parse(deadline);
}
