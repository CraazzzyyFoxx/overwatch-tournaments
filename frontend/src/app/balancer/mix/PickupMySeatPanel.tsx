"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Coffee, DoorOpen, Headphones, LogOut } from "lucide-react";

import { PickupRoleOrderEditor } from "@/app/balancer/mix/PickupRoleOrderEditor";
import { RoomLink } from "@/app/balancer/mix/_room/room-navigation";
import { CAPTION_CLASS, CARD_TITLE_CLASS, LINKABLE_BLOCKERS, lobbyLetter } from "@/app/balancer/mix/pickup-chrome";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { IngestLinks } from "@/components/IngestLinks";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { cn } from "@/lib/utils";
import { roleOf, type RoleRef } from "@/lib/roster/role-ref";
import type { MixSelfBlocker, MixSelfSeat, MixSelfState } from "@/services/custom-game.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import type { IngestClient } from "@/types/discipline.types";

import { resolveRoleOrder, roleRefsOf, toggleRole, type MixOwner, type MySeatTeam } from "./pickup-lineup";

type PickupMySeatPanelProps = {
  state: MixSelfState;
  /** The mix owner's game: the roles on offer, their names/tints and the grid. */
  owner: MixOwner;
  saving: boolean;
  onLeave: () => void;
  onSave: (patch: { roles: RoleRef[] | null; is_flex: boolean }) => void;
  /** The player's own team when a lobby seats them (G1); `null` while waiting or away. */
  myTeam: MySeatTeam | null;
  /** Their place in the waiting line (G2), 1-based; `null` when not waiting. */
  queuePosition: number | null;
  onSetAway: (away: boolean) => void;
  /** Their lobby's room while it waits for them there (the draft, the bans and picks); `null` otherwise. */
  roomHref: string | null;
  /** Where to get the game's uploader, set while the viewer's has not uploaded lately; `null` otherwise. */
  ingestClient?: IngestClient | null;
};

/** Everything the role editor holds between a press and the server's answer, kept apart from the server seat. */
type SeatDraft = { order: string[]; isFlex: boolean };

/** Ranks with no layer behind them are absent, which is what `resolveRoleOrder` reads. */
function rankedRoles(seat: MixSelfSeat): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [role, rank] of Object.entries(seat.ranks)) {
    if (rank != null) out[role] = rank;
  }
  return out;
}

function buildDraft(seat: MixSelfSeat | null, roles: readonly string[]): SeatDraft {
  if (seat == null) return { order: [], isFlex: false };
  return {
    order: resolveRoleOrder({ roles: seat.roles, ranks: rankedRoles(seat) }, roles),
    isFlex: seat.is_flex,
  };
}

/** The server seat as one comparable string, so a refetch that changed nothing leaves a draft alone. */
function signatureOf(seat: MixSelfSeat | null): string {
  if (seat == null) return "none";
  return `${seat.participation}|${seat.roles?.map(roleOf).join(",") ?? "all"}|${seat.is_flex}`;
}

/**
 * The player's own corner of a public mix, one line under its header: where they stand -- their lobby, team and
 * captain, or their place in the queue -- and the things they own: stepping away, their roles, leaving. The team
 * itself, the map and the code are in their lobby's card, which a phone puts right below. Joining is the header's
 * button; without a seat the line only says what keeps them from it.
 *
 * Presentational on purpose, like every other panel on this screen: the seat
 * read and its writes live in `usePickupMix`, so the realtime echo that
 * refreshes the board refreshes this with it.
 *
 * Every role edit is written the moment it is made -- a toggle, a drop, the
 * flex switch are each one deliberate action, so there is nothing to batch
 * behind a Save button. The draft shows the edit while it is in flight and is
 * re-read from the server when the write settles, so a refused write snaps
 * back instead of leaving the screen claiming an order the balancer never got.
 *
 * Ranks are printed, never edited. A mix resolves ranks against the HOST's own
 * book (`author_user_id = game.host_user_id`), so a field here would write a
 * number the balance never reads -- the spec's "игрок правит только `roles` и
 * `is_flex`".
 */
export function PickupMySeatPanel({
  state,
  owner,
  saving,
  onLeave,
  onSave,
  myTeam,
  queuePosition,
  onSetAway,
  roomHref,
  ingestClient = null,
}: Readonly<PickupMySeatPanelProps>) {
  const t = useTranslations("mixes.self");
  const tRoom = useTranslations("mixes.room");
  const tIngest = useTranslations("mixes.ingest");
  const tRoles = useTranslations("mixes.roleOrder");
  const openAccountSettings = useAccountSettingsModalStore((store) => store.open);
  const slotLabel = useSlotLabel(owner.ontology);

  const signature = signatureOf(state.seat);
  const [draft, setDraft] = useState<SeatDraft>(() => buildDraft(state.seat, owner.roles));
  // Reset during render (not in an effect) when the server's own seat changes:
  // React's pattern for state derived from a prop that should reset when the
  // prop's identity changes. A background refetch that changed nothing leaves
  // an edit in progress alone, because the signature is the same string.
  const [seenSignature, setSeenSignature] = useState(signature);
  if (signature !== seenSignature) {
    setSeenSignature(signature);
    setDraft(buildDraft(state.seat, owner.roles));
  }
  // A write that just settled: success already seeded the new seat, failure
  // left the old one -- either way the server's seat is the truth again.
  const [wasSaving, setWasSaving] = useState(saving);
  if (saving !== wasSaving) {
    setWasSaving(saving);
    if (!saving) setDraft(buildDraft(state.seat, owner.roles));
  }

  const { policy, seat } = state;
  // Off the roster the only question is joining; on it, the edit gate is the
  // live one and the join gate ("already in") is just how they got here.
  const blocker: MixSelfBlocker | null =
    seat == null ? policy.join_blocker : (policy.edit_blocker ?? policy.join_blocker);
  // `already_joined` is not a refusal, it is the state the panel already shows.
  const shownBlocker = blocker === "already_joined" ? null : blocker;
  const canLink = shownBlocker != null && LINKABLE_BLOCKERS[shownBlocker] === true;
  // Nothing of theirs here yet and nothing in the way: the header's Join says it all.
  if (seat == null && shownBlocker == null) return null;

  const editable = policy.can_edit_roles && seat != null && owner.dimension != null;
  const showFlex = owner.flex && draft.isFlex;
  const commit = (next: SeatDraft) => {
    if (owner.dimension == null) return;
    setDraft(next);
    onSave({
      roles: roleRefsOf(next.order, owner.dimension),
      // A game without Full flex never sends one, which also clears a flag stored before it lost it.
      is_flex: owner.flex && next.isFlex,
    });
  };
  const bold = (chunks: ReactNode) => <b className="font-semibold text-[color:var(--aqt-fg)]">{chunks}</b>;
  const captain = myTeam?.members.find((member) => member.isCaptain) ?? null;
  // The most specific thing that is true of this player: away beats seated, seated beats waiting.
  const status: ReactNode =
    seat == null ? null : seat.away ? (
      tRoom("awayStatus")
    ) : myTeam != null ? (
      <>
        {state.lobby_count > 1
          ? t.rich("teamInLobby", { letter: lobbyLetter(myTeam.lobbyIndex), team: myTeam.teamName, b: bold })
          : bold(myTeam.teamName)}
        {captain == null ? null : `, ${captain.isMe ? t("captainYou") : t("captain", { name: captain.display.name })}`}
      </>
    ) : seat.current_lobby != null ? (
      t("inLobby", { letter: lobbyLetter(seat.current_lobby) })
    ) : seat.participation === "pool" && queuePosition != null ? (
      `${t("seat.pool")}, ${tRoom("queue", { position: queuePosition })}`
    ) : (
      t(`seat.${seat.participation}`)
    );
  const change = seat?.last_rank_change;
  const rolesHint =
    owner.flex && draft.isFlex ? tRoles("flexOn") : seat?.roles == null ? t("rolesAllRanked") : tRoles("flexOff");

  return (
    <Card className="flex flex-col gap-2 px-4 py-2">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3.5 gap-y-2">
        <h2 className={CARD_TITLE_CLASS}>{t("title")}</h2>
        {seat == null ? null : (
          <p
            className={cn(
              "text-body max-sm:w-full",
              seat.away ? "text-[color:var(--aqt-amber)]" : "text-[color:var(--aqt-fg-muted)]",
            )}
          >
            {status}
          </p>
        )}
        {change != null ? (
          <p className="text-body tabular-nums text-[color:var(--aqt-fg-muted)]">
            <span className="sr-only">
              {owner.showsRoles
                ? t("lastMatchRole", { role: slotLabel(change.role), from: change.before, to: change.after })
                : t("lastMatch", { from: change.before, to: change.after })}
            </span>
            <span aria-hidden="true" className="flex items-center gap-1">
              {owner.showsRoles ? (
                <PlayerRoleIcon role={change.role} ontology={owner.ontology} size={15} decorative />
              ) : null}
              {change.before} →{" "}
              <b className={cn("font-semibold", change.after > change.before ? "text-success" : "text-danger")}>
                {change.after}
              </b>
            </span>
          </p>
        ) : null}
        {shownBlocker ? (
          <p className="text-body text-[color:var(--aqt-fg-muted)] max-sm:w-full">{t(`blocker.${shownBlocker}`)}</p>
        ) : null}

        {/* A thumb's row on a phone: every action the same width, tall enough to press. */}
        <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:ml-0 max-sm:w-full max-sm:*:h-10 max-sm:*:flex-1">
          {canLink ? (
            <Button type="button" variant="outline" size="sm" onClick={() => openAccountSettings("profile")}>
              {t("fixLinks")}
            </Button>
          ) : null}
          {roomHref != null ? (
            <Button asChild variant="accent" size="sm">
              <RoomLink href={roomHref}>
                <DoorOpen aria-hidden="true" />
                {tRoom("openRoom")}
              </RoomLink>
            </Button>
          ) : null}
          {seat != null && owner.showsRoles && (editable || draft.order.length > 0 || showFlex) ? (
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button" variant="ghost" size="sm">
                  {t("rolesHeading")}
                  <span aria-hidden="true" className="flex items-center gap-1">
                    {draft.order.map((role) => (
                      <PlayerRoleIcon key={role} role={role} ontology={owner.ontology} size={15} decorative />
                    ))}
                  </span>
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-96 max-w-[calc(100vw-2rem)] p-3">
                {editable ? (
                  <PickupRoleOrderEditor
                    owner={owner}
                    order={draft.order}
                    isFlex={draft.isFlex}
                    disabled={saving}
                    label={t("rolesOwner")}
                    layout="row"
                    heading={<span className={CAPTION_CLASS}>{rolesHint}</span>}
                    onReorder={(order) => commit({ ...draft, order })}
                    onToggle={(role) => commit({ ...draft, order: toggleRole(draft.order, role) })}
                    onFlexChange={(isFlex) => commit({ ...draft, isFlex })}
                    rankFor={(role) => ({
                      rankValue: seat.ranks[role] ?? null,
                      sourceLabel: null,
                      onChange: null,
                      onClear: null,
                    })}
                  />
                ) : (
                  // Read-only: no disabled editor, only what the balancer reads -- the on roles in priority order.
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-caption text-[color:var(--aqt-fg-muted)]">
                    <Eyebrow>{t("rolesHeading")}</Eyebrow>
                    {draft.order.map((role) => (
                      <span key={role} className="flex items-center gap-1">
                        <PlayerRoleIcon role={role} ontology={owner.ontology} size={15} />
                        <span className="aqt-tnum font-semibold text-[color:var(--aqt-fg)]">
                          {seat.ranks[role] ?? "—"}
                        </span>
                      </span>
                    ))}
                    {showFlex ? <span>{tRoles("fullFlex")}</span> : null}
                  </div>
                )}
              </PopoverContent>
            </Popover>
          ) : null}
          {myTeam != null && seat?.voice_url && !seat.away ? (
            <Button asChild variant="outline" size="sm">
              <a href={seat.voice_url} target="_blank" rel="noreferrer">
                <Headphones aria-hidden="true" />
                {tRoom("voice")}
              </a>
            </Button>
          ) : null}
          {seat != null && policy.can_set_away ? (
            <Button
              type="button"
              variant={seat.away ? "accent" : "outline"}
              size="sm"
              disabled={saving}
              onClick={() => onSetAway(!seat.away)}
            >
              <Coffee aria-hidden="true" />
              {seat.away ? tRoom("back") : tRoom("goAway")}
            </Button>
          ) : null}
          {policy.can_leave ? (
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onLeave}>
              <LogOut aria-hidden="true" />
              {t("leave")}
            </Button>
          ) : null}
        </div>
      </div>

      {ingestClient && seat != null && !seat.away ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-[color:var(--aqt-fg-muted)]">
          <p>{tIngest("seatHint")}</p>
          <IngestLinks client={ingestClient} className="text-caption" />
        </div>
      ) : null}

      {state.unranked_roles.length > 0 ? (
        <p className="text-caption text-[color:var(--aqt-amber)]">
          {owner.showsRoles
            ? t("unranked", { roles: state.unranked_roles.map((role) => slotLabel(role)).join(", ") })
            : t("unrankedOne")}
        </p>
      ) : null}
    </Card>
  );
}
