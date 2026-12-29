import { CatalogEntityStrip } from "@/components/catalog/CatalogEntityImage";
import DivisionIcon from "@/components/DivisionIcon";
import { HoverPrefetchLink } from "@/components/HoverPrefetchLink";
import { PlaceBadge } from "@/components/ui/place-badge";
import { tournamentHref } from "@/lib/tournament/url";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { TournamentPlayerContext } from "@/types/tournament.types";
import type { DivisionGridVersion } from "@/types/workspace.types";

const NONE = <span className="text-[color:var(--aqt-fg-faint)]">—</span>;

/** The team a listed player played for, opening it on the tournament's teams tab. */
export function ContextTeam({
  tournament,
  team
}: Readonly<{ tournament: { slug: string } | number; team: TournamentPlayerContext["team"] }>) {
  if (!team) return NONE;
  return (
    <HoverPrefetchLink
      href={tournamentHref(tournament, `/teams?q=${encodeURIComponent(team.name)}`)}
      title={team.name}
      className="block w-fit max-w-[8rem] truncate rounded-xs sm:max-w-[12rem] hover:text-[color:var(--aqt-teal)] hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
    >
      {team.name}
    </HoverPrefetchLink>
  );
}

/** That team's final place. */
export function ContextPlace({ place }: Readonly<{ place: number | null }>) {
  return place == null ? NONE : <PlaceBadge place={place} />;
}

/** The player's division in the tournament, on the tournament's own grid. */
export function ContextDivision({
  division,
  grid,
  discipline
}: Readonly<{ division: number | null; grid: DivisionGridVersion | null | undefined; discipline: string }>) {
  if (division == null) return NONE;
  return (
    <DivisionIcon
      division={division}
      tournamentGrid={grid}
      discipline={discipline}
      width={22}
      height={22}
      tooltip
      className="align-middle"
    />
  );
}

/** The characters the player played the longest, longest first; a body cached before the field existed has no ids. */
export function ContextHeroes({
  ids,
  catalog
}: Readonly<{ ids: readonly number[] | undefined; catalog: ReadonlyMap<number, CatalogEntityRead> }>) {
  if (!ids?.length) return NONE;
  return <CatalogEntityStrip entities={ids.flatMap((id) => catalog.get(id) ?? [])} limit={3} />;
}
