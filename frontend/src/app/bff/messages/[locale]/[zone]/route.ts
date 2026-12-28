import { zoneBundle } from "@/i18n/bundle";
import { isLocale } from "@/i18n/resolve-locale";
import { isZone } from "@/i18n/zones";

/**
 * One zone's messages (`ZoneIntlProvider`). The address carries their hash, so the browser keeps the file for good; an
 * address from before a release still gets today's texts, but nothing remembers them under it.
 */
export async function GET(request: Request, context: { params: Promise<{ locale: string; zone: string }> }) {
  const { locale, zone } = await context.params;
  if (!isLocale(locale) || !isZone(zone)) return new Response(null, { status: 404 });
  const { body, version } = await zoneBundle(locale, zone);
  const current = new URL(request.url).searchParams.get("v") === version;
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": current ? "public, max-age=31536000, immutable" : "no-store"
    }
  });
}
