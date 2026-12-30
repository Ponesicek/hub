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

/** Monday is 1, Sunday is 7. */
export const weekday = (day: string): number => new Date(utc(day)).getUTCDay() || 7;

export const startOfWeek = (day: string): string => addDays(day, 1 - weekday(day));
