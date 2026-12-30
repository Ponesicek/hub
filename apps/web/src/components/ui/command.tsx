import * as React from "react"
import * as CommandPrimitive from "@ui-sdk/react/command"
import { cn } from "cn"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog.tsx"

function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Command>) {
  return (
    <CommandPrimitive.Command
      className={cn(
        "flex size-full flex-col overflow-hidden bg-transparent text-popover-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title?: string
  description?: string
  className?: string
  showCloseButton?: boolean
  children: React.ReactNode
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn(
          "block max-w-160 overflow-hidden p-0 max-md:top-3 max-md:bottom-auto max-md:mx-3 max-md:w-auto max-md:rounded-b-xl",
          className
        )}
        showCloseButton={showCloseButton}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  )
}

function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandInput>) {
  return (
    <CommandPrimitive.CommandInput
      aria-label={props.placeholder || "Search"}
      className={cn(
        "h-12 w-full shrink-0 border-b border-border bg-transparent px-4 text-base outline-none placeholder:text-fg-4",
        className
      )}
      {...props}
    />
  )
}

function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandList>) {
  return (
    <CommandPrimitive.CommandList
      className={cn(
        "no-scrollbar max-h-[min(23rem,60dvh)] scroll-py-1.5 p-1.5 overflow-x-hidden overflow-y-auto outline-none",
        className
      )}
      {...props}
    />
  )
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandEmpty>) {
  return (
    <CommandPrimitive.CommandEmpty
      className={cn(
        "py-6 text-center text-sm not-data-empty:py-0",
        className
      )}
      {...props}
    />
  )
}

function CommandGroup({
  className,
  heading,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof CommandPrimitive.CommandGroup>,
  "children"
> & {
  children?: React.ReactNode
} & {
  heading?: React.ReactNode
}) {
  return (
    <CommandPrimitive.CommandGroup
      className={cn(
        "overflow-hidden text-foreground **:[[cmdk-group-heading]]:px-2.5 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
        className
      )}
      {...props}
    >
      {heading && (
        <CommandPrimitive.CommandGroupLabel cmdk-group-heading="">
          {heading}
        </CommandPrimitive.CommandGroupLabel>
      )}
      {children}
    </CommandPrimitive.CommandGroup>
  )
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandSeparator>) {
  return (
    <CommandPrimitive.CommandSeparator
      className={cn("-mx-1 my-1 h-px bg-border/50", className)}
      {...props}
    />
  )
}

function CommandItem({
  className,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof CommandPrimitive.CommandItem>,
  "children"
> & {
  children?: React.ReactNode
}) {
  return (
    <CommandPrimitive.CommandItem
      className={cn(
        "group/command-item relative flex min-h-9 cursor-default items-center gap-3 rounded-md px-2.5 pointer-coarse:min-h-11 py-1.5 text-sm outline-hidden select-none in-data-[slot=dialog-content]:rounded-md data-highlighted:bg-muted data-highlighted:text-foreground data-highlighted:bg-selected data-highlighted:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5 data-highlighted:*:[svg]:text-foreground data-selected:*:[svg]:text-foreground",
        className
      )}
      {...props}
    >
      {children}
    </CommandPrimitive.CommandItem>
  )
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandShortcut>) {
  return (
    <CommandPrimitive.CommandShortcut
      className={cn(
        "ml-auto text-[0.625rem] tracking-widest text-muted-foreground group-data-highlighted/command-item:text-foreground group-data-selected/command-item:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
}
