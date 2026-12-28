"use client";

import { useState } from "react";
import { MoreHorizontal, ScrollText, Undo2, Zap } from "lucide-react";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { useDraftJournalQuery, type DraftMutations } from "@/hooks/useDraftData";
import { lastResolvedPick } from "@/lib/draft/room-model";
import type { RoleOntology } from "@/lib/roster/ontology";
import type { DraftBoard } from "@/types/draft.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { DraftJournal } from "./DraftJournal";

const EXTEND_STEPS = [15, 30] as const;

interface AdminActionsProps {
  board: DraftBoard;
  mutations: DraftMutations;
  ontology: RoleOntology | null;
  divisionGrid: DivisionGrid;
  onOpenProfile: (playerId: number) => void;
}

/**
 * The organizer's hand on a running draft, in the room's header: the clock and the undo in the open, since both are
 * wanted at once, the rarer autopick and the journal behind "more".
 */
export function AdminActions({ board, mutations, ontology, divisionGrid, onOpenProfile }: Readonly<AdminActionsProps>) {
  const t = useTranslations("draftRedesign");
  const [confirming, setConfirming] = useState<"autopick" | "rollback" | null>(null);
  const [journalOpen, setJournalOpen] = useState(false);
  const { session, current_pick: current } = board;
  const journal = useDraftJournalQuery(session.id, journalOpen);
  const paused = session.status === "paused";
  const clockRunning = session.status === "live" || paused;
  const finished = session.status === "completed";
  // The server never reopens a finished mix draft: it is its lobby's lineup.
  const settled = session.status === "cancelled" || (finished && session.custom_game_id != null);
  const lastPick = settled ? null : lastResolvedPick(board);
  const rollbackLabel = lastPick ? t("shell.admin.rollbackPick", { pick: lastPick.overall_no }) : "";

  const runLifecycle = (action: "pause" | "resume" | "rollback") => {
    mutations.lifecycle.mutate(
      { sessionId: session.id, action },
      { onSuccess: () => notify.success(t(`admin.done.${action}`)) }
    );
  };
  const confirm = () => {
    if (confirming === "rollback") runLifecycle("rollback");
    else if (current) {
      mutations.autopick.mutate(
        { pickId: current.id, version: current.version },
        { onSuccess: () => notify.success(t("admin.done.autopick")) }
      );
    }
    setConfirming(null);
  };

  return (
    <div role="group" aria-label={t("admin.dock")} className="flex flex-wrap items-center gap-1.5">
      {clockRunning ? (
        <>
          <Button
            type="button"
            variant={paused ? "default" : "outline"}
            size="sm"
            className="max-sm:h-11 max-sm:px-2.5"
            disabled={mutations.lifecycle.isPending}
            onClick={() => runLifecycle(paused ? "resume" : "pause")}
          >
            {paused ? t("admin.resume") : t("admin.pause")}
          </Button>
          {EXTEND_STEPS.map((seconds) => (
            <Button
              key={seconds}
              type="button"
              variant="outline"
              size="sm"
              className="tabular-nums max-sm:h-11 max-sm:px-2.5"
              disabled={current == null || mutations.extendClock.isPending}
              onClick={() => {
                if (!current) return;
                mutations.extendClock.mutate(
                  { pickId: current.id, version: current.version, seconds },
                  { onSuccess: () => notify.success(t("admin.done.extend", { seconds })) }
                );
              }}
            >
              {t("admin.addSeconds", { seconds })}
            </Button>
          ))}
        </>
      ) : null}
      {lastPick && !finished ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-[color:var(--aqt-rose-text)] hover:text-[color:var(--aqt-rose-text)] max-sm:h-11 max-sm:px-2.5"
          aria-label={rollbackLabel}
          disabled={mutations.lifecycle.isPending}
          onClick={() => setConfirming("rollback")}
        >
          {/* The words would push the menu to a second line on a phone. */}
          <Undo2 aria-hidden className="sm:hidden" />
          <span className="sm:hidden">{lastPick.overall_no}</span>
          <span className="max-sm:hidden">{rollbackLabel}</span>
        </Button>
      ) : null}
      {clockRunning ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="icon-sm" className="max-sm:size-11" aria-label={t("admin.more")}>
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setJournalOpen(true)}>
              <ScrollText aria-hidden />
              {t("shell.admin.journal")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={current == null || mutations.autopick.isPending}
              onSelect={() => setConfirming("autopick")}
            >
              <Zap aria-hidden />
              {t("shell.admin.autopickNow")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={() => setJournalOpen(true)}>
          <ScrollText aria-hidden />
          {t("shell.admin.journal")}
        </Button>
      )}
      {/* It reopens a draft that is over: kept, but not in reach of a stray click. */}
      {lastPick && finished ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="icon-sm" className="max-sm:size-11" aria-label={t("admin.more")}>
              <MoreHorizontal aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              variant="destructive"
              disabled={mutations.lifecycle.isPending}
              onSelect={() => setConfirming("rollback")}
            >
              <Undo2 aria-hidden />
              {rollbackLabel}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      <DraftJournal
        open={journalOpen}
        onOpenChange={setJournalOpen}
        board={board}
        entries={journal.data?.entries}
        ontology={ontology}
        divisionGrid={divisionGrid}
        isLoading={journal.isPending}
        error={journal.data ? null : journal.error}
        onRetry={() => void journal.refetch()}
        onOpenProfile={onOpenProfile}
      />

      <ConfirmDialog
        open={confirming != null}
        onOpenChange={(open) => !open && setConfirming(null)}
        intent={{
          tone: "neutral",
          title: confirming === "rollback" ? t("admin.rollbackTitle") : t("admin.autopickTitle"),
          description: confirming === "rollback" ? t("admin.rollbackDescription") : t("admin.autopickDescription"),
          confirmLabel: confirming === "rollback" ? rollbackLabel : t("shell.admin.autopickNow")
        }}
        onConfirm={confirm}
      />
    </div>
  );
}
