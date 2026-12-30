import type { ComponentProps, ReactNode } from "react";

import { KeyHint } from "~/components/keys.tsx";
import { Button } from "~/components/ui/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip.tsx";

import type { KeyId } from "../ui/keys.ts";

interface IconButtonProps extends Omit<ComponentProps<typeof Button>, "children"> {
  readonly label: string;
  readonly shortcut?: KeyId;
  readonly children: ReactNode;
}

/** A button that is only an icon, so it always says what it does when you point at it. */
export const IconButton = ({ label, shortcut, children, variant = "ghost", size = "icon", ...props }: IconButtonProps) => (
  <Tooltip>
    <TooltipTrigger render={<Button variant={variant} size={size} aria-label={label} {...props} />}>{children}</TooltipTrigger>
    <TooltipContent>
      {label} {shortcut !== undefined && <KeyHint of={shortcut} />}
    </TooltipContent>
  </Tooltip>
);
