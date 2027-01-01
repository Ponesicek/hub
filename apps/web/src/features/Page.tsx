import type { ReactNode } from "react";

interface PageProps {
  /** The page's name or its breadcrumb. */
  readonly title: ReactNode;
  readonly actions?: ReactNode;
  /** What's in it fills the page and scrolls by itself. */
  readonly fills?: boolean;
  readonly children: ReactNode;
}

/** Every page is the same frame: a thin bar that says where you are, and content under it. */
export const Page = ({ title, actions, fills = false, children }: PageProps) => (
  <div className="flex h-full min-h-0 flex-col">
    <header className="flex h-11 shrink-0 items-center gap-2 border-b px-5 max-md:h-13 max-md:px-4">
      <div className="flex min-w-0 flex-1 items-center gap-2">{title}</div>
      <div className="flex shrink-0 items-center gap-1">{actions}</div>
    </header>
    <div id="page" className={`min-h-0 flex-1 ${fills ? "flex flex-col" : "overflow-y-auto"}`}>
      {children}
    </div>
  </div>
);

export const PageTitle = ({ children }: { readonly children: ReactNode }) => (
  <h1 className="truncate text-sm font-medium max-md:text-base max-md:font-semibold">{children}</h1>
);

interface GroupProps {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly count?: ReactNode;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}

/** A named part of a list. Its header stays in view while you scroll through it. */
export const Group = ({ icon, title, count, aside, children }: GroupProps) => (
  <section className="pb-1.5">
    <div className="sticky top-0 z-10 bg-background px-2 pt-2 pb-0.5">
      <div className="flex h-8 items-center gap-2.5 rounded-md bg-group px-3 max-md:h-9.5 max-md:gap-3 max-md:px-2">
        {icon}
        <h2 className="text-sm font-medium">{title}</h2>
        {count !== undefined && <span className="text-fg-3 tabular-nums">{count}</span>}
        <span className="flex-1" />
        {aside}
      </div>
    </div>
    {children}
  </section>
);

export const Empty = ({ title, children }: { readonly title: string; readonly children?: ReactNode }) => (
  <div className="grid h-full min-h-60 place-content-center justify-items-center gap-1 px-6 text-center">
    <p className="font-medium">{title}</p>
    {children !== undefined && <div className="max-w-80 text-pretty text-fg-3">{children}</div>}
  </div>
);
