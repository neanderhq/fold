import Link from "next/link";
import { FileQuestion } from "lucide-react";
import { EmptyList } from "@/components/forms/list-parts";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Page not found" };
export default function NotFound() {
  return <main className="grid min-h-[70dvh] place-items-center p-6"><EmptyList level={1} filtered={false} icon={<FileQuestion />} title="This page doesn’t exist" action={<Button data-action="primary" asChild><Link href="/">Go to your forms</Link></Button>}>The address may be wrong, or what was here has been deleted.</EmptyList></main>;
}
