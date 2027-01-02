/**
 * The lists on screen that you can put in another order. The keys and the menu only know a task or a
 * project, and the same task can be in Today here and in its project's list elsewhere.
 */
import { useEffect, useRef } from "react";

interface Arrangeable {
  readonly ids: ReadonlyArray<string>;
  readonly move: (id: string, to: number) => void;
  /** Why it has no order of your own right now. */
  readonly fixed?: string | undefined;
}

const lists = new Set<{ readonly current: Arrangeable }>();

/** Makes a list take part while it's on the page. */
export const useArrangeable = (list: Arrangeable): void => {
  const latest = useRef(list);
  useEffect(() => {
    latest.current = list;
  });
  useEffect(() => {
    lists.add(latest);
    return () => void lists.delete(latest);
  }, []);
};

const listWith = (id: string): Arrangeable | undefined => [...lists].find(({ current }) => current.ids.includes(id))?.current;

/** Whether a task or project is in a list with an order, even if that's fixed now. */
export const isInOrder = (id: string): boolean => listWith(id) !== undefined;

export const canMove = (id: string, step: 1 | -1): boolean => {
  const list = listWith(id);
  return list !== undefined && list.fixed === undefined && list.ids[list.ids.indexOf(id) + step] !== undefined;
};

/** Moves it one place. Says why, if its list can't be put in another order. */
export const moveInList = (id: string, step: 1 | -1): string | undefined => {
  const list = listWith(id);
  if (list?.fixed !== undefined) return list.fixed;
  if (canMove(id, step)) list?.move(id, list.ids.indexOf(id) + step);
  return undefined;
};
