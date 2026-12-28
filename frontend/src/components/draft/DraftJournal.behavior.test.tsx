// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";

import { DEADLOCK_METADATA, OW_METADATA } from "@/test/discipline-metadata";
import type { DraftBoard, DraftJournalEntry, DraftPick } from "@/types/draft.types";

import { DraftJournal } from "./DraftJournal";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Message keys, not copy: the assertions are about which facts an entry carries.
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
      { has: () => false }
    )
}));
vi.mock("@/lib/datetime/client", () => ({
  useFormatter: () => ({ dateTime: (value: Date) => value.toISOString() })
}));

const player = (id: number, name: string) => ({
  id,
  identity: { provider: "battlenet", handle: `${name}#1` },
  display: { name, tag: "#1", canonical: null, snapshot: null },
  primary_role: null,
  secondary_roles: [],
  role_ranks: {},
  effective_rank: null
});

const board = {
  session: { roster_shape: { slots: { support: 2 }, has_role_slots: true } },
  teams: [
    { id: 1, name: "Rocket#21" },
    { id: 2, name: "Comet#22" }
  ],
  players: [player(7, "Ana"), player(8, "Kiriko")],
  picks: [
    { overall_no: 3, round_no: 1 },
    { overall_no: 4, round_no: 1 }
  ] as DraftPick[]
} as unknown as DraftBoard;

function entry(id: number, action: DraftJournalEntry["action"], extra: Partial<DraftJournalEntry> = {}): DraftJournalEntry {
  return {
    id,
    created_at: `2026-10-21T10:00:${String(id).padStart(2, "0")}Z`,
    action,
    actor_auth_user_id: 1,
    actor_name: "host",
    reason: null,
    pick_no: 3,
    team_id: 1,
    player_id: 7,
    role: { dimension: "player_role", role: "support" },
    seconds: null,
    ...extra
  };
}

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function open(entries: DraftJournalEntry[], ontology = OW_METADATA) {
  const onOpenChange = vi.fn();
  const onOpenProfile = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <DraftJournal
          open
          onOpenChange={onOpenChange}
          board={board}
          entries={entries}
          ontology={ontology}
          divisionGrid={{ tiers: [] }}
          isLoading={false}
          error={null}
          onRetry={() => {}}
          onOpenProfile={onOpenProfile}
        />
      </QueryClientProvider>
    )
  );
  const log = () => document.querySelector("[role='log']")?.textContent ?? "";
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent?.startsWith(label));
  return { log, button, onOpenChange, onOpenProfile };
}

describe("DraftJournal", () => {
  test("a one-role game's entries name the pick and the player, never the role", async () => {
    const role = { dimension: "agent", role: "agent" };
    const { log } = await open(
      [entry(2, "player_role_added", { role }), entry(1, "pick_made", { role })],
      DEADLOCK_METADATA
    );

    expect(log()).toContain("Ana");
    expect(log()).toContain("Rocket");
    expect(log()).toContain("roleAddedPlain");
    expect(log()).not.toContain("Agent");
  });

  test("an override names the role, whom it replaced and why", async () => {
    const { log } = await open([
      entry(2, "pick_overridden", { player_id: 8, reason: "Captain asked" }),
      entry(1, "pick_made")
    ]);

    expect(log()).toContain("Support");
    expect(log()).toContain('instead:{"player":"Ana"}');
    expect(log()).toContain("Captain asked");
  });

  test("the organizer's own entries can be read without the picks", async () => {
    const { log, button } = await open([
      entry(3, "paused", { player_id: null, role: null }),
      entry(2, "pick_overridden", { player_id: 8 }),
      entry(1, "pick_made", { pick_no: 4, team_id: 2, actor_name: "comet" })
    ]);

    await act(async () => button("filter.organizer")?.click());

    expect(log()).toContain("event.paused");
    expect(log()).toContain("Kiriko");
    expect(log()).not.toContain("Comet");
  });

  test("a name leaves the journal for the player's card", async () => {
    const { button, onOpenChange, onOpenProfile } = await open([entry(1, "pick_made")]);

    await act(async () => button("Ana")?.click());

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onOpenProfile).toHaveBeenCalledWith(7);
  });
});
