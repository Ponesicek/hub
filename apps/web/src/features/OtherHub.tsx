import type { Delta } from "@hub/contracts/model";
import { titleOf } from "@hub/domain/notes";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button.tsx";

import { hub } from "../hub.ts";
import { count } from "../ui/format.ts";

const startOver = async () => {
  await hub.forgetCopy();
  window.location.reload();
};

const escape = (text: string) => text.replace(/[&<>"]/g, (letter) => `&#${letter.charCodeAt(0)};`);
const addressOf = (picture: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () => reject(reader.error ?? new Error("Couldn't read a picture")));
    reader.readAsDataURL(picture);
  });

/** What was never sent, as a page that any browser can show: the texts as they are, and the pictures. */
const unsentPage = async (changes: ReadonlyArray<Delta>): Promise<string> => {
  const { state } = hub.store;
  const nameOf = (kind: string, id: string) => {
    if (kind === "task") return state.task.get(id)?.title;
    if (kind === "project") return state.project.get(id)?.name;
    const note = state.note.get(kind === "noteVersion" ? (state.noteVersion.get(id)?.noteId ?? "") : id);
    return note === undefined ? undefined : titleOf(note);
  };
  const parts = changes.map(({ kind, id, fields }) => {
    const texts = Object.entries(fields).filter(([, value]) => value !== null && value !== "" && !(Array.isArray(value) && value.length === 0));
    const rows = texts.map(([name, value]) => `<dt>${escape(name)}</dt><dd><pre>${escape(typeof value === "string" ? value : JSON.stringify(value))}</pre></dd>`);
    return `<h2>${escape(nameOf(kind, id) ?? kind)}</h2><dl>${rows.join("")}</dl>`;
  });
  const pictures = await Promise.all((await hub.unsentPictures()).map(addressOf));
  return `<!doctype html><meta charset="utf-8"><title>Unsent changes from Hub</title><style>body{font-family:sans-serif;max-width:50rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;font:inherit;margin:0}dt{color:#666;font-size:.8rem;margin-top:.5rem}dd{margin:0}img{max-width:100%}</style>${parts.join("")}${pictures.map((address) => `<p><img src="${address}"></p>`).join("")}`;
};

/** Another hub answers at this address than the one this browser has a copy of. Sending it our changes would mix the two. */
export const OtherHub = () => {
  const [waiting, setWaiting] = useState<{ readonly changes: ReadonlyArray<Delta>; readonly pictures: number } | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    // Starting over clears what every tab has saved, so all of them count.
    Promise.all([hub.unsentChanges(), hub.unsentPictures().catch(() => [])]).then(([changes, pictures]) => setWaiting({ changes, pictures: pictures.length }), () => undefined);
  }, []);
  const isNothingLost = waiting !== null && waiting.changes.length === 0 && waiting.pictures === 0;
  useEffect(() => {
    if (isNothingLost) void startOver();
  }, [isNothingLost]);
  if (waiting === null || isNothingLost) return null;
  const { changes, pictures } = waiting;
  const unsent = changes.length;
  const save = async () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([await unsentPage(changes)], { type: "text/html" }));
    link.download = "hub-unsent-changes.html";
    link.click();
    setSaved(true);
  };
  return (
    <main className="grid min-h-full place-items-center p-6">
      <div className="w-full max-w-96">
        <img src="/icon.svg" alt="" className="size-10" />
        <h1 className="mt-5 text-title font-semibold tracking-[-0.018em]">Another hub is at this address now</h1>
        <p className="mt-1 mb-5 text-pretty text-fg-3">
          This browser still has {unsent > 0 ? count(unsent, "change") : count(pictures, "picture")} that the hub before it never got. Save them as a file, and add by hand what you want to keep.
        </p>
        <div className="grid gap-2">
          <Button size="lg" variant={saved ? "outline" : "default"} onClick={() => void save()}>Save them as a file</Button>
          <Button size="lg" variant={saved ? "default" : "outline"} onClick={() => void startOver()}>{saved ? "Open the hub" : "Open the hub without them"}</Button>
        </div>
      </div>
    </main>
  );
};
