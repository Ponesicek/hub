import { useParams } from "@tanstack/react-router";

import { NoteView } from "./NoteView.tsx";

/** Its own file, so the editor loads only when a note is opened. */
export const NotePage = () => {
  const { projectId, noteId } = useParams({ from: "/shell/projects/$projectId/notes/$noteId" });
  return <NoteView key={noteId} projectId={projectId} noteId={noteId} />;
};
