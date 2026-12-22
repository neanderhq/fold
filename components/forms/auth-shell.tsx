import type { ReactNode } from "react";
import Link from "next/link";
import { FoldBrand } from "./fold-brand";

export function AuthShell({ children, titleId }: { children: ReactNode; titleId: string }) {
  return <div className="fold-auth">
    <div className="fold-auth-column">
      <header className="fold-auth-branding">
        <Link href="/" className="fold-home" aria-label="Neander Form Builder home"><FoldBrand auth /></Link>
      </header>
      <main className="fold-auth-card" aria-labelledby={titleId}>
        <div className="fold-auth-content">{children}</div>
      </main>
      <p className="fold-auth-footer">Thoughtful questions. Answers that stay with you.</p>
    </div>
  </div>;
}
