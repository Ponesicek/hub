import { openProjects, parsePrompt } from "@hub/domain/capture";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button.tsx";
import { Dialog, DialogContent, DialogTitle } from "~/components/ui/dialog.tsx";

import { dialog, sendPrompt, type DialogState } from "../actions.ts";
import { serverInfo } from "../hub.ts";
import { useShownState } from "../profile.ts";
import { sayProblem } from "../ui/toast.ts";
import { ProjectTagsBar, useProjectTags } from "./ProjectTags.tsx";

const DRAFT = "hub.prompt-draft";

/** Sends what you write to T3 Code as it is. Closing halfway keeps the text for next time. */
export const PromptDialog = ({ projectId, onClose }: Extract<DialogState, { type: "prompt" }> & { readonly onClose: () => void }) => {
  const state = useShownState(projectId);
  const [text, setText] = useState(() => localStorage.getItem(DRAFT) ?? "");
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const tags = useProjectTags(text, setText, input);
  const parsed = parsePrompt(state, text);
  const wanted = parsed.projectId ?? projectId;
  const project = openProjects(state).find((item) => item.id === wanted);

  useEffect(() => localStorage.setItem(DRAFT, text), [text]);

  const send = async () => {
    if (sending || parsed.prompt === "") return;
    if (project === undefined) return tags.choose();
    if ((state.checkout.get(`${project.id}:${serverInfo()?.deviceId}`)?.path ?? "") === "") {
      dialog.set({ type: "folder", projectId: project.id, prompt: true });
      return;
    }
    const opened = dialog.get();
    setSending(true);
    localStorage.removeItem(DRAFT);
    try {
      await sendPrompt(project, parsed.prompt);
      // You may have closed it already, and be somewhere else.
      if (dialog.get() === opened) onClose();
    } catch (error) {
      if ((localStorage.getItem(DRAFT) ?? "") === "") localStorage.setItem(DRAFT, text);
      setSending(false);
      sayProblem(error);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="block max-w-150 overflow-hidden p-0 max-md:p-0">
        <DialogTitle className="sr-only">Quick prompt</DialogTitle>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <div className="px-4 pt-4 pb-3">
            <textarea
              ref={input}
              rows={1}
              value={text}
              readOnly={sending}
              maxLength={100_000}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || tags.onKeyDown(event)) return;
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              aria-label="What should T3 Code do?"
              placeholder="What should T3 Code do?"
              className="block field-sizing-content max-h-80 min-h-7 w-full resize-none bg-transparent text-[1.0625rem] leading-7 font-medium tracking-[-0.014em] outline-none placeholder:font-normal"
            />
          </div>
          <div className="flex h-11 items-center gap-1.5 border-t pr-3 pl-2 pointer-coarse:h-14">
            <ProjectTagsBar tags={tags} project={project} none="Choose a project" noneMeans="none yet" />
            <Button type="submit" disabled={sending}>{sending ? "Sending…" : "Send to T3 Code"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
