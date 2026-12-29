// @vitest-environment happy-dom
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
import { tournamentPredictionsQueryOptions } from "@/lib/tournament/predictions-query";
import { useAuthModalStore } from "@/stores/auth-modal.store";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import type { Tournament, TournamentPredictions } from "@/types/tournament.types";

import { PredictionCard } from "./PredictionCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getPredictions = vi.fn();
const savePrediction = vi.fn();
const getTeams = vi.fn();
const toastError = vi.fn();
const ROSTER = ["Alpha", "Beta", "Gamma", "Delta"].map((name, index) => ({
  id: index + 1,
  name,
  image_url: null
}));

vi.mock("@/services/tournament.service", () => ({
  default: {
    getPredictions: (...args: unknown[]) => getPredictions(...args),
    savePrediction: (...args: unknown[]) => savePrediction(...args)
  }
}));
vi.mock("@/services/team.service", () => ({
  default: {
    getAll: () => getTeams()
  }
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: (...args: unknown[]) => toastError(...args) }
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => {} }) }));

const TOURNAMENT = { id: 88, slug: "anak-cup", workspace_id: 3 } as Tournament;

const OPEN: TournamentPredictions = {
  state: "open",
  places: 3,
  team_ids: [1, 2, 3, 4],
  total: 7,
  mine: null,
  shares: null,
  second: null
};
const PICKS = [
  { place: 1, team_id: 1, points: null },
  { place: 2, team_id: 2, points: null },
  { place: 3, team_id: 3, points: null }
];
const SAVED: TournamentPredictions = {
  ...OPEN,
  total: 8,
  mine: { picks: PICKS, points: null, rank: null, people: null },
  shares: [
    { place: 1, team_id: 1, count: 4 },
    { place: 1, team_id: 4, count: 4 },
    { place: 2, team_id: 2, count: 2 },
    { place: 3, team_id: 3, count: 1 }
  ]
};

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

async function render(predictions: TournamentPredictions, signedIn = true) {
  getPredictions.mockResolvedValue(predictions);
  useAuthProfileStore.setState(
    signedIn
      ? { status: "authenticated", user: { id: 1, username: "me" } as never }
      : { status: "anonymous", user: undefined }
  );
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <PredictionCard tournament={TOURNAMENT} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await settle();
  await settle();
}

async function click(node: Element | undefined) {
  if (!node) throw new Error("nothing to click");
  await act(async () => {
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
}

const button = (name: string) =>
  [...container.querySelectorAll("button")].find((node) => node.textContent === name);
const place = (index: number) => container.querySelectorAll('[role="combobox"]')[index];
const options = () => [...document.querySelectorAll('[role="option"]')];

/** Opens one place's select and reads what it offers. */
async function offered(index: number) {
  await click(place(index));
  return options().map((node) => node.textContent);
}
async function pick(index: number, name: string) {
  await offered(index);
  await click(options().find((node) => node.textContent === name));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  getTeams.mockResolvedValue({ results: ROSTER });
  client = new QueryClient({
    // The app's own handler (`app/providers.tsx`) toasts every mutation that does not opt out.
    mutationCache: new MutationCache({
      onError: (error, _variables, _result, mutation) => {
        if (!mutation.options.meta?.suppressErrorToast) toastError(error.message);
      }
    }),
    defaultOptions: { queries: { retry: false } }
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("PredictionCard", () => {
  it("offers a guest the sign-in, not the form", async () => {
    const open = vi.fn();
    useAuthModalStore.setState({ open });
    await render(OPEN, false);

    expect(place(0)).toBeUndefined();
    await click(button("Sign in to predict"));
    expect(open).toHaveBeenCalledOnce();
  });

  it("waits for the profile instead of asking as a guest", async () => {
    getPredictions.mockResolvedValue(SAVED);
    await render(SAVED);
    getPredictions.mockClear();
    await act(async () => useAuthProfileStore.setState({ status: "idle", user: undefined }));
    client.clear();
    await settle();

    expect(container.textContent).toBe("");
    expect(getPredictions).not.toHaveBeenCalled();
  });

  it("does not read an account's picks as a guest's when the profile read fails", async () => {
    await render(OPEN);
    getPredictions.mockClear();
    await act(async () => useAuthProfileStore.setState({ status: "error", user: undefined }));
    await settle();

    expect(container.textContent).toBe("");
    expect(getPredictions).not.toHaveBeenCalled();
  });

  it("closes the form when the first match started while the save was answering", async () => {
    savePrediction.mockResolvedValue(SAVED);
    await render(SAVED);
    await click(button("Edit"));
    getPredictions.mockResolvedValue({ ...SAVED, state: "closed" });
    await click(button("Save prediction"));
    await settle();

    expect(container.textContent).toContain("My prediction");
    expect(button("Edit")).toBeUndefined();
  });

  it("saves the picks in place order once every place has its own team", async () => {
    savePrediction.mockResolvedValue(SAVED);
    await render(OPEN);
    getPredictions.mockResolvedValue(SAVED);
    expect(container.textContent).toContain("Your nickname and prediction will show");
    expect(container.textContent).not.toContain("picked by");

    await pick(1, "Beta");
    await pick(0, "Alpha");
    expect(button("Save prediction")?.disabled).toBe(true);
    // Neither team is offered for third, and first still shows its own.
    expect(await offered(2)).toEqual(["Delta", "Gamma"]);
    await click(options().find((node) => node.textContent === "Gamma"));
    expect(button("Save prediction")?.disabled).toBe(false);

    await click(button("Save prediction"));
    expect(savePrediction).toHaveBeenCalledWith(88, [1, 2, 3], 1);
    expect(container.textContent).toContain("My prediction");
    expect(container.textContent).toContain("picked by 50%");
  });

  it("lets two teams swap when there are as many teams as places", async () => {
    const two = { ...OPEN, places: 2, team_ids: [1, 2] };
    await render({
      ...two,
      mine: { picks: PICKS.slice(0, 2), points: null, rank: null, people: null },
      shares: []
    });
    await click(button("Edit"));

    await pick(0, "Not chosen");
    await pick(1, "Alpha");
    await pick(0, "Beta");
    await click(button("Save prediction"));
    expect(savePrediction).toHaveBeenCalledWith(88, [2, 1], 1);
  });

  it("asks to finish a prediction that lost a team, and never keeps the lost team", async () => {
    await render({
      ...SAVED,
      mine: { picks: PICKS.slice(0, 2), points: null, rank: null, people: null }
    });

    expect(place(0).textContent).toBe("Alpha");
    expect(button("Save prediction")?.disabled).toBe(true);
    expect(button("Cancel")).toBeUndefined();
  });

  it("says predictions closed on a 409 and shows what the server has now", async () => {
    savePrediction.mockRejectedValue(
      new ApiError(409, [{ msg: "closed", code: "predictions_closed" }])
    );
    await render(SAVED);
    await click(button("Edit"));
    getPredictions.mockResolvedValue({ ...SAVED, state: "closed" });
    await click(button("Save prediction"));
    await settle();

    expect(toastError.mock.calls.map(([message]) => message)).toEqual([
      "Predictions are closed: the first match has started."
    ]);
    expect(button("Save prediction")).toBeUndefined();
    expect(button("Edit")).toBeUndefined();
    expect(container.textContent).toContain("My prediction");
  });

  it("stops offering the form after a 409 even when the refetch fails", async () => {
    savePrediction.mockRejectedValue(
      new ApiError(409, [{ msg: "closed", code: "predictions_closed" }])
    );
    await render(SAVED);
    await click(button("Edit"));
    getPredictions.mockRejectedValue(new Error("down"));
    await click(button("Save prediction"));
    await settle();

    expect(button("Save prediction")).toBeUndefined();
    expect(button("Edit")).toBeUndefined();
    expect(container.textContent).toContain("My prediction");
  });

  it("keeps the saved prediction when a read sent before it answers late", async () => {
    const late = Promise.withResolvers<TournamentPredictions>();
    savePrediction.mockResolvedValue(SAVED);
    await render(OPEN);
    await pick(0, "Alpha");
    await pick(1, "Beta");
    await pick(2, "Gamma");

    getPredictions.mockResolvedValue(SAVED).mockReturnValueOnce(late.promise);
    void client.invalidateQueries({ queryKey: ["tournament", 88] });
    await settle();
    await click(button("Save prediction"));
    await act(async () => late.resolve(OPEN));
    await settle();

    expect(button("Save prediction")).toBeUndefined();
    expect(container.textContent).toContain("My prediction");
  });

  it("never shows one account's prediction or half-made picks to the next viewer", async () => {
    await render(SAVED);
    await click(button("Edit"));
    await pick(0, "Delta");

    getPredictions.mockReturnValue(new Promise(() => {}));
    await act(async () => useAuthProfileStore.setState({ status: "anonymous", user: undefined }));
    expect(container.textContent).toBe("");

    getPredictions.mockResolvedValue(OPEN);
    await act(async () =>
      useAuthProfileStore.setState({
        status: "authenticated",
        user: { id: 2, username: "other" } as never
      })
    );
    await settle();
    expect([0, 1, 2].map((index) => place(index).textContent)).toEqual(
      Array(3).fill("Choose a team")
    );
  });

  it("starts the next account's form over even when its predictions are already cached", async () => {
    await render(OPEN);
    client.setQueryData(tournamentPredictionsQueryOptions(88, "2").queryKey, OPEN);
    await pick(0, "Delta");

    await act(async () =>
      useAuthProfileStore.setState({
        status: "authenticated",
        user: { id: 2, username: "other" } as never
      })
    );
    expect(place(0).textContent).toBe("Choose a team");
  });

  it("asks again for a team the roster lacks and lets it be picked", async () => {
    getTeams.mockResolvedValueOnce({ results: ROSTER.slice(0, 2) });
    await render(OPEN);
    await settle();

    expect(getTeams).toHaveBeenCalledTimes(2);
    expect(await offered(0)).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
    expect(container.textContent).not.toContain("Could not load every team");
  });

  it("says so, with a retry, when a team still has no name", async () => {
    getTeams.mockResolvedValue({ results: ROSTER.slice(0, 2) });
    await render(OPEN);
    await settle();
    expect(getTeams).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Could not load every team's name");

    getTeams.mockResolvedValue({ results: ROSTER });
    await click(container.querySelector('[role="alert"] button') ?? undefined);
    await settle();
    expect(container.textContent).not.toContain("Could not load every team's name");
    expect(await offered(0)).toHaveLength(4);
  });

  it("shows the points of each pick and the place as the server ranked it", async () => {
    await render({
      ...SAVED,
      state: "finished",
      total: 64,
      mine: {
        picks: [
          { place: 1, team_id: 1, points: 5 },
          { place: 2, team_id: 2, points: 1 },
          { place: 3, team_id: 3, points: 0 }
        ],
        points: 6,
        rank: 12,
        people: 70
      }
    });

    expect(container.textContent).toContain("Points6of 10");
    expect(container.textContent).toContain("Place12of 70");
    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      expect.stringContaining("Alpha+5"),
      expect.stringContaining("Beta+1"),
      expect.stringContaining("Gamma0")
    ]);
    expect(button("Edit")).toBeUndefined();
  });

  it("offers the second prediction on the playoff's teams beside the first, and saves it apart", async () => {
    const second = { ...OPEN, state: "open" as const, places: 2, team_ids: [2, 4], total: 0 };
    const both = { ...SAVED, state: "closed" as const, second };
    savePrediction.mockRejectedValue(
      new ApiError(409, [{ msg: "closed", code: "predictions_closed" }])
    );
    await render(both);

    expect(container.textContent).toMatch(/My prediction.*Alpha.*The playoff teams are known/);
    expect(await offered(0)).toEqual(["Beta", "Delta"]);
    await click(options().find((node) => node.textContent === "Delta"));
    await pick(1, "Beta");
    getPredictions.mockRejectedValue(new Error("down"));
    await click(button("Save prediction"));
    await settle();

    expect(savePrediction).toHaveBeenCalledWith(88, [4, 2], 2);
    // Refused: the second form goes, the first prediction stays.
    expect(button("Save prediction")).toBeUndefined();
    expect(container.textContent).toContain("My prediction");
  });

  it("asks for the champion again when the playoff shrank to the places without one", async () => {
    const mine = { picks: PICKS.slice(1), points: null, rank: null, people: null };
    const second = { ...SAVED, places: 2, team_ids: [1, 2], mine };
    await render({ ...SAVED, state: "closed", second });

    expect(button("Save prediction")?.disabled).toBe(true);
    expect(place(1).textContent).toBe("Beta");
  });

  it("sums both predictions into one result", async () => {
    const mine = (points: number[]) => ({
      picks: PICKS.map((pick, index) => ({ ...pick, points: points[index] })),
      points: 7,
      rank: 2,
      people: 9
    });
    const second = {
      ...SAVED,
      state: "finished" as const,
      mine: mine([0, 1, 1])
    };
    const both = { ...SAVED, state: "finished" as const, mine: mine([5, 0, 0]), second };
    await render(both);
    expect(container.textContent?.match(/Points for both predictions7of 14Place2of 9/g)).toHaveLength(1);
    expect(container.querySelectorAll("li")).toHaveLength(6);
  });

  it("shows the result of whoever made only the second prediction", async () => {
    const mine = { picks: PICKS, points: 4, rank: 2, people: 9 };
    await render({
      ...OPEN,
      state: "finished",
      second: { ...SAVED, state: "finished", mine }
    });
    expect(container.textContent).toContain("My second prediction");
    expect(container.textContent).toContain("Points4of 14");
  });

  it.each<TournamentPredictions>([
    { ...OPEN, state: "closed", shares: SAVED.shares },
    { ...OPEN, state: "finished", shares: SAVED.shares },
    { ...OPEN, state: "unavailable", places: 0, team_ids: [], total: 0 }
  ])("draws nothing without an own prediction once it is $state", async (predictions) => {
    await render(predictions);
    expect(container.textContent).toBe("");
  });
});
