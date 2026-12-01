import type { SheetsView } from "@/lib/response-delivery";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function SheetsSettings({ settings, busy, onAction }: {
  settings: SheetsView;
  busy: boolean;
  onAction: (body: Record<string, unknown>) => Promise<void>;
}) {
  const { connection, mappingIssue } = settings;
  return <Card className="min-w-0 shadow-none">
    <CardHeader><CardTitle><h2 id="sheets-heading">Google Sheets</h2></CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <div role="status" aria-label="Sheets status" className="space-y-2 text-sm">
        <p className="font-semibold">Google Sheets sync paused</p>
        <p className="text-muted-foreground">Neander does not provide Sheets access for this app. Responses stay in Fold and can be exported from Responses.</p>
        {mappingIssue && <p className="break-words text-destructive">{mappingIssue}</p>}
      </div>
      {connection && <>
        <a className="inline-block break-words text-sm text-primary underline" href={`https://docs.google.com/spreadsheets/d/${connection.spreadsheetId}/edit#gid=${connection.sheetId}`} target="_blank" rel="noreferrer">{connection.title} ↗</a>
        <div className="space-y-2 text-sm">
          <h3 className="font-medium">Previously selected columns</h3>
          <ul className="list-inside list-disc break-words text-muted-foreground">
            <li>Response ID</li>
            <li>Submitted (UTC)</li>
            {connection.fields.map(field => <li key={field.id}>{field.label}</li>)}
          </ul>
        </div>
        <p className="text-sm text-muted-foreground">Disconnecting removes this mapping and cancels outstanding writes. Existing Google rows stay in the spreadsheet.</p>
        <Button variant="outline" disabled={busy} onClick={() => void onAction({ action: "sheets-disconnect" })}>Disconnect Google Sheets</Button>
      </>}
    </CardContent>
  </Card>;
}
