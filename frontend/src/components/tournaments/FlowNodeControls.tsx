"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
  Check,
  ChevronDown,
  ClipboardCheck,
  Lock,
  Play,
  RotateCcw,
  Undo2,
  Users,
  type LucideIcon
} from "lucide-react";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";
import type { Tone } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { useFlowPath } from "@/hooks/useFlowPath";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { ApiError } from "@/lib/api/error";
import { nodesOfKind } from "@/lib/tournament/flow-nodes";
import { NODE_TRANSITIONS } from "@/lib/tournament/lifecycle";
import { invalidateTournamentWorkspace } from "@/lib/tournament/workspace-query-keys";
import adminService from "@/services/admin.service";
import type { FlowNodeStatus, TournamentFlowNode } from "@/types/flow.types";
import type { Tournament } from "@/types/tournament.types";

type ControlledKind = "registration" | "formation";
type ControlledStatus = "draft" | "open" | "check_in" | "closed" | "forming" | "completed";
type Move = "open" | "checkIn" | "close" | "reopen" | "startForming" | "backToDraft" | "complete";

/** What a button calls each `from>to` step of a registration or formation node, keyed by `NODE_TRANSITIONS`. */
const MOVES: Record<string, Move> = {
  "registration.draft>open": "open",
  "registration.open>check_in": "checkIn",
  "registration.open>closed": "close",
  "registration.check_in>closed": "close",
  "registration.closed>open": "reopen",
  "formation.draft>forming": "startForming",
  "formation.forming>draft": "backToDraft",
  "formation.forming>completed": "complete",
  "formation.completed>forming": "reopen"
};

/** The moves with side effects beyond the node itself (announcements, frozen teams, ended check-in) ask first. */
const CONFIRMED: Partial<Record<Move, true>> = { open: true, checkIn: true, close: true, reopen: true, complete: true };
const WARNING: Partial<Record<Move, true>> = { close: true, complete: true };

const MOVE_ICON: Record<Move, LucideIcon> = {
  open: Play,
  checkIn: ClipboardCheck,
  close: Lock,
  reopen: RotateCcw,
  startForming: Users,
  backToDraft: Undo2,
  complete: Check
};

const STATUS_TONE: Record<string, Tone> = {
  draft: "neutral",
  open: "success",
  check_in: "info",
  closed: "neutral",
  forming: "info",
  completed: "success"
};

/**
 * Where an admin moves the registration and formation nodes (a stage moves from the Bracket tab): each node's label,
 * status and one button per move `NODE_TRANSITIONS` allows from there, every one a `POST /admin/flow-nodes/{id}/transition`.
 * A node is named by its own name only when the tournament has several of its kind; a lone default node reads as its kind.
 * Moves that announce, freeze or end something go through a confirmation. `node` limits it to that one node, for a screen
 * that embeds it (the hub header, the formation tools). Without `canUpdate` (`tournament.update`) only the status shows.
 * A move is offered whenever `NODE_TRANSITIONS` allows it; the server decides (a reopen after a downstream start answers
 * 409 `downstream_started`, reported as its translated message).
 *
 * `variant="menu"` is for a bar with no room for the buttons (the balancer's top bar): one button per node says its
 * status and holds the moves; `hint` is the line over them, what a move still waits for.
 */
export function FlowNodeControls({
  tournament,
  node,
  canUpdate,
  variant = "inline",
  hint
}: Readonly<{
  tournament: Tournament;
  node?: TournamentFlowNode;
  canUpdate: boolean;
  variant?: "inline" | "menu";
  hint?: string;
}>) {
  const t = useTranslations("common.flowNode");
  const queryClient = useQueryClient();
  const flowPath = useFlowPath(tournament.id);
  const [moving, setMoving] = useState<number | null>(null);
  const [asking, setAsking] = useState<{ node: TournamentFlowNode; target: FlowNodeStatus; move: Move } | null>(null);

  const mutation = useMutation({
    mutationFn: ({ nodeId, status }: { nodeId: number; status: FlowNodeStatus }) =>
      adminService.transitionNode(nodeId, status),
    onMutate: ({ nodeId }) => setMoving(nodeId),
    onSettled: () => {
      setMoving(null);
      setAsking(null);
    },
    onSuccess: () => invalidateTournamentWorkspace(queryClient, tournament.id),
    // Toasted here: the global toast cannot list the moves to make first.
    meta: {
      suppressErrorToast: true,
      errorTitle: t("error"),
      errorRow: ({ nodeId }: { nodeId: number }) => nodeId
    },
    onError: (error, { nodeId, status }) => {
      // A refusal names one blocked step; the plan lists every move it waits on, in order.
      const refused = error instanceof ApiError && error.status === 409;
      notify.apiError(error, {
        title: t("error"),
        row: nodeId,
        description: (refused && flowPath.prerequisites(nodeId, status)) || undefined
      });
    }
  });

  const nodes = (
    node ? [node] : [...nodesOfKind(tournament, "registration"), ...nodesOfKind(tournament, "formation")]
  ).filter((current) => current.kind === "registration" || current.kind === "formation");
  if (nodes.length === 0) return null;

  const label = (current: TournamentFlowNode) =>
    nodesOfKind(tournament, current.kind as ControlledKind).length > 1
      ? current.name
      : t(`kind.${current.kind as ControlledKind}`);
  const request = (current: TournamentFlowNode, target: FlowNodeStatus, move: Move) =>
    CONFIRMED[move]
      ? setAsking({ node: current, target, move })
      : mutation.mutate({ nodeId: current.id, status: target });

  return (
    <div className="flex flex-wrap items-center gap-2">
      {nodes.map((current) => {
        const kind = current.kind as ControlledKind;
        const moves = canUpdate ? (NODE_TRANSITIONS[kind][current.status] ?? []) : [];
        const status = t(`status.${current.status as ControlledStatus}`);
        if (variant === "menu" && moves.length > 0) {
          return (
            <DropdownMenu key={current.id}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="group/trigger"
                  disabled={moving === current.id}
                  aria-label={`${label(current)}: ${status}`}
                >
                  <StatusDot tone={STATUS_TONE[current.status] ?? "neutral"} />
                  {status}
                  <ChevronDown aria-hidden className={triggerChevronClass} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuLabel>{label(current)}</DropdownMenuLabel>
                {hint ? <p className="px-2 pb-2 text-caption text-muted-foreground">{hint}</p> : null}
                {moves.map((target) => {
                  const move = MOVES[`${kind}.${current.status}>${target}`];
                  const Icon = MOVE_ICON[move];
                  return (
                    <DropdownMenuItem key={target} onSelect={() => request(current, target as FlowNodeStatus, move)}>
                      <Icon aria-hidden />
                      {t(move)}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          );
        }
        return (
          <div
            key={current.id}
            role="group"
            aria-label={label(current)}
            className="inline-flex h-8 items-center rounded-lg border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-overlay-2)] pl-3 pr-0.5 text-caption"
          >
            <span className="text-muted-foreground">{label(current)}</span>
            <span className="ml-2.5 inline-flex items-center gap-1.5 pr-2.5 font-medium text-foreground">
              <StatusDot tone={STATUS_TONE[current.status] ?? "neutral"} />
              {status}
            </span>
            {moves.length > 0 ? <span aria-hidden className="mr-0.5 h-4 w-px bg-[color:var(--aqt-border-2)]" /> : null}
            {moves.map((target) => {
              const move = MOVES[`${kind}.${current.status}>${target}`];
              const Icon = MOVE_ICON[move];
              return (
                <Button
                  key={target}
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 rounded-md px-2.5 [&_svg]:size-3.5"
                  disabled={moving === current.id}
                  onClick={() => request(current, target as FlowNodeStatus, move)}
                >
                  <Icon aria-hidden />
                  {t(move)}
                </Button>
              );
            })}
          </div>
        );
      })}

      {asking ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          intent={{
            title: t(`confirm.${asking.move as "open"}.title`, { name: label(asking.node) }),
            description: t(`confirm.${asking.move as "open"}.description`, { name: label(asking.node) }),
            confirmLabel: t(asking.move),
            tone: WARNING[asking.move] ? "warning" : "neutral"
          }}
          pending={mutation.isPending}
          onConfirm={() => mutation.mutate({ nodeId: asking.node.id, status: asking.target })}
        />
      ) : null}
    </div>
  );
}
