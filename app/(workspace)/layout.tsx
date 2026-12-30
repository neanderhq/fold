import type { ReactNode } from "react";
import { WorkspaceShell } from "@/components/workspace/shell";
import { SignInPage } from "@/components/workspace/sign-in";
import { pageOwner } from "@/server/page-owner";
import { workspaceView } from "@/server/workspace-view";

export const dynamic = "force-dynamic";

export default async function Layout({ children }: { children: ReactNode }) {
  const user = await pageOwner();
  return user ? <WorkspaceShell view={await workspaceView(user)}>{children}</WorkspaceShell> : <SignInPage />;
}
