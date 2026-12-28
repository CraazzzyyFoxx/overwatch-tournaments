"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  AlertTriangle,
  CheckCheck,
  MoreHorizontal,
  Send,
  Shuffle,
  Trash2,
  UserPlus,
  Users,
  Wand2
} from "lucide-react";

import { CARD_TITLE_CLASS } from "@/app/balancer/mix/pickup-chrome";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { IconTooltip } from "@craazzzyyfoxx/admin-kit/ui/icon-tooltip";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { cn } from "@/lib/utils";
import type {
  CustomGamePlayer,
  CustomGamePlayerPatch,
  MixParticipation,
  RotationRecommendation
} from "@/services/custom-game.service";

import { LineupList, LineupRow } from "./_components/LineupRow";
import { useFormTeams, type FormKind } from "./_components/useFormTeams";
import {
  byArrival,
  computeRotationHintPatches,
  summarizeLineup,
  summarizeRoleSupply,
  type MixOwner
} from "./pickup-lineup";

/** How this mix forms its teams, and what stands in the way right now. */
export type MixForming = {
  kind: FormKind;
  pending: boolean;
  onForm: () => void;
  /** Draft mode of a one-lobby mix: the balancer stays one menu away. */
  onBalance?: () => void;
  /** Some lobby already shows teams: the button re-forms them, and the card lists only who is left. */
  formed: boolean;
  /** A lineup on screen nobody recorded: forming anew asks first. */
  atRisk: boolean;
  /** The lobbies with a match on, by letter: none of them may be re-formed until it is recorded. */
  liveLetters: readonly string[];
  /** The mix's only lobby is drafting: its room is where the draft ends. */
  drafting: boolean;
};

type PickupLobbyPanelProps = {
  canWrite: boolean;
  /** The mix is closed: whoever the last teams left out, with nothing left to count. */
  over: boolean;
  /** Everybody in the mix; the card itself leaves out whoever a lobby seats. */
  rows: CustomGamePlayer[];
  /** The members a lobby seats right now, by member id. */
  seated: ReadonlySet<number>;
  /** How many lobbies this mix runs: the seats and the role demand scale with it. */
  lobbyCount: number;
  /** The mix owner's game: its seats, the roles a balance needs, their names and the grid the ranks are on. */
  owner: MixOwner;
  /** The viewer's own row, so they find themselves. */
  myMemberId: number | null;
  /** Rotation-fairness verdict per roster member, from `usePickupMix`'s `rotationQuery`. */
  rotation: RotationRecommendation[];
  forming: MixForming;
  onPatchPlayer: (workspaceMemberId: number, patch: CustomGamePlayerPatch) => void;
  onOpenPlayer: (workspaceMemberId: number) => void;
  /** Puts everybody present into play at once. */
  onTickAll: () => void;
  tickingAll: boolean;
  onOpenPool: () => void;
  /** Fires every actionable rotation hint at once (see `computeRotationHintPatches`). */
  onApplyRotationHints: () => void;
  applyingHints: boolean;
  onClear: () => void;
  clearing: boolean;
  /** An empty mix's second way to fill up: open signup (and announce it, with a channel). Omitted -- not offered. */
  openSignup?: { label: string; pending: boolean; onOpen: () => void };
  className?: string;
};

const FORM_ICON = { balance: Shuffle, shuffle: Shuffle, draft: Users, split: Users } as const;

/**
 * The people of the mix no lobby seats: everybody before there are teams, whoever is left once there are. Each is a
 * tick away from playing the next one. Who a lobby seats is read in that lobby and nowhere else, so nobody stands on
 * the page twice.
 *
 * The button that forms the first teams out of the ticked lives here, and with several lobbies the one that shuffles
 * them all. When it cannot, the words beside it say why: too few people, somebody without a rank, a match that has to
 * end first. A single lobby re-forms its teams from its own card.
 */
export function PickupLobbyPanel({
  canWrite,
  over,
  rows,
  seated,
  lobbyCount,
  owner,
  myMemberId,
  rotation,
  forming,
  onPatchPlayer,
  onOpenPlayer,
  onTickAll,
  tickingAll,
  onOpenPool,
  onApplyRotationHints,
  applyingHints,
  onClear,
  clearing,
  openSignup,
  className
}: Readonly<PickupLobbyPanelProps>) {
  const t = useTranslations("mixes.lineup");
  const tRoom = useTranslations("mixes.room");
  const slotLabel = useSlotLabel(owner.ontology);
  const [clearOpen, setClearOpen] = useState(false);
  const [hintsOpen, setHintsOpen] = useState(false);
  const { form, dialog } = useFormTeams(forming.atRisk);

  const { kind, pending, formed, liveLetters, drafting } = forming;
  const list = byArrival(rows.filter((row) => !seated.has(row.workspace_member_id)));
  const summary = summarizeLineup(rows, owner.roles);
  const supply = summarizeRoleSupply(rows, owner, lobbyCount);
  const hints = new Map(rotation.map((entry) => [entry.workspace_member_id, entry]));
  // Some of them play right now and stand in a lobby, not here: the question before applying names everybody it moves.
  const hintPatches = computeRotationHintPatches(rows, rotation);
  const hinted = (participation: MixParticipation) =>
    rows
      .filter((row) =>
        hintPatches.some(
          (entry) =>
            entry.workspaceMemberId === row.workspace_member_id && entry.patch.participation === participation
        )
      )
      .map((row) => row.display.name)
      .join(", ");
  const need = owner.lobbySize == null ? null : owner.lobbySize * lobbyCount;
  const live = liveLetters.length > 0;
  const short = summary.active < (need ?? 1);
  // One player without a ranked role fails the whole run on the server.
  const cannotForm = pending || live || drafting || short || summary.blocking > 0;
  // Once a single lobby has teams, its own card re-forms them.
  const formsHere = canWrite && !(formed && lobbyCount === 1);
  const canTickAll = !formed && list.some((row) => !row.away && row.participation === "benched");
  const FormIcon = FORM_ICON[kind];
  const bold = (chunks: ReactNode) => <b className="font-semibold text-[color:var(--aqt-fg)]">{chunks}</b>;
  const title = t(!formed ? "title" : over ? "titleRest" : "titleLeft");

  // The count matters until the teams are formed, and after that only when it stops the next ones.
  const count =
    need == null || over || (formed && !short)
      ? null
      : summary.active < need
        ? t.rich("status.short", { count: summary.active, need, b: bold })
        : summary.active === need
          ? t.rich("status.exact", { count: summary.active, b: bold })
          : t.rich("status.over", { count: summary.active, need, b: bold });
  // What keeps the button closed stands beside it: a match, somebody without a rank, too few people. One lobby says its
  // own match or draft on its own card, and so it is for a viewer, who has no button.
  const status =
    live || drafting ? (
      formsHere ? (
        t("status.liveIn", { letters: liveLetters.join(", ") })
      ) : null
    ) : canWrite && summary.blocking > 0 ? (
      <span className="inline-flex items-center gap-1.5 text-[color:var(--aqt-amber)]">
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
        {t("unranked", { count: summary.blocking })}
      </span>
    ) : (
      count
    );

  return (
    <Card className={cn("@container/people flex min-w-0 flex-col", className)}>
      <div className="flex min-h-14 flex-wrap items-center gap-x-1.5 gap-y-1.5 py-2.5 pl-4 pr-3">
        <h2 className={CARD_TITLE_CLASS}>{title}</h2>
        {rows.length > 0 ? (
          <span className="aqt-tnum mr-1 pl-1 text-body text-[color:var(--aqt-fg-dim)]">{list.length}</span>
        ) : null}
        {canWrite && rows.length > 0 ? (
          <>
            {/* Beside a lobby the bulk tick is its icon, on a phone both are: the title, they and the menu keep one line. */}
            <Button type="button" variant="ghost" size="sm" onClick={onOpenPool} className="max-sm:ml-auto max-sm:px-2">
              <UserPlus aria-hidden="true" />
              <span className="max-sm:sr-only">{t("add")}</span>
            </Button>
            {canTickAll ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={tickingAll}
                title={t("tickAll")}
                onClick={onTickAll}
                className="@max-[44rem]/people:px-2"
              >
                {tickingAll ? <Spinner /> : <CheckCheck aria-hidden="true" />}
                <span className="@max-[44rem]/people:sr-only">{t("tickAll")}</span>
              </Button>
            ) : null}
            <DropdownMenu>
              <IconTooltip control label={t("more")}>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-toolbar" aria-label={t("more")}>
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
              </IconTooltip>
              <DropdownMenuContent align="start">
                {forming.onBalance ? (
                  <DropdownMenuItem
                    disabled={cannotForm}
                    onSelect={() => form("balance", forming.onBalance!)}
                  >
                    <Shuffle aria-hidden="true" />
                    {tRoom("buildWithBalancer")}
                  </DropdownMenuItem>
                ) : null}
                {rotation.length > 0 ? (
                  <DropdownMenuItem
                    disabled={applyingHints || hintPatches.length === 0}
                    onSelect={() => setHintsOpen(true)}
                  >
                    <Wand2 aria-hidden="true" />
                    {hintPatches.length > 0
                      ? t("applyHintsCount", { count: hintPatches.length })
                      : t("hintsMatch")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator className="first:hidden" />
                <DropdownMenuItem variant="destructive" disabled={clearing} onSelect={() => setClearOpen(true)}>
                  <Trash2 aria-hidden="true" />
                  {t("emptyLobbyConfirm")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null}

        {rows.length > 0 && (formsHere || status != null) ? (
          <div className="ml-auto flex items-center gap-3 @max-[34rem]/people:w-full @max-[34rem]/people:justify-between">
            {status == null ? null : (
              <span className="aqt-tnum text-caption text-[color:var(--aqt-fg-muted)]">{status}</span>
            )}
            {formsHere ? (
              <Button
                type="button"
                variant={formed ? "outline" : "default"}
                size="sm"
                className={formed ? undefined : "h-10 text-ui"}
                disabled={cannotForm}
                onClick={() => form(kind, forming.onForm)}
              >
                {pending ? <Spinner /> : <FormIcon aria-hidden="true" />}
                {t(`form.${kind}`)}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {canWrite && supply.length > 0 && rows.length > 0 ? (
        // How many of the ticked can stand on each role: what the host counts before pressing the button.
        <ul className="flex flex-wrap gap-1.5 px-4 pb-2.5">
          {supply.map((entry) => (
            <li
              key={entry.role}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-caption",
                entry.short > 0
                  ? "border-[color:color-mix(in_srgb,var(--aqt-amber)_45%,transparent)] text-[color:var(--aqt-amber)]"
                  : "border-[color:var(--aqt-border)] text-[color:var(--aqt-fg-muted)]"
              )}
            >
              <PlayerRoleIcon role={entry.role} ontology={owner.ontology} size={16} decorative />
              {slotLabel(entry.role)}
              <b className="aqt-tnum font-bold text-[color:var(--aqt-fg)]">
                {entry.short > 0 ? `${entry.supply} / ${entry.need}` : entry.supply}
              </b>
            </li>
          ))}
        </ul>
      ) : null}

      {rows.length === 0 ? (
        <div className="flex flex-1 flex-col items-start gap-3 px-4 pb-4 pt-1">
          <p className="max-w-[34rem] text-body text-[color:var(--aqt-fg-muted)]">
            {t(canWrite ? "emptyLineupHost" : "emptyLineupViewer")}
          </p>
          {canWrite ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={onOpenPool}>
                <UserPlus aria-hidden="true" />
                {t("addPlayers")}
              </Button>
              {openSignup ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={openSignup.pending}
                  onClick={openSignup.onOpen}
                >
                  {openSignup.pending ? <Spinner /> : <Send aria-hidden="true" />}
                  {openSignup.label}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : list.length === 0 ? (
        <p className="px-4 pb-4 text-body text-[color:var(--aqt-fg-dim)]">{t("everyonePlays")}</p>
      ) : (
        <LineupList owner={owner} label={formed ? title : t("listLabel")}>
          {list.map((row) => (
            <LineupRow
              key={row.workspace_member_id}
              row={row}
              rotationHint={hints.get(row.workspace_member_id)}
              owner={owner}
              canWrite={canWrite}
              mine={row.workspace_member_id === myMemberId}
              onPatch={(patch) => onPatchPlayer(row.workspace_member_id, patch)}
              onOpen={() => onOpenPlayer(row.workspace_member_id)}
            />
          ))}
        </LineupList>
      )}

      {dialog}
      <ConfirmDialog
        open={hintsOpen}
        onOpenChange={setHintsOpen}
        intent={{
          title: t("hintsTitle"),
          description: (
            <span className="flex flex-col gap-1.5">
              {(["must_play", "benched"] as const).map((participation) => {
                const names = hinted(participation);
                return names ? <span key={participation}>{t(`hintsNames.${participation}`, { names })}</span> : null;
              })}
            </span>
          ),
          confirmLabel: t("hintsConfirm"),
          tone: "neutral"
        }}
        onConfirm={() => {
          setHintsOpen(false);
          onApplyRotationHints();
        }}
      />
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        intent={{
          title: t("emptyLobbyTitle"),
          description: t("emptyLobbyDescription", { count: rows.length }),
          confirmLabel: t("emptyLobbyConfirm"),
          tone: "danger"
        }}
        pending={clearing}
        onConfirm={() => {
          setClearOpen(false);
          onClear();
        }}
      />
    </Card>
  );
}
