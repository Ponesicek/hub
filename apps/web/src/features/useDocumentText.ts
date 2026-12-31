import { noteVersions } from "@hub/domain/notes";
import type { Changes } from "@hub/domain/rules";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { hub, useHubState } from "../hub.ts";

const SAVE_AFTER_MS = 900;

/**
 * Keeps the text you type and saves it on top of the version you started from. If another device
 * saved in the meantime, both texts survive and the document shows them side by side.
 * `before` is the text there is until the document is saved for the first time.
 */
export const useDocumentText = (noteId: string, toChanges: (parents: ReadonlyArray<string>, body: string) => Changes, before = "") => {
  const state = useHubState();
  const [current] = noteVersions(state, noteId);
  const [text, setText] = useState(current?.body ?? before);
  const [base, setBase] = useState<ReadonlyArray<string>>(current === undefined ? [] : [current.id]);
  const [dirty, setDirty] = useState(false);

  // Nothing unsaved here, so follow what other devices write.
  if (!dirty && current !== undefined && !(base.length === 1 && base[0] === current.id)) {
    setBase([current.id]);
    setText(current.body);
  }
  if (!dirty && current === undefined && text !== before) setText(before);

  const save = useCallback(() => {
    if (!dirty) return;
    const changes = toChanges(base, text);
    hub.act(changes);
    setBase(changes.filter((change) => change.kind === "noteVersion").map((change) => change.id));
    setDirty(false);
  }, [dirty, toChanges, base, text]);

  const latest = useRef(save);
  useLayoutEffect(() => {
    latest.current = save;
  });
  useEffect(() => {
    if (!dirty) return undefined;
    const timer = setTimeout(save, SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [dirty, save]);
  useEffect(() => {
    const flush = () => latest.current();
    window.addEventListener("pagehide", flush);
    window.addEventListener("blur", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("blur", flush);
      flush();
    };
  }, []);

  const edit = useCallback((next: string) => {
    setText(next);
    setDirty(true);
  }, []);
  return { text, save, edit };
};
