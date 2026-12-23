import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { PageHero } from "@/components/site/PageHero";
import { BRAND_NAME } from "@/config/site";
import { getPublicWorkspaces } from "@/lib/site/public-data";
import { buildSiteRouteMetadata } from "@/lib/site/route-metadata";
import { isTenantHost } from "@/lib/site/tenant-host";

import { Catalogue, CatalogueSkeleton } from "./_components/Catalogue";

export const generateMetadata = () =>
  buildSiteRouteMetadata({ titleKey: "communities.title", descriptionKey: "communities.lede" });

/** Every public community: who runs tournaments here, and what each has on now. */
export default async function CommunitiesPage() {
  // A community's own site knows no other community.
  if (await isTenantHost()) redirect("/");
  const t = await getTranslations("communities");
  return (
    <>
      <PageHero
        title={t("title")}
        count={
          <Suspense fallback={null}>
            <Total />
          </Suspense>
        }
        lede={t("lede", { siteName: BRAND_NAME })}
      />
      <Suspense fallback={<CatalogueSkeleton />}>
        <Catalogue />
      </Suspense>
    </>
  );
}

async function Total() {
  const workspaces = await getPublicWorkspaces().catch(() => null);
  return workspaces?.length ?? null;
}
