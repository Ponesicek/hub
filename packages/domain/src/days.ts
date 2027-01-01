/** Calendar days as `YYYY-MM-DD` strings, which compare correctly as strings. */
export const DAY_MS = 86_400_000;

export const dayOf = (ms: number): string => {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const utc = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export const addDays = (day: string, count: number): string =>
  new Date(utc(day) + count * DAY_MS).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string): number =>
  Math.round((utc(to) - utc(from)) / DAY_MS);

/** The later and the earlier of two days. */
export const latest = (a: string, b: string): string => (a > b ? a : b);
export const earliest = (a: string, b: string): string => (a < b ? a : b);

/** Monday is 1, Sunday is 7. */
export const weekday = (day: string): number => new Date(utc(day)).getUTCDay() || 7;

export const startOfWeek = (day: string): string => addDays(day, 1 - weekday(day));

const weekdayNames = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const monthNames = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** Three letters are enough: `fri`, `sept`. */
const named = (names: ReadonlyArray<string>, text: string): number => (text.length < 3 ? -1 : names.findIndex((name) => name.startsWith(text)));

/** The day, or nothing for one that doesn't exist, such as 30 February. */
const makeDay = (year: number, month: number, date: number): string | undefined => {
  const day = `${year}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
  return !Number.isNaN(utc(day)) && addDays(day, 0) === day ? day : undefined;
};

export const addMonths = (day: string, count: number): string => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const months = year * 12 + month - 1 + count;
  const inMonth = (wanted: number): string => makeDay(Math.floor(months / 12), (months % 12) + 1, wanted) ?? inMonth(wanted - 1);
  return inMonth(date);
};

/** Reads a day the way people write one: `fri`, `in 2 weeks`, `3d`, `jan 5`, `2027-01-05`. Only days after today. */
export const parseDay = (text: string, today: string): string | undefined => {
  const words = text.toLowerCase().replace(/[,.]/g, " ").trim().replace(/\s+/g, " ");
  const read = (): string | undefined => {
    if (words.length >= 3 && "tomorrow".startsWith(words)) return addDays(today, 1);
    if (words === "next week") return addDays(today, 8 - weekday(today));
    if (words === "next month") return `${addMonths(today, 1).slice(0, 8)}01`;
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(words);
    if (iso !== null) return makeDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    const distance = /^(?:in )?(\d{1,3}|an?) ?(d|days?|w|weeks?|m|months?)$/.exec(words);
    if (distance !== null) {
      const amount = distance[1]?.startsWith("a") === true ? 1 : Number(distance[1]);
      const unit = distance[2]?.charAt(0);
      return unit === "m" ? addMonths(today, amount) : addDays(today, amount * (unit === "w" ? 7 : 1));
    }
    const onDay = named(weekdayNames, words.replace(/^(next|on) /, ""));
    if (onDay !== -1) return addDays(today, ((onDay + 1 - weekday(today) + 6) % 7) + 1);
    const date = /^(?:(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)|([a-z]+) (\d{1,2})(?:st|nd|rd|th)?)(?: (\d{4}))?$/.exec(words);
    if (date === null) return undefined;
    const month = named(monthNames, date[2] ?? date[3] ?? "") + 1;
    if (month === 0) return undefined;
    const year = date[5] === undefined ? Number(today.slice(0, 4)) : Number(date[5]);
    const day = makeDay(year, month, Number(date[1] ?? date[4]));
    return date[5] === undefined && (day === undefined || day <= today) ? makeDay(year + 1, month, Number(date[1] ?? date[4])) : day;
  };
  const day = read();
  return day !== undefined && day > today ? day : undefined;
};
