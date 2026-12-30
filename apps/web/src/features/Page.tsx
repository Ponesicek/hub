import { Link } from "@tanstack/react-router";
import { Settings } from "lucide-react";
import type { ReactNode } from "react";

interface PageProps {
  readonly title: ReactNode;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
  readonly wide?: boolean;
}

export const Page = ({ title, aside, children, wide = false }: PageProps) => (
  <div className={`mx-auto w-full px-4 pt-6 pb-28 md:px-8 md:pt-10 md:pb-16 ${wide ? "max-w-6xl" : "max-w-3xl"}`}>
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <h1 className="text-3xl leading-tight font-bold tracking-tight md:text-4xl">{title}</h1>
      <div className="flex items-center gap-2">
        {aside}
        {/* On a computer this is in the sidebar. */}
        <Link to="/settings" aria-label="Settings" className="grid size-10 place-items-center rounded-lg text-muted hover:bg-hover md:hidden">
          <Settings size={20} />
        </Link>
      </div>
    </header>
    {children}
  </div>
);

export const Section = ({ title, aside, children }: { readonly title: string; readonly aside?: ReactNode; readonly children: ReactNode }) => (
  <section className="mt-9 first:mt-0">
    <div className="mb-1.5 flex min-h-8 items-center justify-between gap-4 px-2">
      <h2 className="text-lg font-bold">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

export const Empty = ({ children }: { readonly children: ReactNode }) => (
  <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-pretty text-muted">{children}</p>
);
