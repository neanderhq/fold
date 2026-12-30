import { FormsList } from "@/components/forms/forms-list";

export const metadata = { title: "Active forms" };
export default function Page() { return <FormsList archived={false} />; }
