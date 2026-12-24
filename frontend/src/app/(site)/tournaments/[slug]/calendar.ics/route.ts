import { calendarResponse, tournamentCalendar } from "@/lib/calendar/feeds";
import { publicOrigin } from "@/lib/site/request-origin";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return calendarResponse(tournamentCalendar(slug, publicOrigin(request)));
}
