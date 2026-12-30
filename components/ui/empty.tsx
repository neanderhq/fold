import * as React from "react"
import { cn } from "../../lib/utils"

// Stock shadcn/ui Empty, only the parts the lists use.
const part = (slot: string, base: string) => function Part({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot={slot} className={cn(base, className)} {...props} />
}
export const Empty = part("empty", "flex min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg px-4 py-10 text-center text-balance")
export const EmptyHeader = part("empty-header", "flex max-w-sm flex-col items-center gap-2 text-center")
export const EmptyMedia = part("empty-media", "mb-2 flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-foreground [&_svg]:pointer-events-none [&_svg]:size-5")
export const EmptyTitle = part("empty-title", "text-base font-semibold")
export const EmptyDescription = part("empty-description", "text-sm text-muted-foreground")
export const EmptyContent = part("empty-content", "flex w-full max-w-sm min-w-0 flex-col items-center gap-4 text-sm")
