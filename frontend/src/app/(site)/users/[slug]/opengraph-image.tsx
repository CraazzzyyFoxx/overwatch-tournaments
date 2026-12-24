import { SITE_NAME } from "@/config/site";
import { serveCard } from "@/lib/og/base";
import { renderProfileOg } from "@/lib/og/profile";
import { OG_CONTENT_TYPE, OG_SIZE } from "@/lib/og/size";
import { resolveServerDisciplineScope } from "@/lib/site/tenant-host";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const alt = `${SITE_NAME} player profile`;

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { hostLockedWorkspaceId } = await resolveServerDisciplineScope();
  return serveCard(`user:${slug}:${hostLockedWorkspaceId ?? "all"}`, () => renderProfileOg(slug));
}
