// Isolated UTC/calendar and formatter models; no upstream packages or mutable system timezone.
const minute = 60_000;
const day = 24 * 60 * minute;
const iso = (ms: number) => new Date(ms).toISOString();

export function calendarDayDifference(start: string, stop: string, rule: string) {
  const normalized = (input: string) => {
    const [y, m, d] = input.split("-").map(Number);
    if (rule === "shift-low-years") return Date.UTC(y < 100 ? y + 2000 : y, m - 1, d);
    const stamp = new Date(rule === "legacy" ? Date.UTC(y, m - 1, d) : 0);
    if (rule === "legacy") stamp.setUTCFullYear(y);
    else stamp.setUTCFullYear(y, m - 1, d);
    return stamp.getTime();
  };
  return String((normalized(stop) - normalized(start)) / day);
}

export function fixedOffsetSeconds(input: string, rule: string) {
  const match = /^([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(input);
  if (!match || match[0] !== input) return null;
  const [, sign, hours, minutes, seconds = "0"] = match;
  const h = Number(hours), m = Number(minutes), s = Number(seconds);
  if (h > 23 || m > 59 || s > 59) return null;
  const direction = sign === "-" && (rule === "all-sign" || h > 0 || (rule === "minute-sign" && m > 0)) ? -1 : 1;
  return String(direction * (h * 3600 + m * 60 + s));
}

export function zonedDisplay(ms: number, zone: string, rule: string) {
  const date = new Date(ms);
  if (rule === "only-nan" ? Number.isNaN(ms) : rule !== "legacy" && Number.isNaN(date.getTime())) return "Invalid Date";
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  try { return formatter.format(date); }
  catch (error) { if (!(error instanceof RangeError)) throw error; return "RangeError: Invalid time value"; }
}

export function minuteStarts(first: string, last: string, rule: string) {
  const start = Date.parse(first), end = Date.parse(last);
  const floor = (ms: number) => Math.floor(ms / minute) * minute;
  if (!Number.isFinite(start) || !Number.isFinite(end) || Math.abs(start - end) > 10 * minute) throw new RangeError("Use a ten-minute window.");
  const a = rule === "round-both" ? Math.round(start / minute) * minute : floor(start);
  const b = rule === "legacy" ? end : rule === "round-both" ? Math.round(end / minute) * minute : floor(end);
  const backwards = start > end;
  const items: string[] = [];
  for (let t = backwards ? b : a; t <= (backwards ? a : b); t += minute) items.push(iso(t).slice(11, 19));
  return (backwards ? items.reverse() : items).join(",");
}

export function wholeUnitSteps(last: number, step: number, rule: string) {
  if (last < 0 || last > 12 || !Number.isInteger(last)) throw new RangeError("Use a bounded fixture.");
  if (step === 0 || !Number.isFinite(step) || (rule === "reject-positive-subunit" && step > 0 && step < 1) ||
      (rule === "normalize-step" && Math.abs(step) < 1)) return "[]";
  const stride = rule === "normalize-step" ? Math.trunc(Math.abs(step)) : Math.abs(step);
  const rows: number[] = [];
  for (let i = 0; i <= last;) {
    rows.push(i);
    const following = Math.trunc(i + stride);
    // Prove the non-progressing state directly instead of simulating a hang.
    if (following <= i) return "non-advancing cursor";
    i = following;
  }
  return JSON.stringify(step < 0 ? rows.reverse() : rows);
}

function civilDate(instant: string, zone: string) {
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(Date.parse(instant));
  return ["year", "month", "day"].map(type => date.find(part => part.type === type)?.value).join("-");
}

export function trialInvoice(trialEnd: string, jobRun: string, zone: string, invoice: string, recurring: boolean, rule: string) {
  const ended = civilDate(trialEnd, zone), running = civilDate(jobRun, zone), billed = civilDate(invoice, zone);
  const duplicate = recurring && (rule === "legacy" ? billed === running : rule === "trial-day-only" ? billed === ended :
    ended <= billed && billed <= running);
  return duplicate ? "skip" : "emit";
}

export function invoiceStartPair(instant: string, zone: string, rule: string) {
  const recurring = civilDate(instant, zone);
  const usage = rule === "legacy" ? civilDate(instant, "UTC") : rule === "winter-offset" && zone === "America/Los_Angeles" ?
    iso(Date.parse(instant) - 8 * 60 * minute).slice(0, 10) : civilDate(instant, zone);
  return `${recurring}/${usage}`;
}

export function consistentIso(input: string, rule: string) {
  const match = /^(\d{4})(-?)(\d\d)\2(\d\d)T(\d\d)(:?)(\d\d)\6(\d\d)(Z|([+-]\d\d)(:?)(\d\d))$/.exec(input);
  if (!match || match[0] !== input) return null;
  const [, y, dateSep, mo, d, h, timeSep, m, s, suffix, offsetHour, offsetSep, offsetMinute] = match;
  const extended = Boolean(dateSep);
  if (rule !== "legacy" && (extended !== Boolean(timeSep) || (rule === "one-format" && suffix !== "Z" && extended !== Boolean(offsetSep)))) return null;
  const label = `${y}-${mo}-${d}T${h}:${m}:${s}`;
  const civil = Date.parse(`${label}Z`);
  if (!Number.isFinite(civil) || iso(civil).slice(0, label.length) !== label) return null;
  const stamp = Date.parse(label + (suffix === "Z" ? suffix : `${offsetHour}:${offsetMinute}`));
  return Number.isFinite(stamp) ? iso(stamp) : null;
}
