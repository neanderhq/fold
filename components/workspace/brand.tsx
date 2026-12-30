import { FileText } from "lucide-react";

export function AuthBrand() {
  return <div data-ui="auth-brand">
    <span data-ui="brand-mark" className="rounded-full bg-[var(--product-mark)] text-white"><FileText aria-hidden="true" /></span>
    <span data-ui="brand-name">Neander Form Builder</span>
  </div>;
}
