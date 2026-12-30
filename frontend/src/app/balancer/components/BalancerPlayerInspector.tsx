"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CircleAlert, Pencil, ShieldX } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { CareerStats, CareerTables } from "@/components/draft/island/PlayerCareer";
import { Inspector } from "@/components/kit/Inspector";
import RegistrationInspectorBody from "@/components/balancer/registrations/_components/RegistrationInspectorBody";
import { useCareerSignals } from "@/components/balancer/registrations/_hooks/useCareerSignals";
import { findBalancePlayerLocation } from "@/components/balancer/balance-editor-helpers";
import type { PlayerValidationState } from "@/components/balancer/balancer-page-helpers";
import { useDraftPlayerCardQuery } from "@/hooks/useDraftData";
import { usePermissions } from "@/hooks/usePermissions";
import { usePlayerSubRoles } from "@/hooks/usePlayerSubRoles";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { splitHandle } from "@/lib/player";
import { showsRoles } from "@/lib/roster/ontology";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { cn } from "@/lib/utils";
import registrationService from "@/services/registration.service";
import type { AdminRegistration, InternalBalancePayload } from "@/types/balancer-admin.types";
import type { DisciplineMetadata } from "@/types/discipline.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { BalancerStatusMenu, type StatusOptionGroups } from "./BalancerStatusMenu";
import { HandleCopyButton } from "./HandleCopyControls";
import { issueChipKey, useIssueMessage } from "./IssueChip";

type BalancerPlayerInspectorProps = {
  registration: AdminRegistration;
  /** The same player as the pool reads them, with what validation holds against them. */
  state: PlayerValidationState;
  /** The balance on screen: where it seats the player. `null` before there is one. */
  payload: InternalBalancePayload | null;
  /** Whose career signals and sub-roles to read: the whole pool at once, so the next player opened has them already. */
  poolUserIds: readonly number[];
  discipline: string;
  ontology: DisciplineMetadata | null;
  divisionGrid: DivisionGrid;
  statusOptions?: StatusOptionGroups;
  actionsDisabled: boolean;
  onClose: () => void;
  /** Leaves the card for the workspace's players, whose panel it stands in. Absent where the panels stack. */
  onBackToList?: () => void;
  onEdit: (playerId: number) => void;
  onSetPoolMembership: (playerId: number, isInPool: boolean) => unknown;
  onSetBalancerStatus: (playerId: number, balancerStatus: string) => unknown;
};

/**
 * Everything an organizer weighs a player by, in the right panel instead of over the teams: what is wrong with the
 * entry, where the balance seats them, their ranks, how they did in past tournaments and on which heroes, their answers and
 * the organizers' notes. It used to take the profile, the registrations table and the editor, one tab each.
 *
 * Reading is the frequent action, so it covers nothing; editing ranks stays in its own sheet behind "Edit".
 */
export function BalancerPlayerInspector({
  registration,
  state: { player, issues },
  payload,
  poolUserIds,
  discipline,
  ontology,
  divisionGrid,
  statusOptions,
  actionsDisabled,
  onClose,
  onBackToList,
  onEdit,
  onSetPoolMembership,
  onSetBalancerStatus
}: Readonly<BalancerPlayerInspectorProps>) {
  const tRoot = useTranslations();
  const t = useTranslations("balancerTool.player");
  const tCard = useTranslations("balancerTool.pool.card");
  const issueMessage = useIssueMessage();
  const { canAccessPermission } = usePermissions();
  const placement = usePlacement(player.id, player.is_in_pool, payload, ontology);
  const workspaceId = registration.workspace_id;

  const form = useQuery({
    queryKey: tournamentQueryKeys.registrationFormPublic(registration.tournament_id),
    queryFn: () => registrationService.getForm(registration.tournament_id)
  }).data;

  const careerReadable =
    ontology?.discipline.capabilities.native_rank_collection === true && canAccessPermission("rank.read", workspaceId);
  const careerSignals = useCareerSignals({
    workspaceId,
    discipline,
    userIds: poolUserIds,
    enabled: careerReadable
  });
  const playedSubRoles = usePlayerSubRoles(poolUserIds, discipline);

  return (
    <Inspector
      openId={String(registration.id)}
      onClose={onClose}
      title={player.identity}
      subtitle={placement}
      fill
      back={
        onBackToList ? (
          <Button
            type="button"
            variant="link"
            size="inline"
            onClick={onBackToList}
            className="mb-1 text-label text-muted-foreground"
          >
            <ArrowLeft aria-hidden />
            {t("backToList")}
          </Button>
        ) : undefined
      }
      actions={
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => onEdit(player.id)}>
            <Pencil aria-hidden />
            {t("edit")}
          </Button>
          <BalancerStatusMenu
            value={registration.balancer_status}
            statusOptions={statusOptions}
            disabled={actionsDisabled}
            onChange={(status) => onSetBalancerStatus(player.id, status)}
          />
          <HandleCopyButton handle={player.identity} />
          {/* Exclude only: an excluded player comes back through a balancer status change. */}
          {player.is_in_pool ? (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              disabled={actionsDisabled}
              title={tCard("excludeTitle")}
              aria-label={tCard("excludeLabel", { name: player.identity })}
              onClick={() => onSetPoolMembership(player.id, false)}
            >
              <ShieldX aria-hidden />
            </Button>
          ) : null}
        </>
      }
    >
      {issues.length > 0 ? (
        <ul aria-label={t("issues")} className="mb-5 space-y-1.5 text-caption">
          {issues.map((issue) => (
            <li key={issueChipKey(issue)} className="flex items-start gap-2">
              <CircleAlert className={cn("mt-0.5 size-3.5 shrink-0", TONE_TEXT.warning)} aria-hidden />
              {issueMessage(issue)}
            </li>
          ))}
        </ul>
      ) : null}

      <RegistrationInspectorBody
        registration={registration}
        discipline={discipline}
        divisionGrid={divisionGrid}
        ontology={ontology}
        catalog={form?.subrole_catalog}
        schemaFields={form?.form_schema.sections.flatMap((section) => section.fields) ?? []}
        schemaKnown={form != null}
        canWriteNotes={canAccessPermission("registration.update", workspaceId)}
        canModerateNotes={canAccessPermission("registration.delete", workspaceId)}
        careerSignals={
          careerReadable && !careerSignals.unavailable && registration.user_id !== null
            ? (careerSignals.byUser.get(registration.user_id) ?? null)
            : null
        }
        playedSubRoles={registration.user_id !== null ? playedSubRoles.get(registration.user_id) : undefined}
        afterRoles={
          <TournamentStats
            userId={registration.user_id}
            discipline={discipline}
            ontology={ontology}
            divisionGrid={divisionGrid}
          />
        }
        linkTarget="_blank"
        t={tRoot}
      />
    </Inspector>
  );
}

/** Where the balance on screen has the player: the team and the role, among the spare, or nowhere. */
function usePlacement(
  playerId: number,
  isInPool: boolean,
  payload: InternalBalancePayload | null,
  ontology: DisciplineMetadata | null
): string {
  const t = useTranslations("balancerTool.player.placement");
  const slotLabel = useSlotLabel(ontology);
  if (payload) {
    const id = String(playerId);
    const seat = findBalancePlayerLocation(payload, id);
    if (seat) {
      const team = payload.teams[seat.teamIndex];
      const place = t("team", { id: String(team.id), name: splitHandle(team.name).name });
      return showsRoles(ontology) ? `${place} · ${slotLabel(seat.roleKey)}` : place;
    }
    if (payload.benched_players?.some((player) => player.uuid === id)) return t("spare");
  }
  if (!isInPool) return t("excluded");
  return payload ? t("unplaced") : t("pool");
}

/** The player's record in past tournaments: totals, main heroes and the last events, as the draft room shows it. */
function TournamentStats({
  userId,
  discipline,
  ontology,
  divisionGrid
}: Readonly<{
  userId: number | null;
  discipline: string;
  ontology: DisciplineMetadata | null;
  divisionGrid: DivisionGrid;
}>) {
  const t = useTranslations("balancerTool.player");
  const tDraft = useTranslations("draftRedesign.island");
  const card = useDraftPlayerCardQuery(userId, discipline);

  return (
    // Edge to edge: the draft's cells and tables bring their own 16px, the panel's would double it.
    <section className="@container/card -mx-4 border-y border-[color:var(--aqt-border)] pt-3 [--stat-ground:var(--aqt-card)]">
      <h3 className={cn(eyebrowClass("muted"), "px-4 pb-2.5")}>{t("stats")}</h3>
      {userId === null ? (
        <p className="px-4 pb-3 text-caption text-[color:var(--aqt-fg-muted)]">{tDraft("noAccount")}</p>
      ) : (
        <div className="border-t border-[color:var(--aqt-border)]">
          <CareerStats query={card} />
          <CareerTables card={card.data} pending={card.isPending} divisionGrid={divisionGrid} ontology={ontology} />
        </div>
      )}
    </section>
  );
}
