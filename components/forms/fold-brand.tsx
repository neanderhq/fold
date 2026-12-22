import { FileText } from "lucide-react";

export function FoldBrand({ auth = false }: { auth?: boolean }) {
  return <span className={auth ? "fold-brand fold-auth-wordmark" : "fold-brand"}>
    <span data-ui="brand-mark" className="fold-brand-mark">
      <FileText size={auth ? 24 : 16} aria-hidden="true" />
    </span>
    <span data-ui="brand-name">Neander Form Builder</span>
  </span>;
}
