// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BalanceEditor } from "@/components/balancer/BalanceEditor";
import ru from "@/i18n/messages/ru.json";
import type { RoleOntology } from "@/lib/roster/ontology";
import { LOL_METADATA, OW_METADATA } from "@/test/discipline-metadata";
import type { InternalBalancePayload, InternalBalancePlayer } from "@/types/balancer-admin.types";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function seat(name: string, role: string): InternalBalancePlayer {
  return {
    uuid: name,
    name,
    assigned_rating: 2000,
    role_discomfort: 0,
    is_captain: false,
    is_flex: false,
    role_preferences: [role],
    all_ratings: { [role]: 2000 },
  };
}

function payloadOf(roster: Record<string, InternalBalancePlayer[]>): InternalBalancePayload {
  return {
    teams: [{ id: 1, name: "Team One", average_mmr: 2000, roster }],
    statistics: {},
    benched_players: [],
  };
}

async function mount(
  payload: InternalBalancePayload,
  ontology: RoleOntology,
  onSelectPlayer?: (playerId: number | null) => void,
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <QueryClientProvider client={new QueryClient()}>
        <BalanceEditor
          value={payload}
          onChange={() => {}}
          divisionGrid={{ tiers: [] }}
          ontology={ontology}
          onSelectPlayer={onSelectPlayer}
        />
      </QueryClientProvider>,
    );
  });
  return container;
}

/** The role glyph of each player row, top to bottom, named by the owner game's dictionary. */
function rowRoles(scope: Element): string[] {
  return [...scope.querySelectorAll("tbody tr td:first-child [role='img']")].map(
    (node) => node.getAttribute("aria-label") ?? "",
  );
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("BalanceEditor", () => {
  it("draws an Overwatch 1-2-2 team in the game's role order, with no open row", async () => {
    const scope = await mount(
      payloadOf({
        support: [seat("Sup One", "support"), seat("Sup Two", "support")],
        damage: [seat("Dps One", "damage"), seat("Dps Two", "damage")],
        tank: [seat("Tank One", "tank")],
        flex: [],
      }),
      OW_METADATA,
    );

    expect(rowRoles(scope)).toEqual(["Tank", "Damage", "Damage", "Support", "Support"]);
    expect(scope.textContent).not.toContain("Drop flex");
  });

  it("draws every player of a League team in its own positions", async () => {
    const names = ["Top Laner", "Jungler", "Mid Laner", "Bot Laner", "Support Main"];
    const scope = await mount(
      payloadOf({
        support: [seat(names[4], "support")],
        bot: [seat(names[3], "bot")],
        mid: [seat(names[2], "mid")],
        jungle: [seat(names[1], "jungle")],
        top: [seat(names[0], "top")],
      }),
      LOL_METADATA,
    );

    for (const name of names) expect(scope.textContent).toContain(name);
    expect(rowRoles(scope)).toEqual(["Top", "Jungle", "Mid", "Bot", "Support"]);
  });

  it("shows a handle's tag only where two players share the name, and no gap between equal teams", async () => {
    const rated = (name: string, rating: number) => ({ ...seat(name, "tank"), assigned_rating: rating });
    const scope = await mount(
      {
        teams: [
          { id: 1, name: "Echo#1111", average_mmr: 0, roster: { tank: [rated("Echo#1111", 1000)], damage: [rated("Mango#5", 1001)], support: [] } },
          { id: 2, name: "Echo#2222", average_mmr: 0, roster: { tank: [rated("Echo#2222", 1001)], damage: [rated("Onyx#6", 1000)], support: [] } },
        ],
        statistics: {},
        benched_players: [],
      },
      OW_METADATA,
    );

    const text = scope.textContent ?? "";
    for (const shown of ["Echo#1111", "Echo#2222", "Mango", "Onyx"]) expect(text).toContain(shown);
    expect(text).not.toMatch(/Mango#5|Onyx#6/);
    // Both average 1000.5: rounded before the subtraction, each read one point above the other.
    expect(text).not.toMatch(/[+−]1(?!\d)/);
  });

  it("opens a player on Enter and lifts them on Space", async () => {
    const onSelectPlayer = vi.fn();
    const payload = payloadOf({ tank: [{ ...seat("Tank One", "tank"), uuid: "7" }], damage: [], support: [] });
    const scope = await mount(payload, OW_METADATA, onSelectPlayer);
    const row = scope.querySelector<HTMLElement>("tr[data-player-id='7']")!;
    const press = (key: string, code = key) =>
      act(async () => {
        row.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }));
      });

    // dnd-kit lifts a row on Enter too by default, which left the keyboard no way to the player.
    await press("Enter");
    expect(onSelectPlayer).toHaveBeenCalledWith(7);
    expect(row.getAttribute("aria-pressed")).not.toBe("true");

    onSelectPlayer.mockClear();
    await press(" ", "Space");
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(onSelectPlayer).not.toHaveBeenCalled();
  });

  it("reads Russian in the ru locale", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const payload: InternalBalancePayload = {
      ...payloadOf({ tank: [seat("Tank One", "tank")], damage: [], support: [] }),
      benched_players: [seat("Bench One", "support")],
    };
    await act(async () => {
      createRoot(container).render(
        <NextIntlClientProvider locale="ru" messages={ru}>
          <QueryClientProvider client={new QueryClient()}>
            <BalanceEditor value={payload} onChange={() => {}} divisionGrid={{ tiers: [] }} ontology={OW_METADATA} />
            <BalanceEditor value={null} onChange={() => {}} divisionGrid={{ tiers: [] }} ontology={OW_METADATA} />
          </QueryClientProvider>
        </NextIntlClientProvider>,
      );
    });

    const text = container.textContent ?? "";
    for (const copy of ["Не влезли в команды", "Сумма:", "Сред.:", "Игрок", "Ранг", "Запустите балансировщик"]) {
      expect(text).toContain(copy);
    }
    for (const copy of ["Didn't fit a team", "Total:", "Avg:", "Player", "Prefs", "Run the balancer"]) {
      expect(text).not.toContain(copy);
    }
  });
});
