import { Suspense } from "react";
import { headers } from "next/headers";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

import { SectionStack } from "@/components/site/open-layout";
import { StageSkeleton } from "@/components/site/Stage";
import { OG_SIZE } from "@/lib/og/size";
import { resolveSiteMetadata } from "@/lib/site/metadata";
import workspaceService from "@/services/workspace.service";

import { CommunityPage } from "../workspace/_components/CommunityPage";
import { Champions, ChampionsSkeleton } from "./_components/Champions";
import { homeFeed } from "./_components/home-feed";
import { MyPanel } from "./_components/MyPanel";
import { NowOnPlatform } from "./_components/NowOnPlatform";
import { PlatformNumbers, PlatformNumbersSkeleton } from "./_components/PlatformNumbers";

export async function generateMetadata(): Promise<Metadata> {
  // A tenant host's landing is its community page: the root layout already
  // carries that tenant's own title and description.
  if ((await headers()).get("x-owt-host-mode") === "tenant") return {};
  const [t, locale, { name, origin }] = await Promise.all([
    getTranslations("home.meta"),
    getLocale(),
    resolveSiteMetadata()
  ]);
  const title = t("title", { siteName: name });
  const description = t("description", { siteName: name });
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      url: origin,
      type: "website",
      siteName: name,
      locale: locale === "ru" ? "ru_RU" : "en_US",
      // The `og` route, not an `opengraph-image` file: the file would put the
      // platform's card on every community host's `/` as well.
      images: [{ url: "/og", ...OG_SIZE, alt: title }]
    }
  };
}

/**
 * The workspace a white-label host is locked to, from the `x-owt-workspace-id`
 * header `proxy.ts` injects. `null` on the platform apex and on any failure —
 * the landing is the fail-safe.
 */
async function tenantWorkspace() {
  try {
    const requestHeaders = await headers();
    if (requestHeaders.get("x-owt-host-mode") !== "tenant") return null;
    const id = Number(requestHeaders.get("x-owt-workspace-id"));
    return Number.isFinite(id) ? await workspaceService.getById(id) : null;
  } catch {
    return null;
  }
}

/**
 * `/` is two pages. On a community host it IS that community's page — the
 * visitor came to the community, not to the platform. On the apex it is the
 * app's first screen: what runs now, the reader's own next step, who won last,
 * what it all adds up to. What the platform is lives on `/get-workspace`.
 * Every section that reads the API sits behind its own Suspense boundary, so a
 * slow statistics read holds back one block, never the page.
 */
export default async function Home({
  searchParams
}: Readonly<{ searchParams: Promise<{ discipline?: string | string[] }> }>) {
  const { discipline } = await searchParams;
  const workspace = await tenantWorkspace();
  if (workspace) {
    return <CommunityPage workspace={workspace} ownHost discipline={discipline} />;
  }

  const t = await getTranslations("nav.app");
  return (
    <SectionStack>
      <h1 className="sr-only">{t("home")}</h1>
      <Suspense fallback={<StageSkeleton />}>
        <NowOnPlatform />
      </Suspense>
      {/* Not awaited: only a newcomer's panel needs it, and only to leave out what stands above it. */}
      <MyPanel
        leadId={homeFeed().then(
          (feed) => feed.active[0]?.id ?? null,
          () => null
        )}
      />
      <Suspense fallback={<ChampionsSkeleton />}>
        <Champions />
      </Suspense>
      <Suspense fallback={<PlatformNumbersSkeleton />}>
        <PlatformNumbers />
      </Suspense>
    </SectionStack>
  );
}
