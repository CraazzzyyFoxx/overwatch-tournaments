import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { getPublicWorkspaces } from "@/lib/site/public-data";

/** The neighbours on the preview window's rail: the platform's first communities. */
export async function RailMarks({ except }: Readonly<{ except?: string }>) {
  const workspaces = await getPublicWorkspaces().catch(() => []);
  return workspaces
    .filter(({ slug }) => slug !== except)
    .slice(0, 4)
    .map((workspace) => <WorkspaceAvatar key={workspace.id} workspace={workspace} size={30} />);
}
