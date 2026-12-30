import * as Rules from "@hub/domain/rules";
import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { stoppedQuestion } from "../actions.ts";
import { hub, serverInfo, useHubState } from "../hub.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Ribbon } from "../ui/Ribbon.tsx";

const IGNORED_AFTER_MS = 25_000;

/** Asked after finishing a task, while you still know the answer. Ignoring it is fine. */
const Question = ({ projectId }: { readonly projectId: string }) => {
  const project = useHubState().project.get(projectId);
  const [text, setText] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [touched, setTouched] = useState(false);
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
        stoppedQuestion.set(null);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") stoppedQuestion.set(null);
      }}
      className="flex animate-[rise_.18s_ease-out] items-center gap-3 border-t border-line bg-surface px-4 py-2.5 md:px-6"
    >
      <Ribbon color={project.color} className="h-6 w-1.5" />
      <label className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3">
        <span className="font-semibold">Where did you stop in {project.name}?</span>
        <input
          value={text}
          onFocus={() => setTouched(true)}
          onChange={(event) => setText(event.target.value)}
          placeholder={suggestion || "The second cave has walls but nothing in it"}
          className="min-h-9 min-w-48 flex-1 bg-transparent outline-none"
        />
      </label>
      <Button type="submit" size="small">Save</Button>
      <IconButton label="Skip" onClick={() => stoppedQuestion.set(null)}><X size={17} /></IconButton>
    </form>
  );
};

export const StoppedQuestion = () => {
  const projectId = stoppedQuestion.use();
  return projectId === null ? null : <Question key={projectId} projectId={projectId} />;
};
