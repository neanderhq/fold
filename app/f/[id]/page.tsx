import { cache } from "react";
import { and, eq, sql } from "drizzle-orm";
import { PublicForm } from "@/components/forms/public-form";
import { validId, type FormSchema } from "@/lib/form-schema";
import { getDb } from "@/server/db";
import { forms } from "@/server/schema";

type Props = { params: Promise<{ id: string }> };
export const dynamic = "force-dynamic";

/** What the page needs before the form itself is there: asked once for the tab and the page. */
const publishedForm = cache(async (id: string) => {
  const part = (key: "title" | "appearance" | "logoUrl") => sql<string | null>`${forms.published}->>${sql.raw(`'${key}'`)}`;
  const [form] = validId(id) ? await getDb().select({ title: part("title"), appearance: part("appearance"), logoUrl: part("logoUrl") }).from(forms)
    .where(and(eq(forms.id, id), eq(forms.isPublished, true), eq(forms.archived, false))) : [];
  return form as (Pick<FormSchema, "appearance" | "logoUrl"> & { title: string }) | undefined;
});

/** The browser tab shows the form's own name, not ours. */
export async function generateMetadata({ params }: Props) {
  const form = await publishedForm((await params).id);
  return { title: { absolute: form?.title ?? "Form unavailable" }, description: null };
}

export default async function Page({ params }: Props) {
  const { id } = await params;
  const form = await publishedForm(id);
  return <PublicForm id={id} look={form ? { appearance: form.appearance ?? undefined, logoUrl: form.logoUrl ?? undefined } : undefined} />;
}
