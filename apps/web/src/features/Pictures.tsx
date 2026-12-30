import { taskAttachments } from "@hub/domain/views";
import { X } from "lucide-react";
import { useMemo, useState } from "react";

import { hub, useHubState } from "../hub.ts";
import { Dialog } from "../ui/Dialog.tsx";
import { sayDone } from "../ui/Toast.tsx";

export const Pictures = ({ taskId, editable = false }: { readonly taskId: string; readonly editable?: boolean }) => {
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
            <button type="button" onClick={() => setOpen(picture.id)} className="block overflow-hidden rounded-lg border border-line">
              <img src={hub.pictureUrl(picture.hash)} alt={picture.name || "Picture"} loading="lazy" className="h-24 max-w-44 object-cover" />
            </button>
            {editable && (
              <button
                type="button"
                aria-label="Remove picture"
                onClick={() => {
                  hub.act([{ kind: "attachment", id: picture.id, fields: { deletedAt: Date.now() } }], "Removed a picture");
                  sayDone("Removed");
                }}
                className="absolute top-1 right-1 hidden size-7 place-items-center rounded-full bg-black/65 text-white reveal:grid"
              >
                <X size={15} />
              </button>
            )}
          </li>
        ))}
      </ul>
      <Dialog open={shown !== undefined} onClose={() => setOpen(null)} title={shown?.name || "Picture"} wide>
        {shown !== undefined && <img src={hub.pictureUrl(shown.hash)} alt={shown.name || "Picture"} className="mx-auto max-h-[64vh] rounded-lg" />}
      </Dialog>
    </>
  );
};
