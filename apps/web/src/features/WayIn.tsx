import type { Address } from "@hub/contracts/rpc";
import { useState } from "react";

import { CopyButton } from "~/components/copy-button.tsx";
import { Button } from "~/components/ui/button.tsx";

import { Phone } from "./Phone.tsx";

/** All that another device needs to get into the hub: the address and the key, or a code that has both. */
export const WayIn = ({ address }: { readonly address: Address }) => {
  const [phone, setPhone] = useState(false);
  return (
    <div className="divide-y rounded-lg border">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span className="min-w-0 truncate font-mono text-xs">{address.url}</span>
        <CopyButton text={address.url} />
      </div>
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span className="text-pretty">Your key. It opens everything in the hub, so keep it in your password manager.</span>
        <CopyButton text={address.key} label="Copy key" />
      </div>
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span>On your phone, scan a code instead.</span>
        <Button variant="outline" onClick={() => setPhone(true)}>Show code</Button>
      </div>
      {phone && <Phone link={`${address.url}/#key=${encodeURIComponent(address.key)}`} onClose={() => setPhone(false)} />}
    </div>
  );
};
