import { Check } from "lucide-react";
import { appearances } from "@/lib/form-schema";

const labels = { classic: { name: "Classic", detail: "Black on white" }, paper: { name: "Paper", detail: "Warm, with book letters" }, meadow: { name: "Meadow", detail: "Calm green" } };

export function AppearancePicker({ value = "classic", onChange, disabled }: { value?: typeof appearances[number]; onChange: (value: typeof appearances[number]) => void; disabled: boolean }) {
  return <fieldset disabled={disabled} className="fold-appearance-options"><legend className="sr-only">Style</legend>{appearances.map(appearance => <label key={appearance} className="fold-appearance-option">
    <input type="radio" name="appearance" className="sr-only" value={appearance} checked={value === appearance} aria-describedby={`appearance-${appearance}`} onChange={() => onChange(appearance)} />
    <span className="fold-appearance-sample fold-form-surface" data-form-appearance={appearance} aria-hidden="true">Aa<span /></span>
    <strong>{labels[appearance].name}{value === appearance && <Check aria-hidden="true" />}</strong><span id={`appearance-${appearance}`}>{labels[appearance].detail}</span>
  </label>)}</fieldset>;
}
