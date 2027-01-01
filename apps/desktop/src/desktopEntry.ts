import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { ownAppImage } from "./appImage.ts";

const mark = "X-Hub-Installed=true";

/** A path as the Exec line of a desktop entry wants it. */
export const quoteForExec = (program: string): string => `"${program.replace(/(["\\`$])/g, "\\$1").replaceAll("%", "%%")}"`;

/**
 * Puts the AppImage among the computer's programs, which nothing else does for an AppImage.
 * It isn't only for the menu: the portal gives shortcuts only to programs it can look up there.
 * Electron introduces itself to the portal once, as it starts, so this has to come before that.
 */
export const installDesktopEntry = (): void => {
  const program = ownAppImage();
  if (process.platform !== "linux" || program === undefined) return;
  const data = process.env["XDG_DATA_HOME"] || join(homedir(), ".local/share");
  const file = join(data, "applications/hub.desktop");
  const entry = [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Hub",
    "Comment=The tasks and notes for all your projects.",
    `Exec=${quoteForExec(program)}`,
    "Icon=hub",
    "Categories=Office;",
    "StartupWMClass=hub",
    mark,
    "",
  ].join("\n");
  try {
    const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    // One that you or another program wrote serves the portal just as well.
    if (before === entry || (before !== undefined && !before.includes(mark))) return;
    const icons = join(data, "icons/hicolor/512x512/apps");
    mkdirSync(icons, { recursive: true });
    copyFileSync(join(__dirname, "icon.png"), join(icons, "hub.png"));
    mkdirSync(join(data, "applications"), { recursive: true });
    writeFileSync(file, entry);
  } catch (error) {
    console.warn("Couldn't add the hub to this computer's programs", error);
  }
};
