// Synthetic reporting-date fixture only; not an upstream implementation.
const dayMs = 86_400_000;

function weekOneMonday(year: number) {
  const january4 = new Date(Date.UTC(year, 0, 4));
  return january4.getTime() - ((january4.getUTCDay() + 6) % 7) * dayMs;
}

function decode(input: string, rejectOverflow: boolean) {
  const parts = /^(\d{4})-W(\d{2})-([1-7])$/.exec(input);
  if (!parts || parts[0] !== input) throw new RangeError("Expected YYYY-Www-D.");
  const [, yearText, weekText, dayText] = parts;
  const year = Number(yearText), week = Number(weekText), day = Number(dayText);
  if (year < 1970 || year > 9998 || week < 1 || week > 53) throw new RangeError("ISO week date outside fixture range.");
  const date = weekOneMonday(year) + ((week - 1) * 7 + day - 1) * dayMs;
  if (rejectOverflow && date >= weekOneMonday(year + 1)) throw new RangeError("ISO week does not exist in this year.");
  return new Date(date).toISOString().slice(0, 10);
}

/** Deliberately accepts week 53 even when it rolls into the next ISO year. */
export const decodeLegacyWeekDate = (input: string) => decode(input, false);
/** Proposed correction, isolated from the deliberately broken fixture. */
export const decodeStrictWeekDate = (input: string) => decode(input, true);
