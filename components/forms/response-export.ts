import { ApiError, send } from "@/lib/api-client";

/** The first line can hold line breaks inside a question, so it ends at the first break outside quotes. */
export function withoutHeader(csv: string) {
  let quoted = false;
  for (let index = 0; index < csv.length; index++) {
    if (csv[index] === '"') quoted = !quoted;
    else if (csv[index] === "\n" && !quoted) return csv.slice(index + 1);
  }
  return "";
}

export const fileName = (title: string) => `${title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "Form"} responses.csv`;

/** Always one file. A large export arrives in parts, which are joined here. */
export async function downloadResponses(formId: string, title: string, filters: URLSearchParams) {
  const path = `/api/forms/${formId}/export`;
  const params = new URLSearchParams(filters);
  params.set("headings", "questions");
  let batch = 0, after = "";
  const parts: string[] = [];
  for (;;) {
    if (batch) params.set("batch", String(batch));
    if (after) params.set("after", after);
    let response: Response;
    try { response = await send(`${path}?${params}`); }
    catch (cause) {
      if (!(cause instanceof ApiError) || cause.code !== "EXPORT_SIZE" || batch === 1) throw cause;
      batch = batch ? Math.floor(batch / 2) : 100;
      continue;
    }
    // text() would drop the mark that tells a spreadsheet how to read the letters.
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
    parts.push(parts.length ? withoutHeader(text) : text);
    const next = response.headers.get("link")?.match(/[?&]after=([^&>]+)/)?.[1];
    if (!next || next === after) break;
    after = next;
  }
  const url = URL.createObjectURL(new Blob(parts, { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName(title);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
