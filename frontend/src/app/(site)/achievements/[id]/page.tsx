import type { Metadata } from "next";
import { notFound } from "next/navigation";

import achievementsService from "@/services/achievements.service";
import { isNotFoundError } from "@/lib/api/error";
import { cn } from "@/lib/utils";
import { EntityWorkspace } from "@/components/workspace/EntityWorkspace";
import { resolveSiteMetadata } from "@/lib/site/metadata";
import { resolveServerDisciplineScope, resolveStatsScope } from "@/lib/site/tenant-host";
import { classifyRarity, rarityVarClass } from "@/lib/achievements/rarity";
import AchievementUsers from "@/app/(site)/achievements/[id]/components/AchievementUsers";
import AchievementDetailHeader from "@/app/(site)/achievements/[id]/components/AchievementDetailHeader";
import AchievementConditionsCard from "@/app/(site)/achievements/[id]/components/AchievementConditionsCard";

/** The achievement's own name; one that does not load keeps the catalog's title. */
export async function generateMetadata(props: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await props.params;
  if (!/^\d+$/.test(id)) return {};
  const [scope, { name }] = await Promise.all([resolveStatsScope(), resolveSiteMetadata()]);
  const achievement = await achievementsService.getOne(Number(id), scope).catch(() => null);
  return achievement ? { title: `${achievement.name} | ${name}` } : {};
}

const AchievementPage = async (props: { params: Promise<{ id: string }> }) => {
  const params = await props.params;
  // `/achievements/<slug>.webp` art guesses for missing public files land here too.
  if (!/^\d+$/.test(params.id)) notFound();
  // In the all-workspaces scope the catalogue links one copy per slug with the
  // slug's pooled numbers; the detail asks for the same pooling. The viewing
  // workspace axis (a tenant host's own; never `all` there): condition role names resolve in it.
  const [scope, { axis }] = await Promise.all([resolveStatsScope(), resolveServerDisciplineScope()]);
  const data = await achievementsService.getOne(Number(params.id), scope).catch((error: unknown) => {
    if (isNotFoundError(error)) notFound();
    throw error;
  });
  // Nobody holds it yet: 0% would tint it mythic, so it stays neutral.
  const rarity = (data.count ?? 0) > 0 ? classifyRarity(data.rarity * 100) : "common";

  return (
    <div className={cn("aqt-player space-y-6", rarityVarClass(rarity))}>
      <EntityWorkspace workspaceId={null} discipline={data.discipline} />
      <AchievementDetailHeader achievement={data} />
      <AchievementConditionsCard achievement={data} axis={axis} />
      <AchievementUsers achievement={data} scope={scope} />
    </div>
  );
};

export default AchievementPage;
