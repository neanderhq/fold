import { ArrowDown, ArrowUp, ChevronDown, Copy, GripVertical, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { fieldTypes, isChoice, isContent, type FormBlock } from "@/lib/form-schema";
import { Disclosure } from "@/components/house/motion";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChoiceSelect } from "./fields";
import { typeIcons, typeLabels } from "./block-picker";

type Props = {
  block: FormBlock; controllers: FormBlock[]; index: number; count: number; expanded: boolean; disabled: boolean;
  /** What is still missing, said at the question itself. */
  issue?: string;
  /** The options and limits each question had in the types it was before. */
  remembered: Map<string, FormBlock>;
  dropTarget: boolean; onSelect: () => void; onChange: (next: FormBlock) => void;
  onMove: (direction: number) => void; onDuplicate: () => void; onDelete: () => void;
  onDragStart: () => void; onDragEnd: () => void; onDragOver: () => boolean; onDrop: () => void;
};

export function QuestionCard(props: Props) {
  const { block, controllers, index, count, expanded, disabled, issue, remembered } = props;
  const showVisibilitySettings = !isContent(block) && (controllers.length > 0 || Boolean(block.followUp));
  const showNumberLimits = block.type === "number" || block.type === "rating";
  const controller = controllers.find(item => item.id === block.followUp?.controllerId);
  const hasMatchingAnswer = Boolean(controller?.options?.includes(block.followUp?.equals ?? ""));
  const visibilitySummary = block.followUp
    ? controller && hasMatchingAnswer
      ? `When “${controller.label || "Untitled question"}” is “${block.followUp.equals}”`
      : "Needs attention"
    : "";
  const numberLimits = [
    block.min === undefined ? "" : `from ${block.min}`,
    block.max === undefined ? "" : `up to ${block.max}`,
  ].filter(Boolean).join(" ");
  const Icon = typeIcons[block.type];
  const labelId = index === 0 ? "question" : `label-${block.id}`;
  const update = (change: Partial<FormBlock>) => props.onChange({ ...block, ...change });
  function changeType(type: FormBlock["type"]) {
    if (type === block.type) return;
    remembered.set(`${block.id}:${block.type}`, block);
    const content = type === "heading" || type === "description", before = remembered.get(`${block.id}:${type}`);
    // Choices keep their options between the choice types, and come back after a visit to another type.
    const options = block.options ?? before?.options ?? [...remembered].filter(([key, item]) => key.startsWith(block.id) && item.options).at(-1)?.[1].options;
    props.onChange({
      id: block.id, type, label: block.label, description: block.description, startsPage: block.startsPage,
      required: !content && (isContent(block) ? before?.required ?? true : block.required), followUp: content ? undefined : block.followUp ?? before?.followUp,
      ...(isChoice(type) ? { options: options ?? ["Option 1", "Option 2"] } : {}),
      ...(type === "rating" ? { min: 1, max: before?.max ?? 5 } : type === "number" ? { min: before?.min, max: before?.max } : {}),
    });
  }
  return <section className={`fold-question ${expanded ? "is-selected" : ""} ${props.dropTarget ? "is-drop-target" : ""}`} data-block-id={block.id} data-issue={issue ? "" : undefined}
    onDragOver={event => { if (props.onDragOver()) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }}
    onDrop={event => { event.preventDefault(); props.onDrop(); }}>
    {block.startsPage && <div className="fold-page-break">New page</div>}
    <div className="fold-question-heading">
      <button type="button" className="fold-drag-handle" draggable={!disabled} disabled={disabled} aria-label={`Drag question ${index + 1} to another place`} aria-describedby="fold-reorder-help"
        onDragStart={event => { event.dataTransfer.setData("text/plain", block.id); event.dataTransfer.effectAllowed = "move"; props.onDragStart(); }} onDragEnd={props.onDragEnd}><GripVertical className="size-4" aria-hidden="true" /></button>
      <span className="fold-block-number">{index + 1}</span>
      <div className="fold-inline-label"><Label htmlFor={labelId} className="sr-only">{isContent(block) ? "Content" : "Question"}{expanded ? "" : ` ${index + 1}`}</Label><Textarea id={labelId} rows={1} className="fold-inline-question" value={block.label} placeholder={isContent(block) ? "Add some context…" : "Type your question…"} disabled={disabled} maxLength={2000} aria-invalid={Boolean(issue && !block.label.trim()) || undefined} aria-describedby={issue ? `issue-${block.id}` : undefined} onFocus={() => { if (!expanded) props.onSelect(); }} onChange={event => update({ label: event.target.value })} /></div>
      <button type="button" aria-label={`Settings for question ${index + 1}`} aria-expanded={expanded} aria-controls={`settings-${block.id}`} className="fold-question-row" onClick={props.onSelect}>
        <Icon className="size-4 shrink-0" /><ChevronDown className={`size-4 shrink-0 ${expanded ? "rotate-180" : ""}`} />
      </button>
    </div>
    {issue && <p id={`issue-${block.id}`} className="fold-issue">{issue}</p>}
    {expanded && <div id={`settings-${block.id}`} className="fold-question-settings space-y-4">
      <div className="fold-question-tools"><div className="w-44"><ChoiceSelect label={`Type of question ${index + 1}`} value={typeLabels[block.type]} options={fieldTypes.map(type => typeLabels[type])} disabled={disabled} onChange={value => changeType(fieldTypes.find(item => typeLabels[item] === value)!)} /></div><div className="flex gap-1">
        <Button size="icon-sm" variant="ghost" aria-label={`Move question ${index + 1} up`} disabled={disabled || index === 0} onClick={() => props.onMove(-1)}><ArrowUp /></Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Move question ${index + 1} down`} disabled={disabled || index === count - 1} onClick={() => props.onMove(1)}><ArrowDown /></Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Duplicate question ${index + 1}`} disabled={disabled || count >= 50} onClick={props.onDuplicate}><Copy /></Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Delete question ${index + 1}`} disabled={disabled} onClick={props.onDelete}><Trash2 /></Button>
      </div></div>
      {isChoice(block.type) && <div className="space-y-2">{block.options?.map((option, position) => <div key={position} className="fold-option-row"><span aria-hidden="true">{String.fromCharCode(65 + position)}</span><Label htmlFor={`option-${block.id}-${position}`} className="sr-only">Option {position + 1}</Label><Input id={`option-${block.id}-${position}`} value={option} maxLength={200} disabled={disabled} onChange={event => update({ options: block.options!.map((value, item) => item === position ? event.target.value : value) })} /><Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove option ${position + 1}`} disabled={disabled || (block.options?.length ?? 0) <= 2} onClick={() => update({ options: block.options!.filter((_, item) => item !== position) })}><X /></Button></div>)}<Button type="button" size="sm" variant="ghost" disabled={disabled || (block.options?.length ?? 0) >= 50} onClick={() => update({ options: [...block.options!, `Option ${(block.options?.length ?? 0) + 1}`] })}><Plus />Add option</Button></div>}
      {!isContent(block) && <div className="flex items-center justify-between gap-4"><Label htmlFor={index === 0 ? "required" : `required-${block.id}`}>Required question</Label><Switch id={index === 0 ? "required" : `required-${block.id}`} checked={block.required} disabled={disabled} onCheckedChange={required => update({ required })} /></div>}
      {index > 0 && <div className="flex items-center justify-between gap-4"><Label htmlFor={`new-page-${block.id}`}>Start a new page here</Label><Switch id={`new-page-${block.id}`} checked={Boolean(block.startsPage)} disabled={disabled} onCheckedChange={enabled => update({ startsPage: enabled ? true : undefined })} /></div>}
      {!isContent(block) && <div className="grid gap-2"><Label htmlFor={`description-${block.id}`}>Help text</Label><Textarea id={`description-${block.id}`} rows={1} className="fold-help-text" value={block.description ?? ""} placeholder="Optional, shown under the question" disabled={disabled} maxLength={2000} onChange={event => update({ description: event.target.value })} /></div>}
    </div>}
    {(showVisibilitySettings || showNumberLimits) && <div className="fold-question-constraints">
      {showVisibilitySettings && <Disclosure title={<Summary name="When to show it" value={visibilitySummary || "Always"} />}>
        <div className="grid gap-3 pt-2 pb-3">
          <div className="grid gap-2">
            <Label htmlFor={`controller-${block.id}`}>Show this question</Label>
            <Select value={controller?.id ?? (block.followUp ? "invalid" : "always")} disabled={disabled} onValueChange={value => {
              const next = controllers.find(item => item.id === value);
              update({ followUp: next ? { controllerId: next.id, equals: next.options?.[0] ?? "" } : undefined });
            }}>
              <SelectTrigger id={`controller-${block.id}`} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent className="max-w-[calc(100vw-3rem)]">
                <SelectItem value="always">Always</SelectItem>
                {block.followUp && !controller && <SelectItem value="invalid" disabled>Its question is gone</SelectItem>}
                {controllers.map(item => <SelectItem key={item.id} value={item.id} className="whitespace-normal break-words">Depending on “{item.label || "Untitled question"}”</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {controller && block.followUp && <div className="grid gap-2">
            <Label>When the answer is</Label>
            <ChoiceSelect label="When the answer is" value={hasMatchingAnswer ? block.followUp.equals : ""} options={[...new Set(controller.options?.filter(option => option.trim()))]} disabled={disabled} onChange={equals => update({ followUp: { controllerId: controller.id, equals } })} />
          </div>}
        </div>
      </Disclosure>}
      {showNumberLimits && <Disclosure title={<Summary name={block.type === "rating" ? "Number of stars" : "Limits"} value={block.type === "rating" ? String(block.max ?? 5) : numberLimits || "None"} />}>
        <div className="grid grid-cols-2 gap-3 pt-2 pb-3">
          {(block.type === "rating" ? ["max"] as const : ["min", "max"] as const).map(bound => <div key={bound} className="grid min-w-0 gap-2">
            <Label htmlFor={`${bound}-${block.id}`}>{block.type === "rating" ? "Stars, 2 to 10" : bound === "min" ? "Smallest number" : "Largest number"}</Label>
            <Input id={`${bound}-${block.id}`} type="number" step={block.type === "rating" ? 1 : "any"} value={block[bound] ?? ""} disabled={disabled}
              onChange={event => update({ [bound]: event.target.value === "" ? undefined : Number(event.target.value) })} />
          </div>)}
        </div>
      </Disclosure>}
    </div>}
  </section>;
}

function Summary({ name, value }: { name: string; value: string }) {
  return <span className="fold-summary">{name}<span>{value}</span></span>;
}
