import { type Editor, focusEditor } from "platejs";
import { imageInsert } from "platejs/media";

type Save = (file: File) => Promise<string | undefined>;

/** Saves pictures and puts them after the line with the cursor. */
export const insertPictures = async (editor: Editor, files: ReadonlyArray<File>, save: Save): Promise<void> => {
  for (const file of files) {
    const url = await save(file);
    if (url === undefined) continue;
    const alt = file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[[\]\n]/g, " ");
    imageInsert(editor, { url, alt }, { select: true } as never);
  }
  focusEditor(editor);
};

/** Asks for pictures from this device. */
export const choosePictures = (editor: Editor, save: Save): void => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/webp,image/gif,image/avif";
  input.multiple = true;
  input.addEventListener("change", () => void insertPictures(editor, [...(input.files ?? [])], save));
  input.click();
};
