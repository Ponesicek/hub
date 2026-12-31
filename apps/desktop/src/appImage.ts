import { sep } from "node:path";

/**
 * The AppImage this app runs from. The variable alone isn't enough: something else's AppImage may
 * have started us, for example a terminal in it, and an update would then replace that program.
 */
export const ownAppImage = (): string | undefined => {
  const { APPIMAGE: image, APPDIR: mounted } = process.env;
  return image !== undefined && mounted !== undefined && process.execPath.startsWith(mounted + sep) ? image : undefined;
};
