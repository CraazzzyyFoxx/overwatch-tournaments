import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { ChartColumn, Globe, TriangleAlert } from "lucide-react";

import { RecapEntryCommunityLink } from "@/components/recap/RecapEntryCommunityLink";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS } from "@/components/site/PageHero";
import { owtButton } from "@/components/site/owt-button";
import { LEDE_CLASS } from "@/components/site/open-layout";
import Image from "@/components/ui/image";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { TrustedBadge } from "@/components/workspace/TrustedBadge";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { pictureOf } from "@/lib/tournament/picture";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/workspace.types";

import { communityLinks } from "@/lib/workspace/community-links";
import {
  getCommunityChampions,
  getCommunityTournament,
  getFirstTournamentYear
} from "./community.data";
import { WorkspaceScopeLink } from "./WorkspaceScopeLink";

const CHIP_CLASS =
  "inline-flex min-h-8 items-center gap-1.5 text-caption text-[color:var(--aqt-fg-muted)] hover:text-[color:var(--aqt-fg)]";

/** The verified custom domain, the only address shown to people. */
function publicHost(workspace: Workspace): string | null {
  return workspace.custom_domain && workspace.custom_domain_verified_at
    ? workspace.custom_domain
    : null;
}

/** The picture behind the header: the last tournament the community held. The current one is featured right below. */
async function CommunityBackdrop({ workspaceId }: Readonly<{ workspaceId: number }>) {
  const [last] = await getCommunityChampions(workspaceId).catch(() => []);
  return last ? <ObjectBackdrop src={await pictureOf(last.tournament)} /> : null;
}

/** The page's header: who the community is, over the picture of its latest event, and what there is to do here. */
export async function CommunityTop({
  workspace,
  ownHost
}: Readonly<{ workspace: Workspace; ownHost: boolean }>) {
  const t = await getTranslations("workspace");
  // Its own address is news on the platform only.
  const host = ownHost ? null : publicHost(workspace);
  const links = communityLinks(workspace);

  return (
    <div className="grid gap-5 md:pt-5">
      <Suspense fallback={null}>
        <CommunityBackdrop workspaceId={workspace.id} />
      </Suspense>
      {workspace.verification_status === "unverified" ? (
        <div
          role="status"
          className="flex gap-3 rounded-xl border border-[color:color-mix(in_srgb,var(--aqt-amber)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--aqt-amber)_8%,var(--aqt-bg))] px-4 py-3.5"
        >
          <TriangleAlert
            className="mt-0.5 size-4 shrink-0 text-[color:var(--aqt-amber)]"
            aria-hidden
          />
          <p className="text-body text-[color:var(--aqt-fg-muted)]">
            <b className="font-semibold text-[color:var(--aqt-fg)]">{t("unverifiedTitle")}</b>{" "}
            {t("unverifiedText")}
          </p>
        </div>
      ) : null}

      <header data-over-art="" className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <div className="flex min-w-0 flex-1 basis-96 items-center gap-4 md:gap-6">
          <WorkspaceAvatar
            workspace={workspace}
            size={88}
            className="max-md:!size-16 max-md:!rounded-2xl"
          />
          <div className="min-w-0">
            <h1 id="ws-title" className={cn(OBJECT_TITLE_CLASS, "flex items-center gap-2.5")}>
              {workspace.name}
              <TrustedBadge
                status={workspace.verification_status}
                className="size-6 shrink-0 md:size-7"
              />
            </h1>
            <Suspense fallback={<Skeleton className="mt-2 h-4 w-44" />}>
              <HeroEyebrow workspace={workspace} />
            </Suspense>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Suspense fallback={<HeroCtaSkeleton />}>
            <HeroCta workspace={workspace} />
          </Suspense>
          <RecapEntryCommunityLink workspaceId={workspace.id} />
        </div>
      </header>

      {workspace.description || links.length > 0 || host ? (
        <div className="grid gap-2">
          {workspace.description ? (
            <p className={cn(LEDE_CLASS, "max-w-[52rem]")}>{workspace.description}</p>
          ) : null}
          <div className="flex flex-wrap gap-x-5 gap-y-1 empty:hidden">
            {host ? (
              <a
                href={`https://${host}`}
                target="_blank"
                rel="noopener noreferrer"
                className={CHIP_CLASS}
              >
                <Globe className="size-4 shrink-0" aria-hidden />
                {host}
              </a>
            ) : null}
            {links.map((link) => (
              <a
                key={link.key}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                className={CHIP_CLASS}
              >
                <Image
                  src={link.img}
                  alt=""
                  width={16}
                  height={16}
                  className="size-4 object-contain"
                />
                {t(`links.${link.key}`)}
              </a>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** "С 2019 года · <слоган>" — the year the community started running events. */
async function HeroEyebrow({ workspace }: Readonly<{ workspace: Workspace }>) {
  const t = await getTranslations("workspace");
  let year: number | null = null;
  try {
    year = await getFirstTournamentYear(workspace.id);
  } catch {
    // No history read, no "since" line — the name below carries the block.
  }

  const since = year === null ? null : t("since", { year });
  const parts = [since, workspace.tagline].filter(Boolean);
  if (parts.length === 0) return null;

  return (
    <p className="mt-2 line-clamp-2 text-ui text-[color:var(--aqt-fg-muted)]">
      {parts.join(" · ")}
    </p>
  );
}

function HeroCtaSkeleton() {
  return (
    <div className="flex flex-wrap gap-2.5">
      <Skeleton className="h-11 w-40 rounded-[var(--aqt-radius-sm)]" />
      <Skeleton className="h-11 w-36 rounded-[var(--aqt-radius-sm)]" />
    </div>
  );
}

/** The ways into the community's lists. While a tournament is on, its own button below is the page's primary one. */
async function HeroCta({ workspace }: Readonly<{ workspace: Workspace }>) {
  const [t, current] = await Promise.all([
    getTranslations("workspace"),
    getCommunityTournament(workspace.id).catch(() => null)
  ]);
  const variant = current ? "outline" : "primary";

  return (
    <div className="flex flex-wrap gap-2.5">
      <WorkspaceScopeLink
        workspaceId={workspace.id}
        href="/tournaments"
        data-variant={variant}
        className={owtButton({ variant, size: "md" })}
      >
        {t("allTournaments")}
      </WorkspaceScopeLink>
      <WorkspaceScopeLink
        workspaceId={workspace.id}
        href="/statistics"
        data-variant="outline"
        className={owtButton({ variant: "outline", size: "md" })}
      >
        <ChartColumn aria-hidden />
        {t("statistics")}
      </WorkspaceScopeLink>
    </div>
  );
}
