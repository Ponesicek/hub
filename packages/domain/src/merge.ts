import { kinds, laterFields, recordSchemas, type Delta, type Kind } from "@hub/contracts/model";

/** A record as stored: its fields, and when each one last changed. */
export interface Entry {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly clocks: Readonly<Record<string, string>>;
}

const requiredFields = Object.fromEntries(
  kinds.map((kind) => [kind, Object.keys(recordSchemas[kind].fields).filter((name) => !(name in (laterFields[kind] ?? {})))]),
) as unknown as Record<Kind, ReadonlyArray<string>>;

export const isComplete = (kind: Kind, fields: Readonly<Record<string, unknown>>): boolean =>
  requiredFields[kind].every((name) => name in fields);

/**
 * Takes each field from whichever side changed it last. The result doesn't depend on the order or
 * the number of times deltas arrive, so devices that have seen the same changes agree.
 *
 * Returns `current` itself when nothing changed.
 */
export const mergeEntry = (
  current: Entry | undefined,
  delta: Pick<Delta, "fields" | "clocks">,
): Entry | undefined => {
  const incoming = delta.fields as Readonly<Record<string, unknown>>;
  let fields: Record<string, unknown> | undefined;
  let clocks: Record<string, string> | undefined;
  for (const [name, value] of Object.entries(incoming)) {
    const clock = delta.clocks[name];
    if (clock === undefined) continue;
    const known = current?.clocks[name];
    if (known !== undefined && known >= clock) continue;
    fields ??= { ...current?.fields };
    clocks ??= { ...current?.clocks };
    fields[name] = value;
    clocks[name] = clock;
  }
  return fields === undefined || clocks === undefined ? current : { fields, clocks };
};

/** Whether both sides hold exactly the same changes. */
export const sameClocks = (a: Entry["clocks"], b: Entry["clocks"]): boolean => {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]);
};
