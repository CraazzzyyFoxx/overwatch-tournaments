"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { SettingGroup, SettingRow } from "@/components/kit/SettingRow";
import {
  useScopedSettingsForm,
  type ScopedSettingsForm
} from "@/components/kit/useScopedSettingsForm";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { PageStateCard } from "@/components/ui/page-state-card";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DiscordChannelSelect } from "@/components/discord/DiscordChannelSelect";
import { notificationQueryKeys } from "@/lib/notifications/query-keys";
import notificationService from "@/services/notification.service";
import type {
  NotificationWorkspaceConfig
} from "@/types/notification.types";
import type { Workspace } from "@/types/workspace.types";
import { announcementFailure } from "./errors";
import { GameChannelsRow, sameChannels } from "./GameChannelsRow";

/**
 * Human names for the kinds the server offers. The list itself comes from the
 * server (`broadcastable_kinds`), so a kind added there appears here without a
 * release: unnamed, but never missing.
 */
const KIND_MESSAGE_KEYS: Record<
  string,
  | "registrationOpened"
  | "checkInOpened"
  | "encounterScheduled"
  | "predictionsOpened"
  | "tournamentFinished"
> = {
  "registration.opened": "registrationOpened",
  "check_in.opened": "checkInOpened",
  "encounter.scheduled": "encounterScheduled",
  "predictions.opened": "predictionsOpened",
  "tournament.finished": "tournamentFinished"
};

type AnnouncementFields = Pick<
  NotificationWorkspaceConfig,
  "discord_channel_id" | "discord_channels" | "locale" | "broadcast_kinds"
>;

/** The fields that differ from the stored config; their count is the save bar's summary. */
function announcementDiff(
  form: AnnouncementFields,
  base: AnnouncementFields
): Partial<AnnouncementFields> {
  const diff: Partial<AnnouncementFields> = {};
  if (form.discord_channel_id !== base.discord_channel_id) {
    diff.discord_channel_id = form.discord_channel_id;
  }
  if (!sameChannels(form.discord_channels, base.discord_channels)) {
    diff.discord_channels = form.discord_channels;
  }
  if (form.locale !== base.locale) diff.locale = form.locale;
  const kindsChanged =
    form.broadcast_kinds.length !== base.broadcast_kinds.length ||
    form.broadcast_kinds.some((kind) => !base.broadcast_kinds.includes(kind));
  if (kindsChanged) diff.broadcast_kinds = form.broadcast_kinds;
  return diff;
}

/** The announcement draft the Discord section's `SaveBar` saves, plus its read. */
export interface AnnouncementsForm
  extends ScopedSettingsForm<AnnouncementFields, Partial<AnnouncementFields>> {
  query: UseQueryResult<NotificationWorkspaceConfig>;
  /** Why the last save was refused, in the organiser's words. */
  error: string | null;
}

/**
 * Draft of where tournament events are announced, which of them, and in what
 * language; saved through the Discord section's one `SaveBar`.
 *
 * The RPC takes the whole form, so a save sends the whole draft, not the
 * diff; only an unedited map of game channels stays out, and the server keeps
 * its own. A refusal is kept as `error`, because a guild unlinked since the
 * page loaded and Discord being down are different fixes.
 */
export function useAnnouncementsForm(
  workspaceId: number | null,
  enabled: boolean
): AnnouncementsForm {
  const t = useTranslations("adminWorkspace.workspaceSettings.discord");
  const queryClient = useQueryClient();
  const describeError = useDescribeError();
  const [error, setError] = useState<string | null>(null);
  const query = useQuery({
    queryKey: notificationQueryKeys.workspaceConfig(workspaceId ?? 0),
    queryFn: () => notificationService.workspaceConfig(workspaceId as number),
    enabled: enabled && workspaceId !== null
  });
  const config = query.data;
  const baseline = useMemo<AnnouncementFields | null>(
    () =>
      config
        ? {
            discord_channel_id: config.discord_channel_id,
            discord_channels: config.discord_channels,
            locale: config.locale,
            broadcast_kinds: config.broadcast_kinds
          }
        : null,
    [config]
  );

  const form = useScopedSettingsForm({
    baseline,
    toPayload: announcementDiff,
    submit: async (diff, values) => {
      try {
        const saved = await notificationService.updateWorkspaceConfig(workspaceId as number, {
          ...values,
          discord_channels: diff.discord_channels
        });
        setError(null);
        queryClient.setQueryData(notificationQueryKeys.workspaceConfig(workspaceId as number), saved);
      } catch (cause) {
        setError(announcementFailure(cause, t, describeError));
        throw cause;
      }
    }
  });

  // The form drops its own error once the draft changes or is discarded; these words go with it.
  return { ...form, query, error: form.error && error };
}

export function AnnouncementsCard({
  workspace,
  announcements
}: Readonly<{
  workspace: Pick<Workspace, "id" | "disciplines_enabled">;
  announcements: AnnouncementsForm;
}>) {
  const t = useTranslations("adminWorkspace.workspaceSettings.discord");
  const contentT = useTranslations("adminWorkspace.content.fields");
  const { query, form: values, patch, saving, error } = announcements;
  const kinds = query.data?.broadcastable_kinds ?? [];

  if (query.isError) {
    return (
      <PageStateCard
        state="error"
        title={t("announcementLoadError")}
        error={query.error}
        onAction={() => void query.refetch()}
      />
    );
  }

  return (
    <SettingGroup id="announcements" title={t("announcements")}>
      {!values ? (
        <div aria-busy="true" className="flex flex-col gap-4 py-2">
          <span className="sr-only">{t("announcementLoading")}</span>
          {[0, 1, 2].map((row) => (
            <div key={row} className="grid gap-2 @xl:grid-cols-2 @xl:gap-6">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <SettingRow label={t("channel")} hint={t("channelHint")}>
            <div className="w-full md:max-w-sm">
              <DiscordChannelSelect
                workspaceId={workspace.id}
                // The picker has no null: "" is its no-channel value.
                value={values.discord_channel_id ?? ""}
                onChange={(next) => patch({ discord_channel_id: next === "" ? null : next })}
                disabled={saving}
                ariaLabel={t("announcementChannelAria")}
                placeholder={t("noChannel")}
                noneLabel={t("noChannel")}
              />
            </div>
          </SettingRow>

          <GameChannelsRow
            workspace={workspace}
            channels={values.discord_channels}
            onChange={(next) => patch({ discord_channels: next })}
            disabled={saving}
            pickerLabel={(game) => t("announcementGameChannelAria", { game })}
          />

          {/* A list of choices reads down from its label, not as a column
              pushed to the far edge of the card. */}
          <SettingRow label={t("events")} hint={t("eventsHint")} stacked>
            <div className="flex flex-col gap-2">
              {kinds.map((kind) => {
                const id = `broadcast-${kind}`;
                const checked = values.broadcast_kinds.includes(kind);
                return (
                  <div key={kind} className="flex items-center gap-2">
                    <Checkbox
                      id={id}
                      checked={checked}
                      disabled={saving}
                      onCheckedChange={(next) =>
                        patch({
                          broadcast_kinds:
                            next === true
                              ? [...values.broadcast_kinds, kind]
                              : values.broadcast_kinds.filter((entry) => entry !== kind)
                        })
                      }
                    />
                    <Label htmlFor={id} className="text-sm font-normal">
                      {KIND_MESSAGE_KEYS[kind] ? contentT(KIND_MESSAGE_KEYS[kind]) : kind}
                    </Label>
                  </div>
                );
              })}
            </div>
          </SettingRow>

          <SettingRow label={t("language")} hint={t("languageHint")}>
            <ToggleGroup
              variant="pill"
              size="sm"
              value={values.locale}
              onValueChange={(next) => patch({ locale: next as "ru" | "en" })}
              aria-label={t("language")}
            >
              <ToggleGroupItem value="ru" disabled={saving}>
                {t("russian")}
              </ToggleGroupItem>
              <ToggleGroupItem value="en" disabled={saving}>
                {t("english")}
              </ToggleGroupItem>
            </ToggleGroup>
          </SettingRow>
        </>
      )}

      {error ? (
        <p role="alert" className="max-w-prose pt-4 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
    </SettingGroup>
  );
}
