import { blocksOf, isContent, type FormSchema } from "../lib/form-schema";
import type { SheetsConnection } from "../lib/response-delivery";

export const sheetsUnavailable = "Google Sheets sync is paused. Neander does not provide Sheets access for this app.";

export function mappingIssue(connection: SheetsConnection, schema: FormSchema | null) {
  const fields = schema ? blocksOf(schema).filter(block => !isContent(block)) : [];
  const removed = connection.fields.find(field => !fields.some(current => current.id === field.id && current.type === field.type));
  return removed ? `The mapped field “${removed.label}” was removed or changed type.` : null;
}
