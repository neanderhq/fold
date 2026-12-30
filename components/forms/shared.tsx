"use client";

import { useLayoutEffect, useRef } from "react";
import { FileText } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { LogoLoader } from "@/components/house/loader";

export function ErrorNotice({ message }: { message: string }) {
  return <Alert variant="destructive" className="*:data-[slot=alert-description]:text-red-800 dark:*:data-[slot=alert-description]:text-red-300"><AlertDescription>{message}</AlertDescription></Alert>;
}

let left = -Infinity, beat: CSSNumberish | null = null;
/** The product's logo with a heartbeat, in the middle of what is loading. When one place takes over from another, such as a page from its route, the heart goes on without a pause. */
export function Loading({ title, label = "Loading…", size }: { title?: string; label?: string; size?: "small" }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const [appear, ...heart] = place.current!.getAnimations({ subtree: true }).sort((a, b) => Number((b.effect as KeyframeEffect).target === place.current) - Number((a.effect as KeyframeEffect).target === place.current));
    if (performance.now() - left < 300) { appear?.finish(); if (beat !== null) heart.forEach(item => { item.startTime = beat; }); }
    return () => { left = performance.now(); beat = heart[0]?.startTime ?? null; };
  }, []);
  return <div ref={place} data-page-loader="" data-size={size} className="fold-loading">{title && <h1 className="sr-only">{title}</h1>}<LogoLoader mark={<ProductMark />} label={label} size={size} /></div>;
}

/** The product's logo, filling the circle it stands in. */
export function ProductMark() { return <span className="fold-heart-mark"><FileText aria-hidden="true" /></span>; }

export function StatusPill({ form }: { form: { archived: boolean; isPublished: boolean; hasChanges: boolean } }) {
  const [tone, label] = form.archived ? ["neutral", "Archived"] : !form.isPublished ? ["neutral", "Draft"] : form.hasChanges ? ["warning", "Unpublished changes"] : ["success", "Published"];
  return <Badge variant="secondary" data-status-badge={tone}>{label}</Badge>;
}
