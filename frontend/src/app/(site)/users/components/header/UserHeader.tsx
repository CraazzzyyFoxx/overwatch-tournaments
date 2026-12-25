import Image from "@/components/ui/image";
import { getTranslations } from "next-intl/server";
import { Check } from "lucide-react";
import { User, UserProfile } from "@/types/user.types";
import {
  getSocialProviderConfig,
  socialAccountLabel,
  socialAccountsForProvider,
  socialProfileUrl,
  sortSocialAccounts
} from "@/lib/social/providers";
import { findRole, registrationRoles, roleName, rolePresentation } from "@/lib/roster/ontology";
import disciplineService from "@/services/discipline.service";
import { SocialIcon } from "@/components/social/SocialIcon";
import { canonicalDisplay, getPlayerImage, getPlayerSlug } from "@/lib/player";
import DivisionIcon from "@/components/DivisionIcon";
import type { ResTagKind } from "@/components/match/cells";
import { FormStreak } from "@/components/profile/atoms";
import { StatBand } from "@/components/site/StatBand";
import { winrateColor } from "@/lib/colors";
import { getFormatter } from "@/lib/datetime/server";
import { formatDecimal, formatPercent, type NumberFormatter } from "@/lib/format";
import ProfileToolbar from "@/app/(site)/users/components/header/ProfileToolbar";
import userService from "@/services/user.service";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { OBJECT_TITLE_CLASS } from "@/components/site/PageHero";
import { cn } from "@/lib/utils";
import type { StatsScope } from "@/lib/site/stats-scope";
import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import { encounterPerspective } from "@/app/(site)/users/components/shared/encounter-perspective";

interface UserHeaderProps {
  profile: UserProfile;
  user: User;
  scope: StatsScope;
  /** The profile's game, or `null` for the cross-game header (no role, no game metadata). */
  discipline: string | null;
  /** The workspace axis the profile is viewed on: its ontology names the primary role (sub-roles included). */
  axis: WorkspaceAxis;
}

/** Results the band has room for; the share card takes all of them. */
const FORM_SHOWN = 8;

const formatPlace = (format: NumberFormatter, value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value) ? "—" : formatDecimal(format, value, 1);

const deriveFormStreak = async (
  userId: number,
  discipline: string | null,
  scope: StatsScope
): Promise<ResTagKind[]> => {
  try {
    // The streak reads each encounter's seats (scores and rosters) only: no matches, no tournament.
    const encounters = await userService.getUserEncounters(
      userId,
      discipline,
      1,
      10,
      "played_at",
      "desc",
      ["teams", "teams.players"],
      undefined,
      scope
    );
    return encounters.results
      .slice(0, 10)
      .reverse()
      .flatMap((enc): ResTagKind[] => {
        const { kind } = encounterPerspective(enc, userId);
        // An unplayed series (listed after the played ones) and one without a known own side have no result.
        if (enc.status !== "completed" || kind === null) return [];
        return [kind === "win" ? "w" : kind === "loss" ? "l" : "d"];
      });
  } catch {
    return [];
  }
};

const primaryRoleOf = (profile: UserProfile) =>
  profile.roles.reduce<UserProfile["roles"][number] | null>(
    (best, current) => (!best || current.tournaments > best.tournaments ? current : best),
    null
  );

const UserHeader = async ({ profile, user, scope, discipline, axis }: UserHeaderProps) => {
  const [t, tRoles, format] = await Promise.all([
    getTranslations(),
    getTranslations("common.roles"),
    getFormatter()
  ]);
  const { name, tag } = canonicalDisplay(user.name);
  const primaryRole = primaryRoleOf(profile);
  const avatarSrc = getPlayerImage(profile, user);

  const winrate = profile.maps_total > 0 ? (profile.maps_won / profile.maps_total) * 100 : null;

  // No seasons in the system — show the trend from the most recent tournament:
  // its map winrate vs the user's career map winrate. One lightweight fetch.
  // The server sends the cards newest event first (by date: ids follow creation, not play).
  const lastSummary = profile.tournaments[0] ?? null;
  // The form streak, the last-tournament fetch and the game's metadata are independent — run them
  // in parallel instead of awaiting sequentially.
  const [formStreak, lastTournament, metadata] = await Promise.all([
    deriveFormStreak(user.id, discipline, scope),
    lastSummary
      ? userService.getUserTournament(user.id, lastSummary.id).catch(() => null)
      : Promise.resolve(null),
    discipline === null
      ? Promise.resolve(null)
      : disciplineService.metadata(axis, discipline).catch(() => null)
  ]);
  const lastWinrate =
    lastTournament && lastTournament.maps > 0
      ? (lastTournament.maps_won / lastTournament.maps) * 100
      : null;
  // The character they play most stands behind their name; a game without characters has the avatar's colours.
  const figure = profile.most_played_character?.image_path ?? null;

  // The profile's game names and tints its primary role in the viewed workspace's ontology (so a workspace
  // sub-role resolves; a tenant host reads its own); a role it does not know keeps its code and no tint.
  const roleNode = metadata && primaryRole?.role ? findRole(metadata, primaryRole.role) : null;
  const roleColor =
    metadata && roleNode ? rolePresentation(metadata.roles, roleNode.id).color : null;
  const roleLabel = primaryRole?.role
    ? roleNode
      ? roleName(roleNode, (code) => (tRoles.has(code as never) ? tRoles(code as never) : null))
      : primaryRole.role.role
    : null;
  // The header hairline's and share card's spectrum is the game's own role colours in declared order.
  const spectrum = metadata
    ? registrationRoles(metadata)
        .map((role) => rolePresentation(metadata.roles, role.id).color)
        .filter((color): color is string => color !== null)
    : [];
  // On one game the person goes by their account in it, a verified one first: it leads the list, brighter than the rest.
  const gameAccounts = metadata?.discipline.identity_provider
    ? socialAccountsForProvider(user.social_accounts, metadata.discipline.identity_provider)
    : [];
  const gameAccount = gameAccounts.find((account) => account.is_verified) ?? gameAccounts[0];
  const accounts = sortSocialAccounts(user.social_accounts).sort(
    (a, b) => Number(b === gameAccount) - Number(a === gameAccount)
  );

  return (
    <>
      <ObjectBackdrop src={figure ?? avatarSrc} kind={figure ? "figure" : "glow"} />
      <div className="aqt-player grid gap-5 pb-1 md:pt-5">
        <header
          data-over-art=""
          className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4"
        >
          <div className="flex min-w-0 flex-1 basis-80 items-center gap-4 md:gap-6">
            <div className="relative size-16 shrink-0 md:size-[88px]">
              <div className="relative h-full w-full overflow-hidden rounded-2xl border border-[color:var(--aqt-border-2)]">
                <Image
                  src={avatarSrc}
                  alt={t("users.profile.header.avatarAlt", { name })}
                  fill
                  sizes="104px"
                  className="object-cover"
                  priority
                />
              </div>
              {primaryRole && primaryRole.division != null && discipline !== null ? (
                <div
                  className="absolute -bottom-2.5 -right-2.5"
                  title={t("users.profile.header.divisionTitle", {
                    role: roleLabel ?? "",
                    division: String(primaryRole.division)
                  })}
                >
                  <DivisionIcon
                    division={primaryRole.division}
                    tournamentGrid={primaryRole.division_grid_version}
                    discipline={discipline}
                    width={42}
                    height={42}
                    className="size-8 md:size-[42px]"
                  />
                </div>
              ) : null}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <h1
                className={cn(
                  OBJECT_TITLE_CLASS,
                  "flex flex-wrap items-baseline gap-x-2.5 gap-y-1"
                )}
              >
                <span className="min-w-0" title={name}>
                  {name}
                </span>
                {tag ? (
                  <span className="whitespace-nowrap font-sans text-heading font-medium tracking-normal text-[color:var(--aqt-fg-dim)]">
                    {tag}
                  </span>
                ) : null}
              </h1>
              {accounts.length > 0 ? (
                <ul className="m-0 flex max-w-[34rem] list-none flex-wrap gap-x-4 gap-y-1 p-0">
                  {accounts.map((account) => {
                    const url = socialProfileUrl(account);
                    const providerLabel = getSocialProviderConfig(account.provider).label;
                    const verifiedLabel = t("registration.accounts.verified");
                    const chip = (
                      <>
                        <SocialIcon provider={account.provider} size={12} decorative />
                        <span className="truncate">{socialAccountLabel(account)}</span>
                        {account.is_verified ? (
                          <Check
                            size={12}
                            aria-label={verifiedLabel}
                            className="shrink-0 text-[color:var(--aqt-teal)]"
                          />
                        ) : null}
                      </>
                    );
                    const chipClass = cn(
                      "inline-flex max-w-[16rem] items-center gap-1.5 text-caption",
                      account === gameAccount
                        ? "text-[color:var(--aqt-fg)]"
                        : "text-[color:var(--aqt-fg-muted)]"
                    );
                    return (
                      <li
                        key={account.id}
                        title={[
                          providerLabel,
                          account.display_name ? account.username : null,
                          account.is_verified ? verifiedLabel : null
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      >
                        {url ? (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`${chipClass} transition-colors hover:text-[color:var(--aqt-fg)]`}
                          >
                            {chip}
                          </a>
                        ) : (
                          <span className={chipClass}>{chip}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          </div>
          <ProfileToolbar
            playerId={user.id}
            profilePath={`/users/${encodeURIComponent(getPlayerSlug(user.name))}`}
            card={{
              name,
              tag: tag ?? null,
              role: roleLabel,
              roleColor,
              spectrum,
              division: primaryRole?.division ?? null,
              winrate,
              avgPlacement: profile.avg_placement,
              titles: profile.tournaments_won,
              tournaments: profile.tournaments_count,
              mapsWon: profile.maps_won,
              mapsTotal: profile.maps_total,
              form: formStreak
            }}
          />
        </header>

        <StatBand
          label={t("users.profile.header.figures")}
          stats={[
            {
              key: "tournaments",
              label: t("users.profile.stats.tournaments"),
              value: profile.tournaments_count,
              note:
                profile.tournaments_won > 0
                  ? t("users.profile.stats.won", { count: String(profile.tournaments_won) })
                  : null
            },
            {
              key: "winrate",
              label: t("users.profile.stats.winrate"),
              value: winrate !== null ? formatPercent(format, winrate / 100, 1) : "—",
              color: winrate !== null ? winrateColor(winrate, false) : undefined,
              // Above or below their own career, by the hue; the title says what is compared.
              note:
                lastWinrate !== null && winrate !== null ? (
                  <span title={t("users.profile.stats.deltaTitle")}>
                    {t.rich("users.profile.stats.lastTournament", {
                      value: lastWinrate / 100,
                      b: (chunks) => (
                        <b
                          className="font-semibold"
                          style={{
                            color: lastWinrate >= winrate ? "var(--aqt-emerald)" : "var(--aqt-rose)"
                          }}
                        >
                          {chunks}
                        </b>
                      )
                    })}
                  </span>
                ) : null
            },
            {
              key: "maps",
              label: t("users.profile.stats.mapsWon"),
              value: profile.maps_won,
              note: t("users.profile.stats.ofTotal", { total: String(profile.maps_total) })
            },
            {
              key: "place",
              label: t("users.profile.stats.avgPlace"),
              value: formatPlace(format, profile.avg_placement),
              note:
                profile.avg_playoff_placement !== null
                  ? t("users.profile.stats.playoffs", {
                      place: formatPlace(format, profile.avg_playoff_placement)
                    })
                  : null
            },
            {
              key: "form",
              label: t("users.profile.header.form"),
              value:
                formStreak.length > 0 ? (
                  <FormStreak results={formStreak.slice(-FORM_SHOWN)} />
                ) : (
                  <span className="text-body font-normal text-[color:var(--aqt-fg-dim)]">
                    {t("users.profile.header.noRecentMatches")}
                  </span>
                ),
              note:
                formStreak.length > 0
                  ? t("users.profile.header.formWindow", {
                      count: Math.min(FORM_SHOWN, formStreak.length)
                    })
                  : null
            }
          ]}
        />
      </div>
    </>
  );
};

export default UserHeader;
