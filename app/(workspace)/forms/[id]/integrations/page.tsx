import { redirect } from "next/navigation";

// The old address of the alerts. They are part of the form's settings now.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/forms/${(await params).id}/settings`);
}
