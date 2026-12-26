"use client";

import { TournamentParticipantsSkeleton } from "../_components/TournamentSkeletons";
import { TournamentPageState } from "../_components/TournamentPageState";
import { useTournamentQuery } from "@/hooks/useTournamentClientData";
import { RosterParticipantsView } from "./_components/RosterParticipantsView";
import { TournamentParticipantsView } from "./_components/TournamentParticipantsView";
import { showsRosters } from "./participants.model";

/**
 * Resolves the shared tournament overview so the route file stays a one-line
 * delegation, matching every other tournament sub-route. The overview is
 * already primed by the layout, so this is a cache read in practice — the
 * guards below only fire if that layout contract ever changes.
 *
 * Until play starts the participants ARE the registrations; from then on the
 * page shows who plays for which team (`showsRosters`).
 */
export default function TournamentParticipantsPage({ slug }: Readonly<{ slug: string }>) {
  // Keyed by `slug`: shares TournamentClientLayout's overview cache entry.
  const tournamentQuery = useTournamentQuery(slug);

  if (!tournamentQuery.data) {
    if (tournamentQuery.isError) {
      return (
        <TournamentPageState state="initial-error" error={tournamentQuery.error} onRetry={() => void tournamentQuery.refetch()} />
      );
    }
    return <TournamentParticipantsSkeleton />;
  }
  if (showsRosters(tournamentQuery.data)) {
    return <RosterParticipantsView tournament={tournamentQuery.data} />;
  }
  return <TournamentParticipantsView tournament={tournamentQuery.data} />;
}
