import { and, eq, sql } from "drizzle-orm";
import { PublicForm } from "@/components/forms/public-form";
import { validId } from "@/lib/form-schema";
import { getDb } from "@/server/db";
import { forms } from "@/server/schema";

type Props = { params: Promise<{ id: string }> };
export const dynamic = "force-dynamic";

/** The browser tab shows the form's own name, not ours. */
export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  const [form] = validId(id) ? await getDb().select({ title: sql<string>`${forms.published}->>'title'` }).from(forms)
    .where(and(eq(forms.id, id), eq(forms.isPublished, true), eq(forms.archived, false))) : [];
  return { title: { absolute: form?.title ?? "Form unavailable" }, description: null };
}

export default async function Page({ params }: Props) {
  return <PublicForm id={(await params).id} />;
}
