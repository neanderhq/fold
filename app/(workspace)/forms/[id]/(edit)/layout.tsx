import type { ReactNode } from "react";
import { Editor } from "@/components/forms/editor";

// Questions and settings have an address each and share one editor, so the preview stays as it is between them.
export default function Layout({ children }: { children: ReactNode }) { return <><Editor />{children}</>; }
