import type { ReactNode } from "react";
import Link from "next/link";
import { FileText } from "lucide-react";

export function AuthShell({ children, titleId }: { children: ReactNode; titleId: string }) {
  return <div className="fold-auth">
    <div className="fold-auth-column">
      <header className="fold-auth-branding">
        <Link href="/" className="fold-brand fold-auth-wordmark" aria-label="Fold home"><FileText aria-hidden="true" />Fold</Link>
      </header>
      <main className="fold-auth-card" aria-labelledby={titleId}>
        <div className="fold-auth-content">{children}</div>
      </main>
      <p className="fold-auth-footer">Thoughtful questions. Answers that stay with you.</p>
    </div>
  </div>;
}
