import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";

import { communityEntries, type CommunityEntry } from "@/app/(site)/communities/_components/Catalogue";
import { Section } from "@/components/site/open-layout";
import { formatDateRange } from "@/lib/datetime";
import { getFormatter } from "@/lib/datetime/server";
import { PLATFORM_ZONE } from "@/lib/site/host";
import { pictureOf } from "@/lib/tournament/picture";
import { displayStatus, getTournamentStatusMeta } from "@/lib/tournament/status";
import { suggestSlug } from "@/lib/workspace/slug";
import { deriveWorkspacePalette } from "@/lib/workspace/theme";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { DomainAddresses, type DomainExample } from "./DomainAddresses";
import { firstTournament } from "./first-tournament";
import { RailMarks } from "./RailMarks";

const TITLE_ID = "gw-dom-title";
/** The community the section is told with while it still has every address. */
const PREFERRED_SLUG = "jaristo-squad";

const hasEveryAddress = ({ workspace }: CommunityEntry) =>
  Boolean(
    workspace.subdomain &&
      workspace.custom_domain &&
      workspace.custom_domain_verified_at &&
      deriveWorkspacePalette(workspace)
  );

/** A real community with a subdomain, a verified domain and its own colours, else the form's example. */
async function loadExample(): Promise<DomainExample> {
  const [t, format, entries] = await Promise.all([
    getTranslations(),
    getFormatter(),
    communityEntries().catch((): CommunityEntry[] => [])
  ]);
  const candidates = entries.filter(hasEveryAddress);
  const entry = candidates.find(({ workspace }) => workspace.slug === PREFERRED_SLUG) ?? candidates[0];
  if (!entry) {
    const name = t("getWorkspace.create.exampleName");
    const slug = suggestSlug(name);
    return {
      workspace: { id: 0, name, icon_url: null },
      slug,
      subdomain: slug,
      customDomain: `${slug}.com`,
      event: firstTournament(t)
    };
  }

  const { workspace } = entry;
  const shown = entry.active ?? entry.last?.tournament;
  const status = shown ? displayStatus(shown) : null;
  return {
    workspace: { id: workspace.id, name: workspace.name, icon_url: workspace.icon_url },
    slug: workspace.slug,
    subdomain: workspace.subdomain ?? "",
    customDomain: workspace.custom_domain ?? "",
    palette: deriveWorkspacePalette(workspace) ?? undefined,
    event:
      shown && status
        ? {
            picture: await pictureOf(shown),
            status: getTournamentStatusMeta(status).variant,
            statusLabel: t(`common.statusBadge.${status}`),
            title: shown.name,
            line: formatDateRange(format, shown.start_date, shown.end_date)
          }
        : firstTournament(t)
  };
}

const bold = (chunks: ReactNode) => (
  <b className="font-semibold text-[color:var(--aqt-fg)]">{chunks}</b>
);

/** Where a community's site can live, and what stays the same wherever it does. */
export async function DomainsSection() {
  const [t, example] = await Promise.all([getTranslations("getWorkspace.facts"), loadExample()]);
  return (
    <Section labelledBy={TITLE_ID}>
      <DomainAddresses example={example} zone={PLATFORM_ZONE} marks={<RailMarks except={example.slug} />} titleId={TITLE_ID} />
      <div className="mt-6 grid gap-x-8 gap-y-4 border-t border-[color:var(--aqt-border)] pt-5 text-body text-[color:var(--aqt-fg-muted)] lg:grid-cols-3">
        {(["auth", "profile", "api"] as const).map((key) => (
          <p key={key}>{t.rich(key, { b: bold })}</p>
        ))}
      </div>
    </Section>
  );
}

export function DomainsSkeleton() {
  return (
    <div
      aria-hidden
      className="grid items-start gap-x-[clamp(24px,3.5vw,48px)] gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"
    >
      <div>
        <Skeleton className="h-6 w-80 max-w-full" />
        <Skeleton className="mt-2.5 h-4 w-96 max-w-full" />
        <div className="mt-5 grid gap-2.5">
          {[0, 1, 2].map((option) => (
            <Skeleton key={option} className="h-22 rounded-lg" />
          ))}
        </div>
      </div>
      <Skeleton className="h-[23.25rem] rounded-xl" />
    </div>
  );
}
