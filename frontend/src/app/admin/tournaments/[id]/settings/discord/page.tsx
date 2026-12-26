"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { Switch } from "@/components/ui/switch";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { SaveBar } from "@craazzzyyfoxx/admin-kit/kit/SaveBar";
import { SettingGroup, SettingRow, SettingsGrid } from "@/components/kit/SettingRow";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import adminService from "@/services/admin.service";
import type { Tournament } from "@/types/tournament.types";
import { TournamentDiscordSection } from "../../components/TournamentDiscordSection";
import { TournamentVoiceSection } from "../../components/TournamentVoiceSection";
import { getTournamentWorkspaceQueryKeys } from "@/lib/tournament/workspace-query-keys";
import { SettingsSectionPage } from "../SettingsSection";
import { useTournamentSettingsForm } from "../useTournamentSettingsForm";
import { useUnsavedReporter } from "@/components/kit/SettingsContinuation";

export default function DiscordSettingsPage() {
  return (
    <SettingsSectionPage section="discord">
      {({ tournament, tournamentId, canUpdateTournament }) => (
        <DiscordSettings
          tournamentId={tournamentId}
          tournament={tournament}
          canUpdateTournament={canUpdateTournament}
        />
      )}
    </SettingsSectionPage>
  );
}

function DiscordSettings({
  tournamentId,
  tournament,
  canUpdateTournament
}: Readonly<{
  tournamentId: number;
  tournament: Tournament;
  canUpdateTournament: boolean;
}>) {
  const reportUnsaved = useUnsavedReporter();
  const t = useTranslations("adminTournament.discordSettings");
  const tChannel = useTranslations("adminTournament.discord");
  const channelQuery = useQuery({
    queryKey: getTournamentWorkspaceQueryKeys(tournamentId).discordChannel,
    queryFn: () => adminService.getDiscordChannel(tournamentId)
  });
  // Undefined until the game is known, so the group never flashes for a game whose logs the bot does not read. If the
  // read failed the group stays: the server refuses such a game's channel itself.
  const metadata = useDisciplineMetadata(tournament.workspace_id, tournament.discipline);
  const readsLogs =
    metadata.data?.discipline.capabilities.discord_logs ?? (metadata.isError || undefined);

  const { form, patch, dirty, summary, saving, save, discard, error } = useTournamentSettingsForm(
    tournament,
    tournamentId,
    "discord"
  );

  return (
    <>
      <SettingsGrid>
      <SettingGroup id="notifications" title={t("groups.notifications.title")}>
        <SettingRow
          htmlFor="settings-discord-broadcasts"
          label={t("announcements")}
          hint={t("announcementsDescription")}
        >
          <Switch
            id="settings-discord-broadcasts"
            checked={form.discord_broadcasts_enabled}
            disabled={!canUpdateTournament}
            onCheckedChange={(checked) => patch({ discord_broadcasts_enabled: checked })}
          />
        </SettingRow>
        <SettingRow htmlFor="settings-discord-dms" label={t("messages")} hint={t("messagesDescription")}>
          <Switch
            id="settings-discord-dms"
            checked={form.discord_dms_enabled}
            disabled={!canUpdateTournament}
            onCheckedChange={(checked) => patch({ discord_dms_enabled: checked })}
          />
        </SettingRow>
      </SettingGroup>

      {/* A channel bound before the bot told games apart stays visible: it can be bound to one tournament only,
          so the organiser must be able to free it. */}
      {readsLogs || (readsLogs === false && channelQuery.data) ? (
        <SettingGroup id="match-logs" title={tChannel("title")} immediate>
          {channelQuery.isLoadingError ? (
            <LoadErrorNote
              title={tChannel("loadError")}
              error={channelQuery.error}
              onRetry={() => void channelQuery.refetch()}
            />
          ) : (
            <TournamentDiscordSection
              tournamentId={tournamentId}
              tournament={tournament}
              canUpdateTournament={canUpdateTournament}
              readsLogs={readsLogs}
              discordChannel={channelQuery.data}
              discordChannelLoading={channelQuery.isLoading}
            />
          )}
        </SettingGroup>
      ) : null}

      <TournamentVoiceSection
        tournamentId={tournamentId}
        workspaceId={tournament.workspace_id}
        canUpdateTournament={canUpdateTournament}
      />
      </SettingsGrid>

      <SaveBar onDirtyChange={reportUnsaved} dirty={dirty} summary={summary} error={error} saving={saving} onDiscard={discard} onSave={save} />
    </>
  );
}
