// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { CastBanner } from "@/types/cast.types";

import { useCastBanner, type CastPlate } from "./useCastBanner";
import type { ReceivedCastState } from "./useCastState";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({ heroes: vi.fn() }));
vi.mock("@/services/tournament.service", () => ({
  default: { getPublicOverview: async () => ({ discipline: "overwatch" }) }
}));
vi.mock("@/services/catalog.service", () => ({ default: { list: api.heroes } }));

/** This computer's clock; the server's is three minutes ahead of it. */
const START = Date.parse("2026-01-01T12:00:00Z");
const server = (seconds: number) => new Date(START + 180_000 + seconds * 1000).toISOString();
const state = (banner: Partial<CastBanner> = {}, seenAt = 0) =>
  ({
    tournament_id: 72,
    banner: {
      id: 1,
      title: "CryZz",
      detail: null,
      kills: null,
      seconds: null,
      team_id: 11,
      character_id: 7,
      until: server(8),
      ...banner
    },
    server_time: server(seenAt),
    receivedAt: START + seenAt * 1000
  }) as ReceivedCastState;

let client: QueryClient;
let root: Root;
let plate: CastPlate | null;
function Probe({ state: current }: Readonly<{ state: ReceivedCastState }>) {
  const shown = useCastBanner(current);
  return <output ref={() => void (plate = shown)} />;
}
const show = (current: ReceivedCastState, locale: "ru" | "en" = "ru") =>
  act(async () => {
    root.render(
      <NextIntlClientProvider locale={locale} messages={locale === "ru" ? ru : en} timeZone="UTC">
        <QueryClientProvider client={client}>
          <Probe state={current} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
    await vi.advanceTimersByTimeAsync(0);
  });
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  api.heroes.mockReset().mockResolvedValue({ results: [] });
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  vi.useRealTimers();
});

it("goes when the server's time is out, whatever this computer's clock says, and does not come back", async () => {
  await show(state());
  expect(plate?.until).toBe(START + 8000);
  await pass(7900);
  expect(plate?.title).toBe("CryZz");
  await pass(200);
  expect(plate).toBeNull();
  await show(state({}, 9));
  expect(plate).toBeNull();
  await show(state({ id: 2, until: server(19) }, 9));
  expect(plate?.id).toBe(2);
});

it("is gone the moment a page that was hidden is shown", async () => {
  await show(state());
  // Hidden: the clock went on, the page's timers did not.
  vi.setSystemTime(START + 8001);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(plate).toBeNull();
});

it("is not shown by a page opened after its time", async () => {
  vi.setSystemTime(START + 3_600_000);
  await show(state({}, 3600));
  expect(plate).toBeNull();
});

it("tells a kill streak in the language of the scene", async () => {
  const told = async (kills: number, seconds: number, locale?: "en") => {
    await show(state({ kills, seconds }), locale);
    return plate?.detail;
  };
  expect(await told(3, 7.5)).toBe("3 убийства за 7,5 секунды");
  expect(await told(5, 21)).toBe("5 убийств за 21 секунду");
  expect(await told(4, 3.04)).toBe("4 убийства за 3 секунды");
  expect(await told(3, 0)).toBe("3 убийства за 0,1 секунды");
  expect(await told(3, 7.5, "en")).toBe("3 kills in 7.5 seconds");
});

it("does not wait for the portrait, and takes it when it comes", async () => {
  let answer = (_: unknown) => {};
  api.heroes.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await show(state());
  await pass(10);
  expect(plate).toMatchObject({ title: "CryZz", heroUrl: null });
  await act(async () => {
    answer({ results: [{ id: 7, image_path: "https://cdn.example/anran.png" }] });
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(plate).toMatchObject({ id: 1, heroUrl: "https://cdn.example/anran.png" });
});
