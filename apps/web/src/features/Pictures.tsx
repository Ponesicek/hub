import { taskAttachments } from "@hub/domain/views";
import { X } from "lucide-react";
import { useMemo, useState } from "react";

import { Dialog, DialogContent, DialogTitle } from "~/components/ui/dialog.tsx";

import { hub, useHubState } from "../hub.ts";
import { sayDone } from "../ui/toast.ts";

export const Pictures = ({ taskId }: { readonly taskId: string }) => {
  const state = useHubState();
  const pictures = useMemo(() => taskAttachments(state, taskId), [state, taskId]);
  const [open, setOpen] = useState<string | null>(null);
  const shown = pictures.find((picture) => picture.id === open);
  if (pictures.length === 0) return null;
  return (
    <>
      <ul className="mt-3 flex flex-wrap gap-2">
        {pictures.map((picture) => (
          <li key={picture.id} className="group relative">
            <button type="button" onClick={() => setOpen(picture.id)} className="block overflow-hidden rounded-md border hover:border-border-strong">
              <img src={hub.pictureUrl(picture.hash)} alt={picture.name || "Picture"} loading="lazy" className="h-20 max-w-40 object-cover" />
            </button>
            <button
              type="button"
              aria-label="Remove picture"
              onClick={() => {
                hub.act([{ kind: "attachment", id: picture.id, fields: { deletedAt: Date.now() } }], "Removed a picture");
                sayDone("Removed");
              }}
              className="absolute top-1 right-1 hidden size-5.5 place-items-center rounded-md bg-black/70 text-white reveal:grid pointer-coarse:size-8"
            >
              <X size={13} />
            </button>
          </li>
        ))}
      </ul>
      <Dialog open={shown !== undefined} onOpenChange={(value) => !value && setOpen(null)}>
        <DialogContent className="top-[6vh] max-h-[88dvh] max-w-5xl">
          <DialogTitle className="truncate pr-8">{shown?.name || "Picture"}</DialogTitle>
          {shown !== undefined && <img src={hub.pictureUrl(shown.hash)} alt={shown.name || "Picture"} className="mx-auto max-h-[76dvh] rounded-md" />}
        </DialogContent>
      </Dialog>
    </>
  );
};
