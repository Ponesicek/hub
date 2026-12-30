import type { ButtonHTMLAttributes, ReactNode } from "react";

const looks = {
  strong: "bg-strong text-on-strong hover:opacity-90",
  normal: "border border-line bg-surface hover:bg-hover",
  quiet: "hover:bg-hover",
  danger: "text-danger hover:bg-hover",
} as const;

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly look?: keyof typeof looks;
  readonly size?: "small" | "normal";
}

export const buttonClass = (look: keyof typeof looks = "normal", size: "small" | "normal" = "normal"): string =>
  `inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[0.625rem] font-semibold whitespace-nowrap select-none disabled:opacity-50 ${
    size === "small" ? "min-h-8 px-2.5 text-sm pointer-coarse:min-h-10" : "min-h-10 px-4 pointer-coarse:min-h-11"
  } ${looks[look]}`;

export const Button = ({ look, size, className = "", type = "button", ...props }: ButtonProps) => (
  <button type={type} className={`${buttonClass(look, size)} ${className}`} {...props} />
);

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly label: string;
  readonly children: ReactNode;
}

export const IconButton = ({ label, className = "", type = "button", ...props }: IconButtonProps) => (
  <button
    type={type}
    aria-label={label}
    title={label}
    className={`inline-grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-ink pointer-coarse:size-10 ${className}`}
    {...props}
  />
);

export const Key = ({ children }: { readonly children: ReactNode }) => (
  <kbd className="inline-grid h-5 min-w-5 place-items-center rounded-[5px] border border-line bg-bg px-1 font-sans text-xs font-semibold text-muted pointer-coarse:hidden">
    {children}
  </kbd>
);
