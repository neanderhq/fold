import { useState } from "react";
import { CalendarDays, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";

export function DateFilter({ id, value, onChange, min, max }: {
  id: "from" | "to"; value: string; onChange: (value: string) => void; min?: string; max?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = value ? new Date(value + "T00:00:00Z") : undefined;
  return <div className="flex gap-1">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" className="flex-1 justify-between font-normal">
          {selected?.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" }) ?? "Any date"}
          <CalendarDays className="text-muted-foreground" />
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
      </PopoverContent>
    </Popover>
    {value && <Button type="button" variant="ghost" size="icon" aria-label={`Clear ${id} date`} onClick={() => onChange("")}><X /></Button>}
  </div>;
}
