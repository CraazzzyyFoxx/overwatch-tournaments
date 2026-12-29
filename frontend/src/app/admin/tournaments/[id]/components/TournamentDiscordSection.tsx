"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Hash, MoreHorizontal } from "lucide-react";

import { CopyButton } from "@craazzzyyfoxx/admin-kit/kit/Clipboard";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import { StatusPill } from "@/components/kit/StatusPill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { DiscordChannelSelect } from "@/components/discord/DiscordChannelSelect";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { hasUnsavedChanges } from "@/lib/form-change";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import adminService from "@/services/admin.service";
import type { DiscordChannelInput, DiscordChannelRead } from "@/types/admin.types";
import type { Tournament } from "@/types/tournament.types";
import { FFA_STAGE_TYPES } from "@/lib/bracket/projection";
import { reachedAtLeast } from "@/lib/tournament/lifecycle";
import { getTournamentWorkspaceQueryKeys } from "@/lib/tournament/workspace-query-keys";
import { EmptyNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";

const EMPTY_CHANNEL_FORM: DiscordChannelInput = {
  channel_id: "",
  channel_name: "",
  is_active: true
};

interface TournamentDiscordSectionProps {
  tournamentId: number;
  tournament: Tournament;
  canUpdateTournament: boolean;
  /** Whether the bot reads this game's logs; if not, a bound channel can only be removed. */
  readsLogs: boolean;
  discordChannel: DiscordChannelRead | null | undefined;
  discordChannelLoading: boolean;
}

/**
 * The tournament's Discord match-log channel.
 *
 * Was the lower half of one "Integrations" card that also held Challonge; the
 * two are separate settings sections now, because they answer different
 * questions and each one's failure mode is its own. Discord state used to be
 * rendered five times on Overview alone (tile, header icon, header badge, a
 * "Status" detail field and a health row) — Overview shows read-only state,
 * configuration lives here.
 *
 * Every button carries `type="button"`: the section sits next to a settings
 * form, and an unlabelled button submits whatever form it lands in.
 */
export function TournamentDiscordSection({
  tournamentId,
  tournament,
  canUpdateTournament,
  readsLogs,
  discordChannel,
  discordChannelLoading
}: Readonly<TournamentDiscordSectionProps>) {
  const t = useTranslations("adminTournament.discord");
  const tx = useTranslations("adminTournament.discordExtra");
  const tChecklist = useTranslations("adminTournaments.checklist");
  const queryClient = useQueryClient();
  const describeError = useDescribeError();
  const queryKeys = getTournamentWorkspaceQueryKeys(tournamentId);
  // Lobbies produce no logs; the backend's `log_channel_set` leaves such a tournament out too.
  const onlyLobbies =
    tournament.stages.length > 0 &&
    tournament.stages.every((stage) => FFA_STAGE_TYPES.includes(stage.stage_type));
  // The overview's checklist asks whether there is a channel.
  const refreshChannel = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.discordChannel }),
      queryClient.invalidateQueries({ queryKey: queryKeys.readiness })
    ]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [form, setForm] = useState<DiscordChannelInput>(EMPTY_CHANNEL_FORM);
  // Baseline the dialog opened with. Without it the discard prompt fired on
  // every close, including one where nothing had been typed.
  const [openedWith, setOpenedWith] = useState<DiscordChannelInput>(EMPTY_CHANNEL_FORM);
  const [channelMissing, setChannelMissing] = useState(false);

  const saveMutation = useMutation({
    // The dialog says it.
    meta: { suppressErrorToast: true },
    mutationFn: (data: DiscordChannelInput) => adminService.setDiscordChannel(tournamentId, data),
    onSuccess: async () => {
      await refreshChannel();
      setDialogOpen(false);
      notify.success(tx("saved"));
    }
  });

  const deleteMutation = useMutation({
    meta: { errorTitle: tx("removeError") },
    mutationFn: () => adminService.deleteDiscordChannel(tournamentId),
    onSuccess: async () => {
      await refreshChannel();
      setDeleteOpen(false);
      notify.success(tx("removed"));
    }
  });

  const backfillMutation = useMutation({
    meta: { errorTitle: tx("backfillError") },
    mutationFn: () => adminService.backfillDiscordChannel(tournamentId),
    onSuccess: () => {
      notify.success(tx("backfillStarted"));
    }
  });

  const openDialog = () => {
    const next: DiscordChannelInput = {
      channel_id: discordChannel?.channel_id ?? "",
      channel_name: discordChannel?.channel_name ?? "",
      is_active: discordChannel?.is_active ?? true
    };
    setForm(next);
    setOpenedWith(next);
    setChannelMissing(false);
    saveMutation.reset();
    setDialogOpen(true);
  };

  return (
    <>
      {discordChannelLoading ? (
        <Skeleton className="h-12 w-full" />
      ) : discordChannel ? (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground">
            <Hash aria-hidden className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">
                {discordChannel.channel_name ? `#${discordChannel.channel_name}` : tx("unnamed")}
              </span>
              {readsLogs ? (
                <StatusPill tone={discordChannel.is_active ? "success" : "warning"}>
                  {discordChannel.is_active ? tx("monitoring") : tx("paused")}
                </StatusPill>
              ) : null}
            </div>
            <div className="flex items-center gap-0.5 text-xs text-muted-foreground">
              <span className="font-mono">{discordChannel.channel_id}</span>
              <CopyButton value={discordChannel.channel_id} />
            </div>
          </div>
          {canUpdateTournament && !readsLogs ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setDeleteOpen(true)}>
              {t("remove")}
            </Button>
          ) : null}
          {canUpdateTournament && readsLogs ? (
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={openDialog}>
                {tx("editChannel")}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-8"
                    aria-label={tx("moreActions")}
                    title={tx("moreActions")}
                  >
                    <MoreHorizontal aria-hidden className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    title={tx("backfillTitle")}
                    disabled={backfillMutation.isPending}
                    onSelect={() => backfillMutation.mutate()}
                  >
                    {backfillMutation.isPending ? tx("importing") : tx("importHistory")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
                    {t("remove")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : null}
          {readsLogs ? null : (
            <p className="w-full max-w-prose text-sm text-muted-foreground">{tx("notRead")}</p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {onlyLobbies || reachedAtLeast(tournament.status, "completed") ? (
            <EmptyNote size="sm">{t("empty")}</EmptyNote>
          ) : (
            <Alert tone="warning">
              <AlertDescription>{tChecklist("logChannelMissing")}</AlertDescription>
            </Alert>
          )}
          {canUpdateTournament ? (
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={openDialog}>
              {tx("addChannel")}
            </Button>
          ) : null}
        </div>
      )}

      <EntityFormDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) saveMutation.reset();
        }}
        title={t("title")}
        description={t("setDescription", { name: tournament.name })}
        onSubmit={(event) => {
          event.preventDefault();
          if (!form.channel_id) {
            setChannelMissing(true);
            return;
          }
          saveMutation.mutate(form);
        }}
        isSubmitting={saveMutation.isPending}
        errorMessage={saveMutation.isError ? describeError(saveMutation.error).message : undefined}
        isDirty={hasUnsavedChanges(form, openedWith)}
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="discord-channel-id">{t("channel")}</Label>
            <DiscordChannelSelect
              id="discord-channel-id"
              workspaceId={tournament.workspace_id}
              value={form.channel_id}
              onChange={(channelId) => {
                setChannelMissing(false);
                setForm((current) => ({ ...current, channel_id: channelId }));
              }}
              onChannelNameSelected={(channelName) =>
                setForm((current) => ({ ...current, channel_name: channelName }))
              }
            />
            {channelMissing ? (
              <p className="text-xs font-medium text-destructive" role="alert">
                {t("pickChannel")}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("channelHint")}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="discord-channel-name">{t("displayName")}</Label>
            <Input
              id="discord-channel-name"
              value={form.channel_name ?? ""}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  channel_name: event.target.value || null
                }))
              }
              placeholder={tx("displayNamePlaceholder")}
            />
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id="discord-is-active"
              checked={form.is_active}
              onCheckedChange={(checked) =>
                setForm((current) => ({ ...current, is_active: Boolean(checked) }))
              }
            />
            <Label htmlFor="discord-is-active">{t("monitor")}</Label>
          </div>
        </div>
      </EntityFormDialog>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onConfirm={() => deleteMutation.mutate()}
        pending={deleteMutation.isPending}
        intent={{
          title: t("removeTitle"),
          description: readsLogs ? t("removeDescription") : tx("removeNotReadDescription"),
          confirmLabel: deleteMutation.isPending ? tx("deleting") : tx("delete"),
          tone: "danger"
        }}
      />
    </>
  );
}
