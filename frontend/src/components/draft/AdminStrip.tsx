"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { useDraftFeasibilityQuery, useDraftJournalQuery, type DraftMutations } from "@/hooks/useDraftData";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { captainsOnline, lastResolvedPick } from "@/lib/draft/room-model";
import type { RoleOntology } from "@/lib/roster/ontology";
import type { DraftBoard } from "@/types/draft.types";

import { DraftJournal } from "./DraftJournal";

type PendingConfirm = "autopick" | "rollback" | null;

const EXTEND_STEPS = [15, 30] as const;

interface AdminStripProps {
  board: DraftBoard;
  mutations: DraftMutations;
  onlineCaptainIds: ReadonlySet<number>;
  ontology: RoleOntology | null;
}

/**
 * The organizer's row under the clock: everything an admin does WHILE the
 * draft runs is a reaction to the clock right above it, so it lives there
 * instead of on a control page in a second tab.
 */
export function AdminStrip({ board, mutations, onlineCaptainIds, ontology }: Readonly<AdminStripProps>) {
  const t = useTranslations("draftRedesign");
  const journalId = useId();
  const [confirming, setConfirming] = useState<PendingConfirm>(null);
  const [journalOpen, setJournalOpen] = useState(false);
  const feasibility = useDraftFeasibilityQuery(board.session.id).data ?? null;
  const journal = useDraftJournalQuery(board.session.id, journalOpen);
  const session = board.session;
  const current = board.current_pick;
  const paused = session.status === "paused";
  const clockRunning = session.status === "live" || paused;
  const canExtend = current != null && clockRunning;
  const lastPick = lastResolvedPick(board);
  const captains = captainsOnline(board, onlineCaptainIds);
  const journalCount = journal.data?.entries.length;

  const runLifecycle = (action: "pause" | "resume" | "rollback") => {
    mutations.lifecycle.mutate(
      { sessionId: session.id, action },
      {
        onSuccess: () => notify.success(t(`admin.done.${action}`)),
        onError: (error) => notify.apiError(error)
      }
    );
  };
  const extend = (seconds: number) => {
    if (!current) return;
    mutations.extendClock.mutate(
      { pickId: current.id, version: current.version, seconds },
      {
        onSuccess: () => notify.success(t("admin.done.extend", { seconds })),
        onError: (error) => notify.apiError(error)
      }
    );
  };
  const autopick = () => {
    if (!current) return;
    mutations.autopick.mutate(
      { pickId: current.id, version: current.version },
      {
        onSuccess: () => notify.success(t("admin.done.autopick")),
        onError: (error) => notify.apiError(error)
      }
    );
  };

  return (
    <div className="overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]">
      <div
        role="group"
        aria-label={t("admin.dock")}
        className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2"
      >
        <span className="text-caption font-medium text-[color:var(--aqt-fg-muted)]">
          {t("shell.admin.label")}
        </span>
        {/* Two clusters, spaced wider apart than their buttons: the clock (pause
            and extra time — harmless, reversible) and the pick itself (autopick
            and rollback, which resolve or undo a pick). The two extend steps
            share one frame: one action at two sizes. The pick actions carry no
            frame, and rollback is told apart by the colour of undoing. */}
        <div role="group" aria-label={t("admin.clockGroup")} className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-8"
            disabled={!clockRunning || mutations.lifecycle.isPending}
            onClick={() => runLifecycle(paused ? "resume" : "pause")}
          >
            {paused ? t("admin.resume") : t("admin.pause")}
          </Button>
          <div className="inline-flex divide-x divide-[color:var(--aqt-border-2)] overflow-hidden rounded-lg border border-[color:var(--aqt-border-2)]">
            {EXTEND_STEPS.map((seconds) => (
              <Button
                key={seconds}
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-11 rounded-none tabular-nums sm:min-h-8"
                disabled={!canExtend || mutations.extendClock.isPending}
                onClick={() => extend(seconds)}
              >
                {t("admin.addSeconds", { seconds })}
              </Button>
            ))}
          </div>
        </div>
        <div role="group" aria-label={t("admin.pickGroup")} className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 sm:min-h-8"
            disabled={!canExtend || mutations.autopick.isPending}
            onClick={() => setConfirming("autopick")}
          >
            {t("shell.admin.autopickNow")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 text-[color:var(--aqt-rose-text)] hover:text-[color:var(--aqt-rose-text)] sm:min-h-8"
            disabled={lastPick == null || session.status === "cancelled" || mutations.lifecycle.isPending}
            onClick={() => setConfirming("rollback")}
          >
            {lastPick ? t("shell.admin.rollbackPick", { pick: lastPick.overall_no }) : t("admin.rollback")}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:ml-auto">
          <span className="whitespace-nowrap text-body tabular-nums text-[color:var(--aqt-fg-muted)]">
            {t("shell.admin.captainsOnline", { online: captains.online, total: captains.total })}
          </span>
          {/* Feasibility decides whether this draft can still finish; the fix
              lives on the setup page, so a failing chip carries the link. */}
          {feasibility != null && (
            <span
              className="inline-flex items-center gap-1 text-body"
              style={{ color: feasibility.is_feasible ? "var(--aqt-positive)" : "var(--aqt-rose-text)" }}
            >
              {feasibility.is_feasible ? (
                <>
                  <CheckCircle2 className="h-4 w-4" aria-hidden />
                  {t("admin.feasible")}
                </>
              ) : (
                <>
                  <AlertTriangle className="h-4 w-4" aria-hidden />
                  {session.tournament_id != null ? (
                    <Link
                      href={`/admin/tournaments/${session.tournament_id}/teams/draft`}
                      className="rounded-sm underline underline-offset-2 outline-hidden focus-visible:ring-2 focus-visible:ring-[color:var(--aqt-teal)]"
                    >
                      {t("admin.infeasible")}
                    </Link>
                  ) : (
                    t("admin.infeasible")
                  )}
                </>
              )}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 tabular-nums sm:min-h-8"
            aria-expanded={journalOpen}
            aria-controls={journalOpen ? journalId : undefined}
            onClick={() => setJournalOpen((open) => !open)}
          >
            {journalOpen
              ? t("shell.admin.journalHide")
              : journalCount != null
                ? t("shell.admin.journalCount", { count: journalCount })
                : t("shell.admin.journal")}
          </Button>
        </div>
      </div>

      {journalOpen && (
        <DraftJournal
          id={journalId}
          board={board}
          entries={journal.data?.entries}
          ontology={ontology}
          isLoading={journal.isPending}
          isError={journal.isError}
          onRetry={() => void journal.refetch()}
        />
      )}

      <ConfirmDialog
        open={confirming != null}
        onOpenChange={(open) => !open && setConfirming(null)}
        intent={{
          tone: "neutral",
          title: confirming === "rollback" ? t("admin.rollbackTitle") : t("admin.autopickTitle"),
          description: confirming === "rollback" ? t("admin.rollbackDescription") : t("admin.autopickDescription"),
          confirmLabel:
            confirming === "rollback"
              ? lastPick
                ? t("shell.admin.rollbackPick", { pick: lastPick.overall_no })
                : t("admin.rollback")
              : t("shell.admin.autopickNow")
        }}
        onConfirm={() => {
          if (confirming === "rollback") runLifecycle("rollback");
          else autopick();
          setConfirming(null);
        }}
      />
    </div>
  );
}
