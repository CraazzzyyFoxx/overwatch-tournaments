// @vitest-environment happy-dom
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import { formatterFor } from "@/lib/datetime/formatter";
import { OW_METADATA } from "@/test/discipline-metadata";
import type { User, UserProfile } from "@/types/user.types";

import UserHeader from "./UserHeader";

const reads = vi.hoisted(() => ({
  metadata: [] as unknown[][],
  card: null as { role: string | null; roleColor: string | null; form: string[] } | null,
  encounters: [] as unknown[]
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace?: "common.roles") => createTranslator({ locale: "en", messages, namespace })
}));
vi.mock("@/lib/datetime/server", () => ({ getFormatter: async () => formatterFor("en", "UTC") }));
vi.mock("@/services/discipline.service", () => ({
  default: {
    metadata: async (axis: unknown, code: string) => {
      reads.metadata.push([axis, code]);
      return WORKSPACE_METADATA;
    }
  }
}));
vi.mock("@/services/user.service", () => ({
  default: {
    getUserEncounters: async () => ({ results: reads.encounters, total: reads.encounters.length }),
    getUserTournament: async () => null
  }
}));
vi.mock("@/app/(site)/users/components/header/ProfileToolbar", () => ({
  default: ({ card }: { card: { role: string | null; roleColor: string | null; form: string[] } }) => {
    reads.card = card;
    return null;
  }
}));
vi.mock("@/components/DivisionIcon", () => ({ default: () => null }));
vi.mock("next/image", () => ({ default: () => null }));

const WORKSPACE_ID = 7;
const damage = OW_METADATA.roles[1];
/** The viewed workspace runs a Hitscan sub-role under Damage; the global ontology has no children. */
const WORKSPACE_METADATA = {
  ...OW_METADATA,
  workspace_id: WORKSPACE_ID,
  roles: [
    ...OW_METADATA.roles,
    { ...damage, id: 21, code: "damage_hitscan", name: "Hitscan", parent_id: damage.id, workspace_id: WORKSPACE_ID, attrs: {} }
  ]
};

it("names and tints a workspace sub-role from the viewed workspace's ontology", async () => {
  const profile = {
    roles: [
      {
        role: { dimension: "player_role", role: "damage_hitscan", parent: "damage" },
        tournaments: 3,
        division: 5,
        division_grid_version: null,
        maps: 10,
        maps_won: 6
      }
    ],
    tournaments: [],
    maps_total: 0,
    maps_won: 0,
    tournaments_count: 3,
    tournaments_won: 0,
    avg_placement: null,
    avg_playoff_placement: null,
    most_played_character: null
  } as unknown as UserProfile;
  const user = { id: 1, name: "Player#1234", avatar_url: null, social_accounts: [] } as unknown as User;

  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages}>
      {await UserHeader({ profile, user, scope: "workspace", discipline: "overwatch", axis: WORKSPACE_ID })}
    </NextIntlClientProvider>
  );

  expect(reads.metadata).toEqual([[WORKSPACE_ID, "overwatch"]]);
  expect(reads.card?.role).toBe("Hitscan");
  // A sub-role without its own colour wears its parent's.
  expect(reads.card?.roleColor).toBe(damage.attrs.color);
});

it("leads the accounts with the game's own handle on a single-game profile only", async () => {
  const profile = {
    roles: [],
    tournaments: [],
    maps_total: 0,
    maps_won: 0,
    tournaments_count: 0,
    tournaments_won: 0,
    avg_placement: null,
    avg_playoff_placement: null,
    most_played_character: null
  } as unknown as UserProfile;
  const account = (id: number, username: string, flags: { is_primary: boolean; is_verified: boolean }) => ({
    id,
    user_id: 1,
    provider: "battlenet",
    username,
    display_name: null,
    url: null,
    ...flags
  });
  const user = {
    id: 1,
    name: "Canon#1234",
    avatar_url: null,
    social_accounts: [
      account(1, "Primary#1111", { is_primary: true, is_verified: false }),
      account(2, "InGame#9999", { is_primary: false, is_verified: true })
    ]
  } as unknown as User;
  const accounts = async (discipline: string | null) => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={messages}>
        {await UserHeader({ profile, user, scope: "workspace", discipline, axis: WORKSPACE_ID })}
      </NextIntlClientProvider>
    );
    const page = new DOMParser().parseFromString(html, "text/html");
    return [...page.querySelectorAll("li")].map((item) => item.textContent);
  };

  // The verified account is the one the game's pages name the person by.
  expect(await accounts("overwatch")).toEqual(["InGame#9999", "Primary#1111"]);
  expect(await accounts(null)).toEqual(["Primary#1111", "InGame#9999"]);
});

it("builds the form from played series with a known own side, oldest first", async () => {
  const series = (status: string, userTeamId: number | null, scores: [number, number]) => ({
    status,
    user_team_id: userTeamId,
    teams: scores.map((score, index) => ({ id: index + 1, slot: index + 1, team_id: index + 1, score, players: [] }))
  });
  // Newest first and the unplayed last, as the server sends them.
  reads.encounters = [
    series("completed", 1, [1, 1]),
    series("completed", null, [0, 2]),
    series("completed", 1, [0, 2]),
    series("completed", 2, [0, 2]),
    series("open", 1, [0, 0])
  ];
  const profile = {
    roles: [],
    tournaments: [],
    maps_total: 0,
    maps_won: 0,
    tournaments_count: 0,
    tournaments_won: 0,
    avg_placement: null,
    avg_playoff_placement: null,
    most_played_character: null
  } as unknown as UserProfile;
  const user = { id: 1, name: "Player#1234", avatar_url: null, social_accounts: [] } as unknown as User;

  await UserHeader({ profile, user, scope: "workspace", discipline: null, axis: WORKSPACE_ID }).then((node) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={messages}>
        {node}
      </NextIntlClientProvider>
    )
  );

  expect(reads.card?.form).toEqual(["w", "l", "d"]);
});
