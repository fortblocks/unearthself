import { type ButtonHTMLAttributes, forwardRef } from "react";
import { cn } from "@/lib/cn";
import { deskButtonClass, type DeskButtonLevel } from "@/lib/desk-styles";

type Variant = "primary" | "ghost" | "outline" | "coal" | "desk";

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: Variant;
    /** Only read by the leads-desk `desk` variant (CO-10). */
    level?: DeskButtonLevel;
  }
>(function Button({ className, variant = "primary", level = "primary", ...props }, ref) {
  if (variant === "desk") {
    return (
      <button
        ref={ref}
        className={deskButtonClass(level, className ?? "")}
        aria-busy={level === "loading" ? true : undefined}
        {...props}
      />
    );
  }
  return (
    <button
      ref={ref}
      className={cn(
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-xs px-4 text-sm font-semibold transition-opacity duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ember disabled:opacity-40",
        variant === "primary" && "bg-ember text-paper hover:opacity-90",
        variant === "coal" && "bg-coal text-fossil hover:opacity-90",
        variant === "ghost" && "text-shale hover:text-coal",
        variant === "outline" && "border border-line-strong text-coal hover:border-coal",
        className,
      )}
      {...props}
    />
  );
});
