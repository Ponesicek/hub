import { useState } from "react";

import { Button } from "~/components/ui/button.tsx";

/** Says "Copied" on itself, so it also works where there are no messages. */
export const CopyButton = ({ text, label = "Copy" }: { readonly text: string; readonly label?: string }) => {
  const [result, setResult] = useState<string | null>(null);
  const show = (value: string) => {
    setResult(value);
    setTimeout(() => setResult(null), 2000);
  };
  // Browsers only allow this on https and on this computer itself.
  const copy = async () => navigator.clipboard.writeText(text);
  return (
    <Button variant="outline" onClick={() => void copy().then(() => show("Copied"), () => show("Couldn’t copy"))}>
      <span aria-live="polite">{result ?? label}</span>
    </Button>
  );
};
