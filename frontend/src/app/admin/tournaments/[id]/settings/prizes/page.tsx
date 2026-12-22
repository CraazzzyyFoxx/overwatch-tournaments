"use client";

import { useTranslations } from "next-intl";

import { SaveBar } from "@craazzzyyfoxx/admin-kit/kit/SaveBar";
import { SettingGroup, SettingsGrid } from "@/components/kit/SettingRow";
import { useUnsavedReporter } from "@/components/kit/SettingsContinuation";
import type { Tournament } from "@/types/tournament.types";
import { PrizePoolFields } from "../../components/PrizePoolFields";
import { TournamentSponsorsTable } from "../../components/TournamentSponsorsTable";
import { SettingsSectionPage } from "../SettingsSection";
import { useTournamentSettingsForm } from "../useTournamentSettingsForm";

export default function PrizesSettingsPage() {
  return (
    <SettingsSectionPage section="prizes">
      {({ tournament, tournamentId, canUpdateTournament }) => (
        <PrizesForm
          tournament={tournament}
          tournamentId={tournamentId}
          disabled={!canUpdateTournament}
        />
      )}
    </SettingsSectionPage>
  );
}

function PrizesForm({
  tournament,
  tournamentId,
  disabled
}: Readonly<{ tournament: Tournament; tournamentId: number; disabled: boolean }>) {
  const reportUnsaved = useUnsavedReporter();
  const t = useTranslations("adminTournament");
  const { form, patch, dirty, summary, saving, save, discard, error } = useTournamentSettingsForm(
    tournament,
    tournamentId,
    "prizes"
  );

  return (
    <>
      <SettingsGrid>
        <SettingGroup id="prize-pool" title={t("prizes.title")} wide>
          <PrizePoolFields
            pool={form.prize_pool}
            disabled={disabled}
            onChange={(prize_pool) => patch({ prize_pool })}
          />
        </SettingGroup>
        <SettingGroup
          id="sponsors"
          title={t("sponsors.title")}
          description={t("sponsors.hint")}
          immediate
          flush
          wide
        >
          <TournamentSponsorsTable
            tournamentId={tournamentId}
            sponsors={tournament.sponsors ?? []}
            disabled={disabled}
          />
        </SettingGroup>
      </SettingsGrid>

      <SaveBar
        onDirtyChange={reportUnsaved}
        dirty={dirty}
        summary={summary}
        error={error}
        saving={saving}
        onDiscard={discard}
        onSave={save}
      />
    </>
  );
}
