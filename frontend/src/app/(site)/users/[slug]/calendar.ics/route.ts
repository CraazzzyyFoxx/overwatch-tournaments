import { calendarResponse, playerCalendar } from "@/lib/calendar/feeds";
import { publicOrigin } from "@/lib/site/request-origin";
import { resolveServerDisciplineScope } from "@/lib/site/tenant-host";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const [{ slug }, { hostLockedWorkspaceId }] = await Promise.all([params, resolveServerDisciplineScope()]);
  return calendarResponse(playerCalendar(slug, publicOrigin(request), hostLockedWorkspaceId));
}
