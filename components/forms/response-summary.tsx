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
  if (!data) return <div role="status" className="grid gap-4 lg:grid-cols-2"><span className="sr-only">Loading summary…</span>{[0, 1].map(item => <Skeleton key={item} data-loader="shimmer" className="h-56 rounded-xl" />)}</div>;
  if (!data.length) return <div data-panel=""><EmptyList filtered={filtered} icon={<BarChart3 />} title={filtered ? "No matching answers" : "Nothing to count yet"} action={filtered ? <Button data-action="secondary" variant="outline" onClick={clear}>Clear filters</Button> : undefined}>{filtered ? "Try another word or clear the filters." : "Ratings and choices are added up here as answers arrive."}</EmptyList></div>;
  // The same question can stand here twice when its choices were changed between two versions.
  const labels = data.map(summary => summary.label);
  return <section aria-label="Summary of answers" className="grid items-start gap-4 lg:grid-cols-2">{data.map((summary, index) => <div key={summary.key} data-panel="" className="fold-summary-card">
    <h2>{summary.label}</h2><p>{plural(summary.answered, "answer")}{labels.filter(label => label === summary.label).length > 1 ? ` · version ${labels.slice(0, index + 1).filter(label => label === summary.label).length} of this question` : ""}</p>
    {summary.average !== null && <p className="fold-average"><Star aria-hidden="true" /><strong>{summary.average.toFixed(1)}</strong><span>of {summary.options.length} on average</span></p>}
    <div className="mt-5 grid gap-4">{summary.options.map(option => <div key={option.label}>
      <div className="mb-1.5 flex items-start justify-between gap-4 text-sm"><span className="min-w-0 break-words">{summary.type === "rating" ? plural(Number(option.label), "star") : option.label}</span><span className="shrink-0 tabular-nums text-muted-foreground">{option.count.toLocaleString("en-US")} · {summary.answered ? Math.round(option.count / summary.answered * 100) : 0}%</span></div>
      <progress className="fold-summary-progress" aria-label={option.label} value={option.count} max={summary.answered || 1} />
    </div>)}</div>
  </div>)}</section>;
}
