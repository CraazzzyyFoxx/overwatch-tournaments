"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, ClipboardCheck, Lock, Play, RotateCcw, Undo2, Users, type LucideIcon } from "lucide-react";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";
import type { Tone } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { useFlowPath } from "@/hooks/useFlowPath";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { ApiError } from "@/lib/api/error";
import { nodesOfKind } from "@/lib/tournament/flow-nodes";
import { NODE_TRANSITIONS } from "@/lib/tournament/lifecycle";
import { cn } from "@/lib/utils";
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
 * `compact` is for a header that shares one line with other tools: from 1600px the same group without the node's name
 * (its words come back on a very wide screen), below it one button with the status, its moves in a menu.
 */
export function FlowNodeControls({
  tournament,
  node,
  canUpdate,
  compact = false
}: Readonly<{ tournament: Tournament; node?: TournamentFlowNode; canUpdate: boolean; compact?: boolean }>) {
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
    <div className={cn("flex items-center gap-2", compact ? "shrink-0" : "flex-wrap")}>
      {nodes.map((current) => {
        const kind = current.kind as ControlledKind;
        const moves = canUpdate ? (NODE_TRANSITIONS[kind][current.status] ?? []) : [];
        const menu =
          compact && moves.length > 0 ? (
            <DropdownMenu key={`${current.id}-menu`}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-[1600px]:hidden"
                  disabled={moving === current.id}
                  title={label(current)}
                  aria-label={`${label(current)}: ${t(`status.${current.status as ControlledStatus}`)}`}
                >
                  <StatusDot tone={STATUS_TONE[current.status] ?? "neutral"} />
                  {t(`status.${current.status as ControlledStatus}`)}
                  <ChevronDown aria-hidden className="opacity-60" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {moves.map((target) => {
                  const move = MOVES[`${kind}.${current.status}>${target}`];
                  const Icon = MOVE_ICON[move];
                  return (
                    <DropdownMenuItem key={target} onSelect={() => request(current, target as FlowNodeStatus, move)}>
                      <Icon aria-hidden className="size-4" />
                      {t(move)}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null;
        const group = (
          <div
            key={current.id}
            role="group"
            aria-label={label(current)}
            className={cn(
              "inline-flex h-8 items-center rounded-lg border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-overlay-2)] pl-3 pr-0.5 text-caption",
              menu && "max-[1600px]:hidden"
            )}
          >
            <span className={cn("mr-2.5 text-muted-foreground", compact && "max-[2560px]:hidden")}>{label(current)}</span>
            <span className="inline-flex items-center gap-1.5 pr-2.5 font-medium text-foreground">
              <StatusDot tone={STATUS_TONE[current.status] ?? "neutral"} />
              {t(`status.${current.status as ControlledStatus}`)}
            </span>
            {moves.length > 0 ? <span aria-hidden className="mr-0.5 h-4 w-px bg-[color:var(--aqt-border-2)]" /> : null}
            {moves.map((target, index) => {
              const move = MOVES[`${kind}.${current.status}>${target}`];
              const Icon = MOVE_ICON[move];
              // The last move is the way forward; a step back beside it is its icon while the header is short of room.
              const isAside = compact && index < moves.length - 1;
              return (
                <Button
                  key={target}
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 rounded-md px-2.5 [&_svg]:size-3.5"
                  disabled={moving === current.id}
                  title={isAside ? t(move) : undefined}
                  onClick={() => request(current, target as FlowNodeStatus, move)}
                >
                  <Icon aria-hidden />
                  <span className={isAside ? "max-[2560px]:sr-only" : undefined}>{t(move)}</span>
                </Button>
              );
            })}
          </div>
        );
        return menu ? [group, menu] : group;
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
