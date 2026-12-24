import { getTranslations } from "next-intl/server";

import { serveCard } from "@/lib/og/base";
import { renderLandingOg } from "@/lib/og/landing";

// The organizer page's share card, named by its metadata (`page.tsx`); a route
// like `/`'s, so both landings serve their card the same way.
export async function GET() {
  const t = await getTranslations("og.getWorkspace");
  return serveCard("get-workspace", () => renderLandingOg({ title: t("title"), lede: t("lede") }));
}
