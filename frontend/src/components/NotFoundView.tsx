import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS } from "@/components/site/PageHero";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

/**
 * The 404 page body. Rendered by two boundaries: `app/not-found.tsx` for URLs
 * that match no route at all, and `app/(site)/not-found.tsx` for a `notFound()`
 * thrown by a site page (a missing player, tournament, …) — the latter keeps
 * the site's shell, which the root boundary cannot.
 */
export async function NotFoundView() {
  const t = await getTranslations("notFound");

  return (
    <>
      <ObjectBackdrop src="/not-found.avif" />
      <div data-over-art="" className="grid max-w-xl justify-items-start gap-3 py-8 md:py-16">
        <h1 className={OBJECT_TITLE_CLASS}>{t("title")}</h1>
        <p className="text-ui text-[color:var(--aqt-fg-muted)]">{t("description")}</p>
        <div className="mt-4 flex flex-wrap gap-2.5">
          <Button asChild size="lg">
            <Link href="/">{t("backHome")}</Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href="/tournaments">{t("browseTournaments")}</Link>
          </Button>
        </div>
      </div>
    </>
  );
}
