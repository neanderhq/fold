"use client";

import { useState } from "react";
import Link from "next/link";
import { api, messageOf } from "@/lib/api-client";
import { exactDate } from "@/lib/dates";
import type { AlertView, DeliveryRow, SheetsConnection, SheetsView } from "@/lib/response-delivery";
import { useApi } from "@/lib/use-api";
import { Disclosure } from "@/components/house/motion";
import { SettingRow } from "@/components/house/setting-row";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "@/components/workspace/shell";
import { Confirm } from "./list-parts";
import { SheetsSettings } from "./sheets-settings";

type DeliveryView = { alert: AlertView; sheets: SheetsView; recent: DeliveryRow[] };

/** Google Sheets waits until Neander gives this app access. Everything behind it still works: set this to true to show it again. Until then only a form connected earlier says that it is paused. */
const showSheets: boolean = false;

const words: Record<DeliveryRow["status"], string> = {
  pending: "Waiting to be sent", queued: "On its way", accepted: "Sent", delivered: "Sent", rejected: "Could not be sent",
  expired: "Not sent in time", failed: "Could not be sent", cancelled: "Not sent, alerts were off", uncertain: "Not sure if it was sent",
};

export function ResponseAlerts({ id }: { id: string }) {
  const { zone } = useWorkspace();
  const path = `/api/forms/${id}/integrations`;
  const { data, error: loadError, refresh } = useApi<DeliveryView>(path, id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [wanted, setWanted] = useState<boolean | null>(null);
  async function perform(body: Record<string, unknown>) {
    setBusy(true); setError("");
    try { await api(path, "POST", body); } catch (cause) { setError(messageOf(cause)); }
    await refresh();
    setWanted(null); setBusy(false);
  }
  const alert = data?.alert, on = wanted ?? alert?.enabled ?? false;
  const recent = data?.recent.filter(row => row.kind === "alert").slice(0, 5) ?? [];
  return <>
    <SettingRow id="alerts" label="Email me new responses" control="switch" error={error || loadError?.message} status={wanted === null && alert ? alert.enabled ? "Alerts are on." : "Alerts are off." : ""}
      help={alert && !alert.configured ? "Email is not available right now. Try again later." : `Sent to ${alert?.address ?? "your address"}, with a link to the response and without the answers. After 20 emails in one hour, one last email says that more are coming in.`}>
      {alert ? <Switch id="alerts" checked={on} aria-describedby="alerts-help" disabled={busy || (!alert.configured && !on)} onCheckedChange={next => { setWanted(next); void perform({ action: next ? "alert-start" : "alert-disable" }); }} /> : !loadError && <Skeleton className="h-5 w-9 rounded-full" />}
    </SettingRow>
    {recent.length > 0 && <div className="fold-recent"><Disclosure title="Recent emails">
      <ul>{recent.map(item => <li key={item.responseId}>
        <div><p>{words[item.status]}</p><p><time dateTime={item.updatedAt}>{exactDate(item.updatedAt, zone)}</time>{item.detail && ` · ${item.detail}`}</p></div>
        {item.canCheckMail && ["pending", "queued", "rejected", "uncertain"].includes(item.status) && <Button data-action="secondary" size="sm" variant="outline" disabled={busy} onClick={() => void perform({ action: "retry", responseId: item.responseId, kind: "alert", retryKey: item.retryKey })}>{item.status === "rejected" ? "Send again" : "Check again"}</Button>}
        <Button asChild size="sm" variant="ghost"><Link href={`/forms/${id}/responses?response=${item.responseId}`}>Open response</Link></Button>
      </li>)}</ul>
    </Disclosure></div>}
    {data && (showSheets ? <SheetsSettings settings={data.sheets} busy={busy} onAction={perform} />
      : data.sheets.connection && <PausedSheet connection={data.sheets.connection} busy={busy} disconnect={async () => { await api(path, "POST", { action: "sheets-disconnect" }); await refresh(); }} />)}
  </>;
}

function PausedSheet({ connection, busy, disconnect }: { connection: SheetsConnection; busy: boolean; disconnect: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  return <SettingRow id="sheets" label="Google Sheets is paused"
    help={`New responses are not added to the tab “${connection.title}”. They are all saved here, and Export CSV gives you a file for your spreadsheet. The connection is kept.`}>
    <div className="flex flex-wrap gap-2 sm:justify-end"><Button asChild data-action="secondary" variant="outline"><a href={`https://docs.google.com/spreadsheets/d/${connection.spreadsheetId}/edit#gid=${connection.sheetId}`} target="_blank" rel="noreferrer">Open spreadsheet</a></Button>
    <Button data-action="secondary" variant="outline" disabled={busy} onClick={() => setAsking(true)}>Disconnect</Button></div>
    <Confirm open={asking} onOpenChange={setAsking} title="Disconnect Google Sheets?" action="Disconnect" run={disconnect}>
      This form forgets the spreadsheet. The rows already in it stay, and so do all responses here.
    </Confirm>
  </SettingRow>;
}
