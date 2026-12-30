/** Hybrid logical clocks. See `Clock` in the contracts for the format. */
const encode = (ms: number, counter: number, node: string) =>
  `${ms.toString(36).padStart(9, "0")}-${counter.toString(36).padStart(4, "0")}-${node}`;

const MAX_COUNTER = 36 ** 4 - 1;

export const clockMs = (clock: string): number => Number.parseInt(clock.slice(0, 9), 36);
const clockCounter = (clock: string): number => Number.parseInt(clock.slice(10, 14), 36);

export interface ClockSource {
  /** A clock later than every one given out or observed so far. */
  readonly next: (now: number) => string;
  /** Remember a clock from elsewhere, so our next change comes after it. */
  readonly observe: (clock: string) => void;
}

export const makeClock = (node: string, startAfter?: string): ClockSource => {
  let ms = startAfter === undefined ? 0 : clockMs(startAfter);
  let counter = startAfter === undefined ? 0 : clockCounter(startAfter);
  return {
    next: (now) => {
      if (now > ms) {
        ms = now;
        counter = 0;
      } else if (counter < MAX_COUNTER) {
        counter += 1;
      } else {
        ms += 1;
        counter = 0;
      }
      return encode(ms, counter, node);
    },
    observe: (clock) => {
      const otherMs = clockMs(clock);
      const otherCounter = clockCounter(clock);
      if (otherMs > ms || (otherMs === ms && otherCounter > counter)) {
        ms = otherMs;
        counter = otherCounter;
      }
    },
  };
};
