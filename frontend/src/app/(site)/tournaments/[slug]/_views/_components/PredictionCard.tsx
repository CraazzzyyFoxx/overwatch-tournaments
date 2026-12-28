"use client";

import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import FieldShell from "@/components/forms/FieldShell";
import { ProfileStat } from "@/components/profile/atoms";
import TeamName from "@/components/TeamName";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { ApiError } from "@/lib/api/error";
import { getCurrentPathForAuthRedirect } from "@/lib/auth/redirect";
import { useFormatter } from "@/lib/datetime/client";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { tournamentPredictionsQueryOptions } from "@/lib/tournament/predictions-query";
import tournamentService from "@/services/tournament.service";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import type { Team } from "@/types/team.types";
import type { Tournament, TournamentPredictions } from "@/types/tournament.types";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

import {
  usePredictionTeams,
  usePredictionViewer,
  useTournamentPredictions
} from "../../_hooks/useTournamentPredictions";
import { OverviewSection, SectionLink, wideOnly } from "./OverviewCards";
import { PickPoints } from "./PickPoints";

/** One column per place where the card is wide, a stack where it is narrow. */
const PLACES = "grid gap-4 @lg:auto-cols-fr @lg:grid-flow-col";
/** The select's own value for "no team here". */
const NONE = "none";

/**
 * The viewer's podium prediction: made and changed until the first match, then shown against the shares, then with
 * its points. Draws nothing while there is nothing to predict and nothing predicted.
 */
export function PredictionCard({ tournament }: Readonly<{ tournament: Tournament }>) {
  const viewer = usePredictionViewer();
  // Keyed: one account's half-made picks must not wait in the form for the next one.
  return viewer === null ? null : (
    <ViewerPredictionCard key={viewer} tournament={tournament} viewer={viewer} />
  );
}

function ViewerPredictionCard({
  tournament,
  viewer
}: Readonly<{ tournament: Tournament; viewer: string }>) {
  const t = useTranslations("tournamentDetail.predictions");
  const tDetail = useTranslations("tournamentDetail");
  const tCommon = useTranslations("common");
  const { status } = useAuthProfile();
  const openAuthModal = useAuthModalStore((state) => state.open);
  const { data } = useTournamentPredictions(tournament.id);
  const [editing, setEditing] = useState(false);
  const open = data?.state === "open";
  const mine = data?.mine ?? null;
  const shown = data !== undefined && data.state !== "unavailable" && (open || mine !== null);
  const askToSignIn = open && status !== "authenticated";
  const teamsQuery = usePredictionTeams(tournament, data?.team_ids ?? [], shown && !askToSignIn);

  if (!shown) return null;

  const teamsCount = tCommon("teamsCount", { count: data.team_ids.length });

  if (askToSignIn) {
    return (
      <OverviewSection title={t("pickTitle")} subtitle={teamsCount}>
        <Intro places={data.places} />
        <Button
          type="button"
          className="mt-4"
          onClick={() => openAuthModal(getCurrentPathForAuthRedirect(window.location))}
        >
          {t("signIn")}
        </Button>
      </OverviewSection>
    );
  }

  const teamsError = teamsQuery.isError ? (
    <div className="mt-4">
      <LoadErrorNote title={t("teamsError")} error={teamsQuery.error} onRetry={() => void teamsQuery.refetch()} />
    </div>
  ) : null;
  const { teams } = teamsQuery;
  if (!teams) {
    return teamsError ? (
      <OverviewSection title={t(mine === null ? "pickTitle" : "myTitle")}>
        {teamsError}
      </OverviewSection>
    ) : null;
  }

  // A second formation drops the picks of teams that no longer play: what is left is a prediction to finish.
  const complete = mine !== null && mine.picks.length === data.places;
  if (open && (editing || !complete)) {
    return (
      <OverviewSection title={t("pickTitle")} subtitle={teamsCount}>
        <Intro places={data.places} />
        <PickForm
          tournamentId={tournament.id}
          viewer={viewer}
          predictions={data}
          teams={teams}
          onSaved={() => setEditing(false)}
          onCancel={complete ? () => setEditing(false) : undefined}
        />
        {teamsError}
      </OverviewSection>
    );
  }
  if (mine === null) return null;

  return (
    <OverviewSection
      title={t("myTitle")}
      subtitle={mine.rank === null ? wideOnly(t("total", { count: data.total })) : undefined}
      action={
        <SectionLink href={`/tournaments/${tournament.slug}/predictions`}>{t("all")}</SectionLink>
      }
    >
      {mine.points !== null && mine.rank !== null ? (
        <div className="mb-5 grid grid-cols-2 gap-x-6">
          <ProfileStat
            label={t("table.points")}
            value={mine.points}
            sub={t("maxPoints", { places: data.places })}
          />
          <ProfileStat
            label={t("place")}
            value={mine.rank}
            sub={tDetail("common.ofTotal", { total: data.total })}
          />
        </div>
      ) : null}
      <MyPicks predictions={data} picks={mine.picks} teams={teams} />
      {teamsError}
      {open ? (
        <Button type="button" variant="outline" className="mt-4" onClick={() => setEditing(true)}>
          {t("edit")}
        </Button>
      ) : null}
    </OverviewSection>
  );
}

function Intro({ places }: Readonly<{ places: number }>) {
  const t = useTranslations("tournamentDetail.predictions");
  return (
    <p className="max-w-[70ch] text-caption text-[color:var(--aqt-fg-muted)]">
      {t("intro", { places })}
    </p>
  );
}

function PickForm({
  tournamentId,
  viewer,
  predictions,
  teams,
  onSaved,
  onCancel
}: Readonly<{
  tournamentId: number;
  viewer: string;
  predictions: TournamentPredictions;
  teams: ReadonlyMap<number, Team>;
  onSaved: () => void;
  onCancel?: () => void;
}>) {
  const t = useTranslations("tournamentDetail.predictions");
  const tCommon = useTranslations("common");
  const tPlace = useTranslations("kit.ui.place");
  const id = useId();
  const queryClient = useQueryClient();
  const { queryKey } = tournamentPredictionsQueryOptions(tournamentId, viewer);
  const [picked, setPicked] = useState<Record<number, number | null>>(() =>
    Object.fromEntries((predictions.mine?.picks ?? []).map((pick) => [pick.place, pick.team_id]))
  );
  const save = useMutation({
    mutationFn: (teamIds: number[]) => tournamentService.savePrediction(tournamentId, teamIds),
    // Reported below: the global handler would say it a second time.
    meta: { suppressErrorToast: true, errorTitle: t("saveError") },
    onSuccess: async (saved) => {
      // A read sent before the save would put the old prediction back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, saved);
      notify.success(t("saved"));
      onSaved();
      // The first match may have started while the answer travelled.
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        notify.error(t("closedOnSave"));
        // Closed at once, not when the refetch lands: it may fail and leave the form open.
        queryClient.setQueryData(queryKey, (old) => old && { ...old, state: "closed" as const });
      } else notify.apiError(error, { title: t("saveError") });
      void queryClient.invalidateQueries({ queryKey });
    }
  });

  // A team that left the field since it was picked is no pick any more.
  const chosen = Array.from({ length: predictions.places }, (_, index) => {
    const teamId = picked[index + 1];
    return teamId != null && predictions.team_ids.includes(teamId) ? teamId : null;
  });
  const teamIds = chosen.filter((teamId) => teamId !== null);
  const options = predictions.team_ids
    .flatMap((teamId) => teams.get(teamId) ?? [])
    .sort((left, right) => left.name.localeCompare(right.name));

  return (
    <form
      className="@container mt-4 grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(teamIds);
      }}
    >
      <div className={PLACES}>
        {chosen.map((teamId, index) => {
          const place = index + 1;
          return (
            <FieldShell
              key={place}
              id={`${id}-${place}`}
              label={tPlace("place", { place })}
              className="min-w-0"
            >
              {(control) => (
                <Select
                  value={teamId === null ? "" : String(teamId)}
                  onValueChange={(value) =>
                    setPicked({ ...picked, [place]: value === NONE ? null : Number(value) })
                  }
                  disabled={save.isPending}
                >
                  <SelectTrigger {...control} className="w-full min-w-0">
                    <SelectValue placeholder={t("choose")} />
                  </SelectTrigger>
                  <SelectContent>
                    {/* With as many teams as places every other select is empty: freeing this one lets two swap. */}
                    {teamId === null ? null : (
                      <>
                        <SelectItem value={NONE}>{t("none")}</SelectItem>
                        <SelectSeparator />
                      </>
                    )}
                    {options
                      .filter((team) => team.id === teamId || !teamIds.includes(team.id))
                      .map((team) => (
                        <SelectItem key={team.id} value={String(team.id)}>
                          {team.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              )}
            </FieldShell>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <Button type="submit" disabled={save.isPending || teamIds.length < predictions.places}>
          {save.isPending ? <Spinner /> : null}
          {t("save")}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={save.isPending}>
            {tCommon("cancel")}
          </Button>
        ) : null}
        {predictions.mine === null ? (
          <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("nameNotice")}</p>
        ) : null}
      </div>
    </form>
  );
}

function MyPicks({
  predictions,
  picks,
  teams
}: Readonly<{
  predictions: TournamentPredictions;
  picks: NonNullable<TournamentPredictions["mine"]>["picks"];
  teams: ReadonlyMap<number, Team>;
}>) {
  const t = useTranslations("tournamentDetail.predictions");
  const tPlace = useTranslations("kit.ui.place");
  const format = useFormatter();
  return (
    <div className="@container">
      <ol className={PLACES}>
        {picks.map((pick) => {
          const share = predictions.shares?.find(
            (row) => row.place === pick.place && row.team_id === pick.team_id
          );
          return (
            <li
              key={pick.place}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5"
            >
              <Eyebrow className="col-span-2">{tPlace("place", { place: pick.place })}</Eyebrow>
              <TeamName
                team={teams.get(pick.team_id)}
                className="text-ui"
                nameClassName="font-semibold"
              />
              {pick.points === null ? null : (
                <PickPoints points={pick.points} className="text-ui" />
              )}
              {share && predictions.total > 0 ? (
                <span className="aqt-tnum col-span-2 text-label text-[color:var(--aqt-fg-dim)]">
                  {t("share", {
                    share: format.number(share.count / predictions.total, {
                      style: "percent",
                      maximumFractionDigits: 0
                    })
                  })}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
