"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { EmptyNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { SettingGroup, SettingRow, settingHintId, settingLabelId } from "@/components/kit/SettingRow";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { PageStateCard } from "@/components/ui/page-state-card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { notificationQueryKeys } from "@/lib/notifications/query-keys";
import notificationService from "@/services/notification.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import type {
  NotificationGroup,
  NotificationGroupWorkspace,
  NotificationPreferencesUpdate
} from "@/types/notification.types";

/** Rail order of the participant groups; the labels live in `accountSettings`. */
const GROUPS: readonly NotificationGroup[] = ["tournament", "matches", "team", "favorites", "invites"];

/** One switch per workspace under its group's master switch, inert while the master is off. */
function WorkspaceSwitches({
  idPrefix,
  workspaces,
  disabled,
  onChange
}: Readonly<{
  idPrefix: string;
  workspaces: NotificationGroupWorkspace[];
  disabled: boolean;
  onChange: (change: Record<number, boolean>) => void;
}>) {
  return (
    <ul className="ms-1 space-y-2 border-s border-border/60 ps-4">
      {workspaces.map((workspace) => {
        const id = `${idPrefix}-${workspace.workspace_id}`;
        return (
          <li key={workspace.workspace_id} className="flex min-h-9 items-center justify-between gap-3">
            <Label
              id={settingLabelId(id)}
              htmlFor={id}
              title={workspace.name}
              className="min-w-0 truncate text-caption font-normal leading-normal text-[color:var(--aqt-fg-muted)]"
            >
              {workspace.name}
            </Label>
            <Switch
              id={id}
              checked={workspace.enabled}
              disabled={disabled}
              onCheckedChange={(next) => onChange({ [workspace.workspace_id]: next })}
            />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Which Discord DMs this account still wants, and whether it is told of every
 * registration that opens (`tournament_news`).
 *
 * Other in-app notifications are not switchable and deliberately absent: the inbox
 * is the record of what happened, and a reader who silenced it would simply stop
 * being told. What is switchable is the copy Discord sends, grouped rather than
 * per kind — someone who does not want match pings wants none of them, and
 * twelve switches would be twelve ways to end up half-muted.
 *
 * The `staff` group appears only for someone who is staff somewhere, `platform`
 * only for a superuser. `staff` is the master switch; with two or more
 * workspaces each also gets its own switch underneath, inert while the master
 * is off. `invites` lists its communities even when there is only one: the
 * reader may play in another one tomorrow.
 *
 * No Save button, like the mix panel next door: each switch writes its own
 * group, and the row read back from the server becomes the new state. A failed
 * write leaves the switch where the server still has it.
 */
export default function NotificationsSection() {
  const t = useTranslations("accountSettings");
  const queryClient = useQueryClient();
  const setActiveTab = useAccountSettingsModalStore((state) => state.setActiveTab);
  const isSuperuser = useAuthProfileStore((state) => state.user?.isSuperuser ?? false);

  const preferencesQuery = useQuery({
    queryKey: notificationQueryKeys.preferences(),
    queryFn: () => notificationService.preferences(),
    staleTime: 60_000
  });
  const preferences = preferencesQuery.data;

  const save = useMutation({
    mutationFn: (body: NotificationPreferencesUpdate) => notificationService.updatePreferences(body),
    // Read again rather than taken from the answer: the offer after a star writes the same row, and the later answer
    // may be the older one. Returned, so the switches stay locked until the new state is on screen.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: notificationQueryKeys.preferences() }),
    meta: { errorTitle: t("notifications.saveFailed"), retrySafe: true }
  });

  if (preferencesQuery.isError) {
    return (
      <PageStateCard
        state="error"
        title={t("notifications.loadError")}
        error={preferencesQuery.error}
        onAction={() => void preferencesQuery.refetch()}
      />
    );
  }

  const staffWorkspaces = preferences?.staff_workspaces ?? [];
  const inviteWorkspaces = preferences?.invite_workspaces ?? [];

  const groupRow = (name: NotificationGroup) => (
    <SettingRow
      key={name}
      htmlFor={`dm-${name}`}
      label={t(`notifications.groups.${name}.label`)}
      hint={t(`notifications.groups.${name}.desc`)}
    >
      <Switch
        id={`dm-${name}`}
        aria-describedby={settingHintId(`dm-${name}`)}
        checked={preferences?.discord_dm[name] ?? name !== "favorites"}
        // Never act on a guess: without a loaded row there is no value
        // to invert, and a wrong payload here silently re-enables DMs
        // the reader turned off.
        disabled={!preferences || save.isPending}
        onCheckedChange={(next) => save.mutate({ discord_dm: { [name]: next } })}
      />
    </SettingRow>
  );

  return (
    <div className="space-y-3" aria-busy={preferencesQuery.isLoading}>
      {/* Not an error: the switches keep their meaning, the messages simply
          have nowhere to go until a Discord account is linked — and that is
          one tab away rather than on this one. A dashed note, so it sits
          above the group card rather than inside it. */}
      {preferences && !preferences.discord_linked ? (
        <EmptyNote
          size="sm"
          action={
            <Button variant="link" size="inline" onClick={() => setActiveTab("profile")}>
              {t("notifications.linkDiscordAction")}
            </Button>
          }
        >
          {t("notifications.linkDiscordHint")}
        </EmptyNote>
      ) : null}

      <SettingGroup id="notifications-news" level={4} title={t("notifications.news.title")}>
        <SettingRow
          htmlFor="tournament-news"
          label={t("notifications.news.label")}
          hint={t("notifications.news.desc")}
        >
          <Switch
            id="tournament-news"
            aria-describedby={settingHintId("tournament-news")}
            checked={preferences?.tournament_news ?? false}
            disabled={!preferences || save.isPending}
            onCheckedChange={(next) => save.mutate({ tournament_news: next })}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup
        id="notifications-discord"
        level={4}
        title={t("notifications.discordTitle")}
        description={t("notifications.discordDesc")}
      >
        {preferencesQuery.isLoading
          ? // Shaped like the rows below, so nothing moves when they land.
            GROUPS.map((name) => (
              <div
                key={name}
                aria-hidden
                className="flex items-center justify-between gap-6 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-full max-w-xs" />
                </div>
                <Skeleton className="h-6 w-11 shrink-0 rounded-full" />
              </div>
            ))
          : GROUPS.map((name) =>
              name === "invites" && preferences && inviteWorkspaces.length > 0 ? (
                <div key={name} className="py-3 first:pt-0 last:pb-0">
                  {groupRow(name)}
                  <WorkspaceSwitches
                    idPrefix="dm-invites"
                    workspaces={inviteWorkspaces}
                    disabled={!preferences.discord_dm.invites || save.isPending}
                    onChange={(invite_workspaces) => save.mutate({ invite_workspaces })}
                  />
                </div>
              ) : (
                groupRow(name)
              )
            )}

        {preferences && staffWorkspaces.length > 0 ? (
          <div className="py-3 first:pt-0 last:pb-0">
            {groupRow("staff")}
            {/* One workspace needs no second switch saying the same thing. */}
            {staffWorkspaces.length > 1 ? (
              <WorkspaceSwitches
                idPrefix="dm-staff"
                workspaces={staffWorkspaces}
                disabled={!preferences.discord_dm.staff || save.isPending}
                onChange={(staff_workspaces) => save.mutate({ staff_workspaces })}
              />
            ) : null}
          </div>
        ) : null}

        {preferences && isSuperuser ? groupRow("platform") : null}
      </SettingGroup>

      <p className="text-caption text-pretty text-[color:var(--aqt-fg-dim)]">{t("notifications.footnote")}</p>
    </div>
  );
}
