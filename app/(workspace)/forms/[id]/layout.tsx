import type { ReactNode } from "react";
import { FormProvider } from "@/components/forms/form-context";
import { requireFormPage } from "@/server/page-owner";

export default async function Layout({ params, children }: { params: Promise<{ id: string }>; children: ReactNode }) {
  const { id } = await params;
  return await requireFormPage(id) ? <FormProvider key={id} id={id}>{children}</FormProvider> : null;
}
