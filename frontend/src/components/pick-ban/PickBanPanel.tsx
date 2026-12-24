"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { UserX } from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { cn } from "@/lib/utils";
import type { PickBanKind, PickBanState } from "@/types/tournament.types";

import {
  isSessionActive,
  memberName,
  pickBanReserveMap,
  stepSubmissions
} from "@/components/pick-ban/pick-ban-model";
import { PickBanCommandBar } from "@/components/pick-ban/PickBanCommandBar";
import { PickBanDraftTray } from "@/components/pick-ban/PickBanDraftTray";
import { PickBanGrid, type PickBanItemLike } from "@/components/pick-ban/PickBanGrid";
import { PickBanRevealPanel } from "@/components/pick-ban/PickBanRevealPanel";
import { PickBanAssignBoard, PickBanMemberChooser } from "@/components/pick-ban/PickBanMemberTurn";
import { PickBanTargetBoard } from "@/components/pick-ban/PickBanTargetBoard";
import { PickBanUndoControl } from "@/components/pick-ban/PickBanUndoControl";
import { PickBanSideAssignment, PickBanSideChoice } from "@/components/pick-ban/PickBanSideChoice";
import {
  usePickBanController,
  type PickBanAdminSlot,
  type PickBanBoardEncounter
} from "@/components/pick-ban/usePickBanController";
import { ElectOpenerDialog } from "@/components/pick-ban/ElectOpenerDialog";

/** The board for whichever pick-ban kind is on the clock: the pool, whom a ban is for, the command bar. */
export function PickBanPanel({
  kind,
  encounterId,
  encounter,
  state,
  session,
  queryKey,
  itemsById,
  isAdmin,
  adminPanel,
  previousMatchId,
  trialControls,
  footer
}: Readonly<{
  trialControls?: React.ReactNode;
  /** The trial dialog's footer, which takes the commit control instead of the room's fixed bar. */
  footer?: HTMLElement | null;
  kind: PickBanKind;
  encounterId: number;
  encounter: PickBanBoardEncounter;
  state: PickBanState;
  session: NonNullable<PickBanState["session"]>;
  queryKey: unknown[];
  itemsById: Record<number, PickBanItemLike | undefined>;
  isAdmin: boolean;
  /**
   * The organizer's panel, rendered under the pool. The room owns it (one per
   * screen, across every phase) and only borrows this board's selection.
   */
  adminPanel?: (slot: PickBanAdminSlot) => React.ReactNode;
  /** The previous map's parsed match, for a per-player ban's "last played" hints; null when there is none. */
  previousMatchId: number | null;
}>) {
  const t = useTranslations("pickBan.room");
  // The room's own game: its role dictionary names the targets' roles, its declared classes order the pool filter.
  const metadata = useDisciplineMetadata(encounter.workspace_id, encounter.discipline);
  const sideHintId = useId();
  const [chosenMember, chooseMember] = useState<number | null>(null);
  const {
    step,
    seats,
    viewerTeamId,
    opponentTeamId,
    memberStep,
    assignStep,
    choosableMembers,
    actingMemberId,
    actingMemberName,
    selectedItemId,
    selectedItemName,
    selectedTargetId,
    setSelectedTargetId,
    isSideStep,
    selectedSide,
    chooseSide,
    sideLabel,
    sideLabels,
    isBlindStep,
    captainAction,
    canSelect,
    draftItems,
    draftItemIds,
    draftLocked,
    draftDirty,
    eligibleIds,
    assignedByPlayer,
    targetRoster,
    targetName,
    teamName,
    selectTile,
    confirm,
    cancelSelection,
    removeDraftAt,
    lockDraft,
    adminSlot,
    revealedStep,
    showElectOpener,
    acting,
    locking,
    dispute
  } = usePickBanController({
    kind,
    encounterId,
    encounter,
    state,
    session,
    queryKey,
    itemsById,
    isAdmin,
    chosenMember
  });

  // A reveal of the round in play, or one that may still be reopened: an earlier map's is history.
  const revealed =
    revealedStep?.round === state.current_round || state.dispute.available ? revealedStep : null;
  // Beside the stage the bar only repeats it, so there it waits until the viewer has something to commit. On a phone
  // the stage scrolls away and the bar always stands.
  const chosen = isSideStep ? selectedSide : selectedItemId;
  const commits =
    !state.is_complete &&
    ((captainAction != null && chosen != null) || (isBlindStep && viewerTeamId != null));
  const aside =
    memberStep && choosableMembers.length > 1 ? (
      <PickBanMemberChooser
        members={choosableMembers.map((id) => ({ id, name: memberName(state.members, id) }))}
        value={actingMemberId}
        onChange={chooseMember}
      />
    ) : step?.target != null && opponentTeamId != null ? (
      targetRoster.length > 0 ? (
        // The captain alternates "who" (here) and "which hero" (the pool) several times in a row.
        <div className="lg:sticky lg:top-[var(--aqt-sticky-top)]">
          <PickBanTargetBoard
            targets={targetRoster}
            discipline={encounter.discipline}
            ontology={metadata.data ?? null}
            previousMatchId={previousMatchId}
            selectedPlayerId={selectedTargetId}
            assignedByPlayer={assignedByPlayer}
            itemsById={itemsById}
            onSelect={(playerId) =>
              setSelectedTargetId((current) => (current === playerId ? null : playerId))
            }
            teamName={teamName(opponentTeamId)}
            disabled={!canSelect}
          />
        </div>
      ) : (
        // Without the opponent's roster nobody can be named, so the whole
        // pool is ineligible — say why instead of leaving a grey grid.
        <div
          data-pick-ban-no-roster
          className="flex items-start gap-2.5 rounded-xl border border-[color:color-mix(in_srgb,var(--aqt-amber)_45%,transparent)] bg-[color:var(--aqt-card)] p-4 text-body"
        >
          <UserX className="mt-0.5 size-4 shrink-0 text-[color:var(--aqt-amber)]" aria-hidden />
          <p className="text-[color:var(--aqt-fg-muted)]">
            {t("target.noRoster", { team: teamName(opponentTeamId) })}
          </p>
        </div>
      )
    ) : null;

  return (
    <>
      <div
        className={cn(
          "flex flex-col gap-4",
          aside != null && "lg:grid lg:grid-cols-[minmax(18rem,20rem)_minmax(0,1fr)] lg:items-start"
        )}
      >
        {/* In sight for the whole height of the pool: beside it stuck inside the stretched row, above it on a phone. */}
        {aside != null ? (
          <div className="max-lg:sticky max-lg:top-[var(--aqt-sticky-top)] max-lg:z-20 lg:self-stretch">
            {aside}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-4">
          {revealed != null ? (
            <PickBanRevealPanel
              kind={kind}
              step={revealed}
              submissions={stepSubmissions(state.submissions, revealed.index)}
              itemsById={itemsById}
              seats={seats}
              targetName={targetName}
              dispute={state.dispute}
              disputing={dispute.pending}
              onDispute={dispute.run}
            />
          ) : null}

          <PickBanSideAssignment
            startingSides={state.starting_sides}
            position={state.current_round}
            seats={seats}
            sideLabel={sideLabel}
          />

          {isSideStep ? (
            // No pool on a side step: the captain chooses a side, and a champion tile here would be a 400.
            <Card>
              <CardHeader className="pb-3">
                <CardTitle asChild className="font-display text-title font-bold">
                  <h2 id={sideHintId}>{t("captain.chooseSideHint")}</h2>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <PickBanSideChoice
                  labelledBy={sideHintId}
                  labels={sideLabels}
                  value={selectedSide}
                  size="lg"
                  disabled={captainAction !== "side_pick" || acting}
                  onChange={(index) => chooseSide(selectedSide === index ? null : index)}
                />
              </CardContent>
            </Card>
          ) : assignStep ? (
            <PickBanAssignBoard
              kind={kind}
              encounterId={encounterId}
              state={state}
              itemsById={itemsById}
              isAdmin={isAdmin}
              queryKey={queryKey}
              teamName={teamName}
              header={null}
            />
          ) : (
            <PickBanGrid
              kind={kind}
              pool={state.pool}
              itemsById={itemsById}
              selectedItemId={selectedItemId}
              canSelect={canSelect}
              currentRound={state.current_round}
              slotReserves={pickBanReserveMap(session)}
              eligibleIds={eligibleIds}
              draftItemIds={draftItemIds}
              onSelect={selectTile}
              seats={seats}
              title={
                captainAction != null && captainAction !== "side_pick"
                  ? t(`stage.ask.${kind}.${captainAction}`)
                  : undefined
              }
              characterClasses={metadata.data?.discipline.character_classes}
            />
          )}

          {/* Under the pool: the correction path a captain reaches for belongs next to what they misclicked, and it
              is the captains' own — an organizer's blunt reset is separate. */}
          <PickBanUndoControl
            kind={kind}
            encounterId={encounterId}
            undo={state.undo}
            viewerTeamId={viewerTeamId}
            itemsById={itemsById}
            sideLabels={sideLabels}
            seats={seats}
            invalidateKeys={[queryKey]}
          />

          {adminPanel?.(adminSlot)}
        </div>
      </div>

      {isSessionActive(session) ? (
        // With the control in a dialog's footer this box is empty, yet it would still add a gap to what scrolls.
        <div className={cn(!commits && "lg:hidden", footer !== undefined && "hidden")}>
          <PickBanCommandBar
            footer={footer}
            state={state}
            teamName={teamName}
            captainAction={state.is_complete ? null : captainAction}
            draft={
              isBlindStep && step != null && viewerTeamId != null ? (
                <PickBanDraftTray
                  kind={kind}
                  step={step}
                  items={draftItems}
                  locked={draftLocked}
                  dirty={draftDirty}
                  issues={state.draft_issues}
                  locking={locking}
                  itemsById={itemsById}
                  targetName={targetName}
                  opponentTeamId={opponentTeamId}
                  opponentProgress={
                    opponentTeamId != null ? state.step_progress?.[opponentTeamId] : undefined
                  }
                  opponentName={opponentTeamId != null ? teamName(opponentTeamId) : ""}
                  onRemove={removeDraftAt}
                  onLock={lockDraft}
                  // Beside the row, not under it: the footer keeps one height while the draft fills.
                  className={
                    footer !== undefined
                      ? "sm:flex-row-reverse sm:flex-wrap sm:items-center sm:gap-x-3.5"
                      : undefined
                  }
                />
              ) : null
            }
            draftOpen={isBlindStep && state.viewer_can_act && !draftLocked && !state.is_complete}
            kind={kind}
            selectedItemId={chosen}
            selectedItemName={
              isSideStep
                ? selectedSide != null
                  ? (sideLabels[selectedSide] ?? `#${selectedSide}`)
                  : null
                : selectedItemName
            }
            selectedItem={
              !isSideStep && selectedItemId != null ? itemsById[selectedItemId] : undefined
            }
            pending={acting}
            forMember={actingMemberName}
            onConfirm={confirm}
            onCancel={cancelSelection}
          />
        </div>
      ) : null}

      <ElectOpenerDialog
        kind={kind}
        encounterId={encounterId}
        open={showElectOpener}
        trialControls={trialControls}
        seats={seats}
        queryKey={queryKey}
      />
    </>
  );
}
