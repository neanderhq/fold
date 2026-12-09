"use client";
import { useEffect, useState } from "react";

// proxy.ts sets this cookie only on demo deployments.
export function DemoBanner() {
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    if (window.self !== window.top) return;
    setDemo(document.cookie.split(";").some(cookie => cookie.trim() === "neander-demo=1"));
  }, []);
  if (!demo) return null;
  return <p role="status" className="bg-muted px-4 py-1.5 text-center text-xs text-muted-foreground">Shared demo — use fictional data.</p>;
}
