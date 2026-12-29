// @vitest-environment happy-dom
import { mutationFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import { ApiError } from "@/lib/api/error";
import { WordedError } from "@/lib/worded-error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import type { PickBanGame } from "@/types/tournament.types";

import { MapReportDialog } from "./MapReportDialog";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const reportGame = vi.fn();
vi.mock("@/services/pickBan.service", () => ({
  default: { reportGame: (...args: unknown[]) => reportGame(...args), selectGameMap: vi.fn() }
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { apiError: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), dismissFailures: vi.fn() },
  showFailure: vi.fn()
}));

const REPORT = en.pickBan.room.mapReport;
const HOME = 71;
const AWAY = 72;
const GAME: PickBanGame = {
  id: 901,
  position: 1,
  map_id: 21,
  state: "awaiting_result",
  result_source: null,
  result_version: 1,
  confirmed_at: null,
  results: [],
  claims: []
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderDialog(game: PickBanGame = GAME, locale: "en" | "ru" = "en") {
  const client = new QueryClient({
    mutationCache: new MutationCache(mutationFailures),
    defaultOptions: { mutations: { retry: false } }
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale={locale} messages={locale === "ru" ? ru : en}>
          <MapReportDialog
            encounterId={4242}
            game={game}
            mapName="Summoner's Rift"
            seats={[
              { id: HOME, slot: 1, name: "Bright Wolves" },
              { id: AWAY, slot: 2, name: "Quiet Foxes" }
            ]}
            viewerTeamId={AWAY}
            open
            onOpenChange={() => undefined}
            invalidateKeys={[]}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
}

/** The field a screen reader announces by exactly this name. */
function field(name: string): HTMLInputElement {
  const label = [...document.body.querySelectorAll("label")].find((node) => node.textContent?.trim() === name);
  return document.getElementById(label!.htmlFor) as HTMLInputElement;
}

async function type(name: string, value: string) {
  const input = field(name);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const outcome = () => document.body.querySelector('[aria-live="polite"]')!.textContent;
const submitButton = () =>
  [...document.body.querySelectorAll("button")].find((button) => button.textContent?.trim() === REPORT.submit)!;

async function submitRefusedWith(code: string) {
  reportGame.mockRejectedValue(new ApiError(409, [{ msg: "server text", code }]));
  await renderDialog();
  await type("Quiet Foxes, your team", "1");
  await type("Bright Wolves", "3");
  await act(async () => submitButton().click());
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 0);
    await promise;
  });
}

describe("the score a captain is about to send", () => {
  it("is said in words, by team name and in the order of the fields", async () => {
    await renderDialog(GAME, "ru");
    expect(outcome()).toBe("");

    await type("Quiet Foxes, ваша команда", "1");
    expect(outcome()).toBe("");

    await type("Bright Wolves", "3");
    expect(outcome()).toBe("Победа: Bright Wolves, 1:3");

    await type("Quiet Foxes, ваша команда", "4");
    expect(outcome()).toBe("Победа: Quiet Foxes, 4:3");

    await type("Bright Wolves", "4");
    expect(outcome()).toBe("Ничья, 4:4");

    await type("Bright Wolves", "");
    expect(outcome()).toBe("");
  });

  it("cannot be sent while a field is empty, and goes to the teams the fields name", async () => {
    reportGame.mockResolvedValue({ disputed: false, resolved: false });
    await renderDialog();
    await type("Quiet Foxes, your team", "0");
    expect(submitButton().disabled).toBe(true);

    await type("Bright Wolves", "2");
    await act(async () => submitButton().click());

    expect(reportGame).toHaveBeenCalledExactlyOnceWith(4242, 901, {
      basis_version: 1,
      results: [
        { encounter_team_id: AWAY, score: 0 },
        { encounter_team_id: HOME, score: 2 }
      ]
    });
  });

  it("starts from the captain's own report and says nothing of the opponent's", async () => {
    const claim = (claimant: number, home: number, away: number) => ({
      claimant_team_id: claimant,
      basis_version: 1,
      results: [
        { encounter_team_id: HOME, score: home, placement: null, column_values: {} },
        { encounter_team_id: AWAY, score: away, placement: null, column_values: {} }
      ]
    });
    await renderDialog({ ...GAME, claims: [claim(HOME, 3, 0)] });
    expect([field("Quiet Foxes, your team").value, field("Bright Wolves").value, outcome()]).toEqual(["", "", ""]);

    act(() => root.unmount());
    root = createRoot(container);
    await renderDialog({ ...GAME, state: "disputed", claims: [claim(HOME, 3, 0), claim(AWAY, 1, 2)] });
    expect(outcome()).toBe("Quiet Foxes won, 2:1");
  });
});

describe("a refused map report", () => {
  it("explains that the map's sides are chosen in the room first", async () => {
    await submitRefusedWith("side_pick_required");

    expect(reportGame).toHaveBeenCalledWith(4242, 901, expect.objectContaining({ basis_version: 1 }));
    expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(new WordedError(REPORT.errors.side_pick_required), {
      title: REPORT.failed
    });
  });

  it("leaves a side refusal it has no sentence for to the server's own message", async () => {
    await submitRefusedWith("side_locked");

    expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(expect.any(ApiError), { title: REPORT.failed });
  });
});
