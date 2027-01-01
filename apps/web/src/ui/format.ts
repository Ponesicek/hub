import type { Period } from "@hub/contracts/model";
import { daysBetween, weekday } from "@hub/domain/days";

const parse = (day: string) => new Date(`${day}T12:00:00`);
const short = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const withYear = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const dayName = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const exact = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const long = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });

export const longDay = (day: string): string => long.format(parse(day));

/** The date itself, for where the words around it already say how far away it is. */
export const exactDay = (day: string): string => exact.format(parse(day));

export const relativeDay = (day: string, today: string): string => {
  const distance = daysBetween(today, day);
  if (distance === 0) return "today";
  if (distance === 1) return "tomorrow";
  if (distance === -1) return "yesterday";
  if (distance > 1 && distance < 7) return dayName.format(parse(day));
  return (day.slice(0, 4) === today.slice(0, 4) ? short : withYear).format(parse(day));
};

/** The same on its own, instead of in a sentence. */
export const dayLabel = (day: string, today: string): string => {
  const words = relativeDay(day, today);
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const isNear = (day: string, today: string): boolean => Math.abs(daysBetween(today, day)) < 300;

/** For a day you work towards. The year only shows when the day and month could mean another one. */
export const goalDay = (day: string, today: string): string => (isNear(day, today) ? (day === today ? "Today" : short.format(parse(day))) : withYear.format(parse(day)));

/** The days of a plan, such as `3 – 9 Jan`. The year shows when it does for a single day you work towards. */
export const daysLabel = ({ from, until }: Period, today: string): string =>
  ([from, until].every((day) => isNear(day, today)) ? short : withYear).formatRange(parse(from), parse(until));

const month = new Intl.DateTimeFormat(undefined, { month: "short" });
const monthAndYear = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
export const monthName = (day: string): string => month.format(parse(day));
export const monthWithYear = (day: string): string => monthAndYear.format(parse(day));

export const clockTime = (at: number): string => time.format(at);

export const count = (value: number, one: string, many = `${one}s`): string => `${value} ${value === 1 ? one : many}`;

export const fileSize = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export const nextMondayAfter = (day: string): number => 8 - weekday(day);
