// @vitest-environment happy-dom
//
// The dossier's way to the tournament's list of MVPs: decided by the tournament, never by whether THIS player has a
// place, a roster or an average (an individual Swiss row has none of them).
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { UserTournamentEntry } from "@/types/user.types";

import TournamentDossier from "./TournamentDossier";

vi.mock("@/hooks/useDisciplineMetadata", () => ({ useDisciplineMetadata: () => ({ data: undefined }) }));
vi.mock("@/components/TournamentTeamCard", () => ({ TournamentTeamTable: () => null }));
vi.mock("@/components/profile/ProfileWidget", () => ({ default: () => null }));
vi.mock("@/components/DivisionIcon", () => ({ default: () => null }));

const linked = (over: Partial<UserTournamentEntry>) => {
  const tournament = {
    id: 72,
    name: "Cup",
    workspace_id: 1,
    discipline: "overwatch",
    team: null,
    team_id: null,
    placement: null,
    count_teams: 8,
    won: 1,
    lost: 0,
    draw: 0,
    maps_won: 2,
    maps_lost: 0,
    closeness: null,
    role: null,
    division: null,
    players: [],
    encounters: [],
    ...over
  } as unknown as UserTournamentEntry;
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <TournamentDossier tournament={tournament} selfUserId={1} />
    </NextIntlClientProvider>
  ).includes('href="/tournaments/72/stats#mvp"');
};

it("links to the list of MVPs of a finished tournament with statistics and of no other", () => {
  expect(linked({ is_finished: true, has_player_stats: true })).toBe(true);
  expect(linked({ is_finished: true, has_player_stats: false })).toBe(false);
  expect(linked({ is_finished: false, has_player_stats: true, placement: 3 })).toBe(false);
});
