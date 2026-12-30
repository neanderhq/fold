"use client";

import { ChevronLeft, ChevronRight, Star, Trash2 } from "lucide-react";
import { answerWords, blocksOf, isBlockVisible, isContent, type Answer, type FormBlock } from "@/lib/form-schema";
import { exactDate } from "@/lib/dates";
import type { SavedResponse } from "@/lib/form-types";
import { useApi } from "@/lib/use-api";
import { RecordDrawer } from "@/components/house/record-drawer";
import { Button } from "@/components/ui/button";
import { ErrorNotice, Loading } from "./shared";

/** One response with the questions as that person saw them. */
export function ResponseDrawer({ formId, id, known, zone, titleOf, close, previous, next, onDelete }: {
  formId: string; id: string; known?: SavedResponse; zone: string; titleOf: (response: SavedResponse) => string; close: () => void;
  previous?: () => void; next?: () => void; onDelete: (response: SavedResponse) => void;
}) {
  return known ? <Drawer response={known} {...{ zone, titleOf, close, previous, next, onDelete }} /> : <Fetched path={`/api/forms/${formId}/responses/${id}`} {...{ zone, titleOf, close, onDelete }} />;
}

// Opened from a link in an e-mail: the response can be on another page of the table.
function Fetched({ path, ...rest }: { path: string } & Omit<Parameters<typeof Drawer>[0], "response">) {
  const { data, error } = useApi<SavedResponse>(path);
  return <Drawer response={data} problem={error && ("status" in error && error.status === 404 ? "This response no longer exists." : error.message)} {...rest} />;
}

function Drawer({ response, problem, zone, titleOf, close, previous, next, onDelete }: {
  response?: SavedResponse; problem?: string; zone: string; titleOf: (response: SavedResponse) => string; close: () => void;
  previous?: () => void; next?: () => void; onDelete: (response: SavedResponse) => void;
}) {
  return <RecordDrawer open close={close} title={response ? titleOf(response) : "Response"} footer={response && <div className="fold-drawer-foot">
    <Button variant="ghost" onClick={() => onDelete(response)}><Trash2 aria-hidden="true" />Delete</Button>
    <span className="ml-auto flex gap-2">
      <Button data-action="secondary" variant="outline" disabled={!previous} onClick={previous}><ChevronLeft aria-hidden="true" />Previous</Button>
      <Button data-action="secondary" variant="outline" disabled={!next} onClick={next}>Next<ChevronRight aria-hidden="true" /></Button>
    </span>
  </div>}>
    {problem ? <ErrorNotice message={problem} /> : !response ? <Loading label="Loading response…" size="small" /> : <div key={response.id} className="grid gap-5">
      <p className="text-sm text-muted-foreground">Sent <time dateTime={response.createdAt}>{exactDate(response.createdAt, zone)}</time></p>
      <dl className="fold-answers">{blocksOf(response.schemaSnapshot).filter(block => !isContent(block) && isBlockVisible(block, response.answers)).map(block => <div key={block.id}>
        <dt>{block.label}</dt><dd><FullAnswer block={block} value={response.answers[block.id]} /></dd>
      </div>)}</dl>
    </div>}
  </RecordDrawer>;
}

function FullAnswer({ block, value }: { block: FormBlock; value: Answer | undefined }) {
  if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) return <span className="text-muted-foreground">No answer</span>;
  if (block.type === "rating") return <Rating value={String(value)} max={block.max ?? 5} />;
  if (block.type === "email") return <a className="fold-text-link" href={`mailto:${encodeURIComponent(String(value))}`}>{String(value)}</a>;
  if (Array.isArray(value)) return <ul>{value.map(item => <li key={item}>{item}</li>)}</ul>;
  return <>{answerWords(value)}</>;
}

export function Rating({ value, max }: { value: string; max: number }) {
  return <span className="inline-flex items-center gap-1 tabular-nums"><Star className="size-3.5 fill-current text-amber-500" aria-hidden="true" />{value}<span className="text-muted-foreground"> / {max}</span></span>;
}
