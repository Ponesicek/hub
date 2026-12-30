import { generateKeyBetween } from "fractional-indexing";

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

export const orderAtEnd = (sorted: ReadonlyArray<Ordered>): string =>
  orderBetween(sorted.at(-1)?.order ?? null, null);

export const orderAtStart = (sorted: ReadonlyArray<Ordered>): string =>
  orderBetween(null, sorted[0]?.order ?? null);
