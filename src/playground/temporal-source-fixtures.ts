const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const utcLabel = (label: string) => {
  const ms = Date.parse(`${label}Z`);
  return Number.isFinite(ms) && iso(ms).slice(0, 19) === label ? ms : NaN;
};

export function monthStarts(start: string, count: number, zone: string, rule: string) {
  if (!Number.isInteger(count) || count < 1 || count > 12) throw new RangeError("Use one to twelve months.");
  const initial = utcLabel(start);
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const civil = (ms: number) => {
    const tokens = formatter.formatToParts(ms);
    const get = (type: string) => Number(tokens.find(t => t.type === type)?.value);
    return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  };
  const offset = (ms: number) => civil(ms) - ms;
  const resolve = (target: number) => {
    const possible = [...new Set([target - day, target + day].map(ms => target - offset(ms)))].sort((a, b) => a - b);
    return possible.find(ms => civil(ms) === target) ?? possible.find(ms => civil(ms) > target)!;
  };
  const seed = new Date(initial);
  const localMidnight = initial - initial % day;
  const carry = rule === "legacy" ? civil(resolve(localMidnight)) - localMidnight : 0;
  return Array.from({ length: count }, (_, index) => {
    const first = Date.UTC(seed.getUTCFullYear(), seed.getUTCMonth() + index, 1);
    return iso(rule === "carry-initial-offset" ? first - offset(resolve(localMidnight)) : resolve(first + carry));
  }).join(",");
}

export function fractionalTime(input: string, rule: string) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z)?$/.exec(input);
  if (!match || input !== match[0]) return null;
  const [, label, fraction = "", zoned] = match;
  const ms = utcLabel(label);
  if (!Number.isFinite(ms)) return null;
  const decimal = zoned || rule === "right-pad" || (rule === "one-digit-only" && fraction.length === 1);
  const millis = Number((decimal ? fraction.padEnd(3, "0") : fraction).slice(0, 3));
  return iso(ms + millis);
}

export function ordinalTimestamp(input: string, defaultOffset: string, rule: string) {
  const match = /^(\d{4})-(\d{3})T(\d\d:\d\d:\d\d(?:\.\d{1,3})?)(Z|[+-]\d\d:?\d\d)?$/.exec(input);
  if (!match || input !== match[0]) return null;
  const [, y, ord, clock, explicit] = match;
  const first = utcLabel(`${y}-01-01T00:00:00`);
  const date = iso(first + (Number(ord) - 1) * day).slice(0, 10);
  if (!date.startsWith(`${y}-`) || !Number.isFinite(utcLabel(`${date}T${clock.slice(0, 8)}`))) return null;
  const useExplicit = rule === "explicit-first" || (rule === "colon-only" && (explicit === "Z" || explicit?.includes(":")));
  const ms = Date.parse(`${date}T${clock}${(useExplicit && explicit) || defaultOffset}`);
  return Number.isFinite(ms) ? iso(ms) : null;
}

export function koreanMeridiem(token: string, clock: string, rule: string) {
  const match = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(clock);
  if (!match || match[0] !== clock || (token !== "오전" && token !== "오후")) return null;
  const hour = Number(match[1]);
  if (hour < 1 || hour > 12) return null;
  const resolved = rule === "legacy" ? hour : rule === "add-twelve" ? hour + (token === "오후" ? 12 : 0) :
    hour % 12 + (token === "오후" ? 12 : 0);
  return `${String(resolved).padStart(2, "0")}:${match[2]}:${match[3]}`;
}

export function previousAnniversary(before: string, month: number, date: number, rule: string) {
  const cursor = utcLabel(before);
  let year = new Date(cursor).getUTCFullYear();
  if (!Number.isFinite(cursor) || year < 1970 || year > 9999 || month < 1 || month > 12 || date < 1 || date > 31) throw new RangeError("Use bounded modern dates.");
  // A valid annual date recurs within eight years, including a non-leap century boundary.
  for (let attempt = 0; attempt < 9; attempt++, year--) {
    const candidate = new Date(Date.UTC(year, month - 1, date));
    if (candidate.getUTCMonth() !== month - 1) {
      if (rule === "legacy") return "TypeError";
      if (rule === "suppress-error") return null;
      continue;
    }
    if (candidate.getTime() < cursor) return candidate.toISOString();
  }
  return null;
}
