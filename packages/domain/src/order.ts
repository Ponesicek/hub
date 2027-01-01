import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

interface Ordered {
  readonly id: string;
  readonly order: string;
}

export const byOrder = (a: Ordered, b: Ordered): number =>
  a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * A position between two neighbours. Two devices can pick the same position while offline; there is
 * nothing between equal positions, so the new one then goes just after them.
 */
export const orderBetween = (before: string | null, after: string | null): string =>
  before !== null && after !== null && before >= after
    ? generateKeyBetween(before, null)
    : generateKeyBetween(before, after);

/**
 * The new positions when one item moves to another place in a list, usually only its own. Neighbours
 * can have equal positions, with nothing between them; those after it then get a new one as well.
 */
export const orderAt = (sorted: ReadonlyArray<Ordered>, id: string, to: number): ReadonlyArray<Ordered> => {
  const others = sorted.filter((item) => item.id !== id);
  const before = others[to - 1]?.order ?? null;
  const after = others.slice(Math.max(0, to));
  const fits = before === null ? 0 : after.findIndex((item) => item.order > before);
  const inTheWay = fits === -1 ? after : after.slice(0, fits);
  const moved = [id, ...inTheWay.map((item) => item.id)];
  const orders = generateNKeysBetween(before, after[inTheWay.length]?.order ?? null, moved.length);
  return moved.map((each, index) => ({ id: each, order: orders[index] ?? "" }));
};

/** Positions for a whole list. */
export const orderAll = (ids: ReadonlyArray<string>): ReadonlyArray<Ordered> => {
  const orders = generateNKeysBetween(null, null, ids.length);
  return ids.map((id, index) => ({ id, order: orders[index] ?? "" }));
};

export const orderAtEnd = (sorted: ReadonlyArray<Ordered>): string =>
  orderBetween(sorted.at(-1)?.order ?? null, null);

export const orderAtStart = (sorted: ReadonlyArray<Ordered>): string =>
  orderBetween(null, sorted[0]?.order ?? null);
