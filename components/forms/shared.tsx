"use client";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";

export function ErrorNotice({ message }: { message: string }) {
  return <Alert variant="destructive" className="*:data-[slot=alert-description]:text-red-800 dark:*:data-[slot=alert-description]:text-red-300"><AlertDescription>{message}</AlertDescription></Alert>;
}

export function Loading() {
  return <div role="status" className="space-y-4 py-12"><span className="sr-only">Loading…</span><Skeleton className="h-8 w-48" /><Skeleton className="h-32 w-full" /></div>;
}

export function StatusPill({ form }: { form: { archived: boolean; isPublished: boolean; hasChanges: boolean } }) {
  const [tone, label] = form.archived ? ["neutral", "Archived"] : !form.isPublished ? ["neutral", "Draft"] : form.hasChanges ? ["warning", "Unpublished changes"] : ["success", "Published"];
  return <Badge variant="secondary" data-status-badge={tone}>{label}</Badge>;
}
