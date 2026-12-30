import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { shortDate } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";

// A calendar day such as 2026-12-30. UTC here only keeps the day from moving; the server reads it in the workspace's time zone.
export function DateFilter({ label, value, onChange, min, max }: { label: "From" | "To"; value: string; onChange: (value: string) => void; min?: string; max?: string }) {
  const [open, setOpen] = useState(false);
  const selected = value ? new Date(value + "T00:00:00Z") : undefined;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" data-action="secondary" variant="outline" className="justify-between font-normal md:w-44" aria-label={`${label}: ${value ? shortDate(value + "T00:00:00Z", "UTC") : "any date"}`}>
        <span><span className="text-muted-foreground">{label}</span> {value ? shortDate(value + "T00:00:00Z", "UTC") : "any date"}</span>
        <CalendarDays className="text-muted-foreground" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" collisionPadding={12} className="w-auto max-h-[var(--radix-popover-content-available-height)] overflow-auto p-0">
      <Calendar mode="single" timeZone="UTC" autoFocus selected={selected}
        defaultMonth={selected ?? ((min || max) ? new Date((min || max) + "T00:00:00Z") : undefined)}
        disabled={day => {
          const date = day.toISOString().slice(0, 10);
          return Boolean((min && date < min) || (max && date > max));
        }}
        onSelect={day => { onChange(day?.toISOString().slice(0, 10) ?? ""); setOpen(false); }} />
      {value && <div className="border-t p-2"><Button variant="ghost" className="w-full" onClick={() => { onChange(""); setOpen(false); }}>Any date</Button></div>}
    </PopoverContent>
  </Popover>;
}
