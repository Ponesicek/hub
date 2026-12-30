import * as Rules from "@hub/domain/rules";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { IconButton } from "~/components/icon-button.tsx";
import { KeyHint } from "~/components/keys.tsx";
import { ProjectMark } from "~/components/project-mark.tsx";
import { Button } from "~/components/ui/button.tsx";

import { stoppedQuestion } from "../actions.ts";
import { hub, serverInfo, useHubState } from "../hub.ts";
import { keepCursor } from "../ui/cursor.ts";
import { useKeys } from "../ui/keys.ts";

const IGNORED_AFTER_MS = 25_000;

const close = () => keepCursor(() => stoppedQuestion.set(null));

/** Asked after finishing a task, while you still know the answer. Ignoring it is fine. */
const Question = ({ projectId }: { readonly projectId: string }) => {
  const project = useHubState().project.get(projectId);
  const [text, setText] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [touched, setTouched] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useKeys([["goQuestion", () => input.current?.focus()]]);
  useEffect(() => {
    const info = serverInfo();
    const hasFolder = (hub.store.state.checkout.get(`${projectId}:${info?.deviceId}`)?.path ?? "") !== "";
    if (info?.kind !== "device" || !hasFolder) return;
    hub.call((rpc) => rpc.LastCommit({ projectId })).then((commit) => setSuggestion(commit ?? "")).catch(() => undefined);
  }, [projectId]);
  useEffect(() => {
    if (touched) return undefined;
    const timer = setTimeout(() => stoppedQuestion.set(null), IGNORED_AFTER_MS);
    return () => clearTimeout(timer);
  }, [touched]);
  if (project === undefined) return null;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const answer = text.trim() || suggestion;
        if (answer !== "") hub.act(Rules.editProject(projectId, { stoppedAt: answer }), "Noted where you stopped");
        close();
      }}
      onKeyDown={(event) => {
        // With an answer half typed, Esc only stops typing, as in every other field. Pressing it again skips.
        if (event.key !== "Escape" || text !== "") return;
        event.stopPropagation();
        close();
      }}
      className="group flex min-h-11 shrink-0 items-center gap-2.5 border-t bg-group py-1.5 pr-2 pl-5 max-md:pl-4"
    >
      <ProjectMark color={project.color} />
      <label className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3">
        <span className="font-medium">Where did you stop in {project.name}?</span>
        <input
          ref={input}
          value={text}
          onFocus={() => setTouched(true)}
          onChange={(event) => setText(event.target.value)}
          placeholder={suggestion || "The second cave has walls but nothing in it"}
          className="h-7 min-w-48 flex-1 bg-transparent outline-none pointer-coarse:h-10 pointer-coarse:text-base"
        />
      </label>
      <span className="flex group-focus-within:hidden"><KeyHint of="goQuestion" /></span>
      <Button type="submit" size="sm" variant="outline">Save</Button>
      <IconButton label="Skip" shortcut="close" onClick={close}><X /></IconButton>
    </form>
  );
};

export const StoppedQuestion = () => {
  const projectId = stoppedQuestion.use();
  return projectId === null ? null : <Question key={projectId} projectId={projectId} />;
};
