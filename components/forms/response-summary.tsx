import { useState } from "react";
import { BarChart3, Star } from "lucide-react";
import type { QuestionSummary } from "@/lib/response-summary";
import { plural } from "@/lib/dates";
import { useApi } from "@/lib/use-api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyList, ListProblem } from "./list-parts";

export function ResponseSummary({ id, query, filtered, clear }: { id: string; query: string; filtered: boolean; clear: () => void }) {
  const { data, error, refresh } = useApi<QuestionSummary[]>(`/api/forms/${id}/summary?${query}`, id);
  if (error) return <ListProblem message={error.message} retry={() => void refresh()} />;
  if (!data) return <div role="status" className="fold-summary-cards"><span className="sr-only">Loading summary…</span>{[0, 1].map(item => <Skeleton key={item} data-loader="shimmer" className="h-56 rounded-xl" />)}</div>;
  if (!data.length) return <div data-panel=""><EmptyList filtered={filtered} icon={<BarChart3 />} title={filtered ? "No matching answers" : "Nothing to count yet"} action={filtered ? <Button data-action="secondary" variant="outline" onClick={clear}>Clear filters</Button> : undefined}>{filtered ? "Try another word or clear the filters." : "Ratings and choices are added up here as answers arrive."}</EmptyList></div>;
  // The same question can stand here twice when its choices were changed between two versions.
  const labels = data.map(summary => summary.label);
  return <section aria-label="Summary of answers" className="fold-summary-cards">{data.map((summary, index) => <div key={summary.key} data-panel="" className="fold-summary-card">
    <h2>{summary.label}</h2><p>{plural(summary.answered, "answer")}{labels.filter(label => label === summary.label).length > 1 ? ` · version ${labels.slice(0, index + 1).filter(label => label === summary.label).length} of this question` : ""}</p>
    {summary.average !== null && <p className="fold-average"><Star aria-hidden="true" /><strong>{summary.average.toFixed(1)}</strong><span>of {summary.options.length} on average</span></p>}
    <Options summary={summary} />
  </div>)}</section>;
}

const few = 10;
/** Every answer someone could choose, in the order of the form. A long list starts with the ones chosen most, so it does not stretch the card beside it. */
function Options({ summary }: { summary: QuestionSummary }) {
  const [all, setAll] = useState(false);
  const long = summary.options.length > few + 2;
  const most = new Set([...summary.options].sort((left, right) => right.count - left.count).slice(0, few));
  const shown = long && !all ? summary.options.filter(option => most.has(option)) : summary.options;
  return <><div className="mt-5 grid gap-4">{shown.map(option => <div key={option.label}>
      <div className="mb-1.5 flex items-start justify-between gap-4 text-sm"><span className="min-w-0 break-words">{summary.type === "rating" ? plural(Number(option.label), "star") : option.label}</span><span className="shrink-0 tabular-nums text-muted-foreground">{option.count.toLocaleString("en-US")} · {summary.answered ? Math.round(option.count / summary.answered * 100) : 0}%</span></div>
      <progress className="fold-summary-progress" aria-label={option.label} value={option.count} max={summary.answered || 1} />
    </div>)}</div>
    {long && <Button data-action="secondary" variant="outline" size="sm" className="mt-4" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${summary.options.length}`}</Button>}</>;
}
