// The version you release is the desktop app's. Every other part of the hub goes by the same one.
import desktop from "../../../apps/desktop/package.json" with { type: "json" };

export const VERSION = desktop.version;

const numbers = (version: string) => version.split(".").map((part) => Number.parseInt(part, 10) || 0);

export const isOlder = (version: string, than: string): boolean => {
  const [a, b] = [numbers(version), numbers(than)];
  for (let at = 0; at < 3; at += 1) if ((a[at] ?? 0) !== (b[at] ?? 0)) return (a[at] ?? 0) < (b[at] ?? 0);
  return false;
};
