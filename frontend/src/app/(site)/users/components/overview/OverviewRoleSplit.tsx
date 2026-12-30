"use client";

import { useTranslations } from "next-intl";

import DivisionIcon from "@/components/DivisionIcon";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { CardSurface } from "@/components/profile/atoms";
import ProfileWidget from "@/components/profile/ProfileWidget";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useRoleName } from "@/hooks/useRoleName";
import { useSubRoleLabel } from "@/hooks/useSubRoleLabel";
import { winrateColor } from "@/lib/colors";
import { useFormatter } from "@/lib/datetime/client";
import { formatPercent } from "@/lib/format";
import { findRole, ratedDimension, roleTint, rosterRoleRank } from "@/lib/roster/ontology";
import { aggregateRoleStats } from "@/lib/roster/role-ref";
import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import type { CharacterSummary, SubRolesByRole, UserProfile, UserRole } from "@/types/user.types";

/** The unassigned bucket's hue: the open roster slot's, never a role's. */
const UNASSIGNED_COLOR = "var(--aqt-flex)";

interface Bucket {
  id: string;
  role: UserRole;
  label: string;
  /** The sub-role the player plays in this role, when there is one to show. */
  subRole: string | null;
  color: string;
  maps: number;
  won: number;
  lost: number;
  winrate: number;
  share: number;
}

interface Props {
  /** The profile's per-role totals and career counts — all of the profile it reads. */
  profile: Pick<UserProfile, "roles" | "maps_total">;
  /** The profile's game: its ontology names and paints the roles, its module may add signature characters. */
  discipline: string;
  /** The workspace axis the profile is viewed on: its ontology carries that workspace's sub-roles (tenant host: its own). */
  axis: WorkspaceAxis;
  /** The player's characters in that game (no per-stat best records) — the signature source. */
  characters: CharacterSummary[];
  /** The sub-role the player plays, by role; absent when it could not be read. */
  subRoles?: SubRolesByRole;
}

/**
 * The overview's role split: each role the player was rated in (parent totals, game ontology order) plus the
 * unassigned bucket, by maps played and won. The roles' names, glyphs and hues come from the game's ontology; the
 * game's module may add a signature character per role (`roleSignatures` slot).
 */
const OverviewRoleSplit = ({ profile, discipline, axis, characters, subRoles }: Props) => {
  const t = useTranslations();
  const format = useFormatter();
  const nameOf = useRoleName();
  const subRoleLabel = useSubRoleLabel();
  const ontology = useDisciplineMetadata(axis, discipline).data ?? null;
  if (!profile.roles.length) return null;

  const totalMaps = profile.maps_total;
  const rank = rosterRoleRank(ontology);
  const buckets: Bucket[] = aggregateRoleStats(profile.roles)
    .sort((a, b) => (a.role === null ? 1 : 0) - (b.role === null ? 1 : 0) || rank(a.role) - rank(b.role))
    .map((role) => {
      const node = ontology && role.role ? findRole(ontology, role.role) : null;
      return {
        id: role.role ? `${role.role.dimension}:${role.role.role}` : "unassigned",
        role,
        label: role.role === null ? t("common.roles.flex") : node ? nameOf(node) : role.role.role,
        subRole: role.role && subRoleLabel(subRoles?.[role.role.role]),
        color: role.role === null ? UNASSIGNED_COLOR : roleTint(ontology, role.role.role),
        maps: role.maps,
        won: role.maps_won,
        lost: role.maps - role.maps_won,
        winrate: role.maps > 0 ? role.maps_won / role.maps : 0,
        share: totalMaps > 0 ? role.maps / totalMaps : 0
      };
    });

  const primary = buckets.reduce<Bucket | undefined>(
    (best, current) => (best === undefined || current.role.tournaments > best.role.tournaments ? current : best),
    undefined
  );
  const rated = ontology ? ratedDimension(ontology)?.code : undefined;
  const ratedRoles = buckets.flatMap((b) => (b.role.role && b.role.role.dimension === rated ? [b.role.role.role] : []));

  return (
    <CardSurface title={t("users.overview.roleSplit.title")}>
      <div className="flex flex-col gap-4">
        {/* Each role's share of the maps played, in the rows' own order and hues. */}
        <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full" aria-hidden>
          {buckets.map((b) =>
            b.share > 0 ? (
              <div
                key={b.id}
                style={{ width: `${b.share * 100}%`, background: b.color }}
                title={`${b.label} · ${formatPercent(format, b.share)}`}
              />
            ) : null
          )}
        </div>
        <div className="flex flex-col divide-y divide-[color:var(--aqt-border)]">
          {buckets.map((b) => (
            <div key={b.id} className="grid grid-cols-[44px_1fr_auto] items-center gap-3 py-3 first:pt-0 last:pb-0">
              <DivisionIcon
                division={b.role.division}
                tournamentGrid={b.role.division_grid_version}
                width={44}
                height={44}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 font-onest text-base font-bold leading-none text-[color:var(--aqt-fg)] wrap-anywhere">
                  <PlayerRoleIcon role={b.role.role} ontology={ontology} size={14} color={b.color} decorative />
                  {b.label}
                  {b.subRole ? (
                    <span className="text-label font-normal text-[color:var(--aqt-fg-muted)]">{b.subRole}</span>
                  ) : null}
                  {primary && b.id === primary.id ? (
                    <span className="ml-1 text-label font-semibold text-[color:var(--aqt-fg-muted)]">
                      {t("users.overview.roleSplit.main")}
                    </span>
                  ) : null}
                </div>
                <div className="aqt-tnum mt-1 text-label text-[color:var(--aqt-fg-muted)]">
                  {b.won}–{b.lost} · {t("users.overview.mapsCount", { count: b.maps })}
                </div>
              </div>
              <div className="text-right">
                <div
                  className="aqt-tnum font-onest text-title font-bold leading-none"
                  style={{ color: winrateColor(b.winrate * 100) }}
                >
                  {formatPercent(format, b.winrate, 1)}
                </div>
                <div className="aqt-tnum mt-0.5 text-label text-[color:var(--aqt-fg-dim)]">
                  {formatPercent(format, b.share, 1)} {t("users.overview.roleSplit.ofPool")}
                </div>
              </div>
            </div>
          ))}
        </div>
        {ratedRoles.length > 0 ? (
          <ProfileWidget
            axis={axis}
            discipline={discipline}
            slot="roleSignatures"
            props={{ characters, roles: ratedRoles }}
            fallback={null}
          />
        ) : null}
      </div>
    </CardSurface>
  );
};

export default OverviewRoleSplit;
