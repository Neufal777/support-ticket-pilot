import * as React from "react"
import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full border border-hr-border-cta bg-hr-panel px-3 py-2 text-base transition-[color,box-shadow] outline-none placeholder:text-hr-ink-4 focus-visible:border-hr-ink-strong focus-visible:shadow-[inset_2px_0_0_var(--hr-rust)] disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 md:text-sm  dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
