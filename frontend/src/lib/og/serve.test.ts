import { afterEach, describe, expect, it, vi } from "vitest";

import { serveCard } from "./base";
import * as read from "./read";

const apiFetch = vi.hoisted(() =>
  vi.fn(async (_path: string, _options: Record<string, unknown>) => Response.json({ results: [], registrations: [] }))
);
vi.mock("@/lib/api/fetch", () => ({ apiFetch }));
vi.mock("@/lib/datetime/server", () => ({ getFormatLocale: async () => "ru" }));
vi.mock("next/og", () => ({ ImageResponse: class {} }));

/** A card that is drawn when told to. */
function slowCard() {
  const { promise, resolve, reject } = Promise.withResolvers<Response>();
  return { draw: vi.fn(() => promise), finish: () => resolve(new Response("card")), fail: () => reject(new Error("broken")) };
}

afterEach(() => apiFetch.mockClear());

describe("serveCard", () => {
  it("draws a card asked for by many once, and answers every one of them", async () => {
    const card = slowCard();
    const answers = Promise.all([1, 2, 3].map(() => serveCard("same", card.draw)));
    card.finish();
    expect(await Promise.all((await answers).map((answer) => answer.text()))).toEqual(["card", "card", "card"]);
    expect(card.draw).toHaveBeenCalledTimes(1);
  });

  it("draws two at a time, and a broken card gives its place back", async () => {
    const cards = Array.from({ length: 4 }, slowCard);
    const answers = cards.map((card, i) => serveCard(`card-${i}`, card.draw).catch(() => null));
    const drawn = (...calls: number[]) =>
      vi.waitFor(() => expect(cards.map((card) => card.draw.mock.calls.length)).toEqual(calls));
    await drawn(1, 1, 0, 0);
    cards[0].fail();
    await drawn(1, 1, 1, 0);
    cards[1].finish();
    await drawn(1, 1, 1, 1);
    cards[2].finish();
    cards[3].finish();
    expect(await answers[0]).toBeNull();
    expect((await answers[3])?.status).toBe(200);
  });

  it("turns away what the queue cannot hold instead of piling it up", async () => {
    const cards = Array.from({ length: 23 }, slowCard);
    const answers = cards.map((card, i) => serveCard(`crowd-${i}`, card.draw));
    expect((await answers[22]).status).toBe(503);
    for (const card of cards) card.finish();
    expect((await answers[21]).status).toBe(200);
  });
});

describe("card reads", () => {
  it("never carry the session of whoever opened the address", async () => {
    const tournament = { id: 1, workspace_id: 2, discipline: "overwatch" } as Parameters<typeof read.readTeams>[0];
    await Promise.all([
      read.readTournament("cup"),
      read.readNewestTournaments(3),
      read.readWorkspace(2),
      read.readTeams(tournament),
      read.readRegistrations(1, 5),
      read.readEncounter(7),
      read.readUser("Name-1"),
      read.readProfile(3, "overwatch", "all"),
      read.finalPlace(3, tournament),
      read.readGame(2, "overwatch"),
      read.readMaps("overwatch")
    ]);
    expect(apiFetch).toHaveBeenCalledTimes(11);
    for (const [path, options] of apiFetch.mock.calls) expect(options, path).toMatchObject({ skipAuth: true, skipWorkspace: true });
  });
});
