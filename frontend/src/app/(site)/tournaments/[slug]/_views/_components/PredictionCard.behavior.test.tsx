// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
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
const toastError = vi.fn();

vi.mock("@/services/tournament.service", () => ({
  default: {
    getPredictions: (...args: unknown[]) => getPredictions(...args),
    savePrediction: (...args: unknown[]) => savePrediction(...args)
  }
}));
vi.mock("@/services/team.service", () => ({
  default: {
    getAll: async () => ({
      results: ["Alpha", "Beta", "Gamma", "Delta"].map((name, index) => ({
        id: index + 1,
        name,
        image_url: null
      }))
    })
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
  shares: null
};
const PICKS = [
  { place: 1, team_id: 1, points: null },
  { place: 2, team_id: 2, points: null },
  { place: 3, team_id: 3, points: null }
];
const SAVED: TournamentPredictions = {
  ...OPEN,
  total: 8,
  mine: { picks: PICKS, points: null, rank: null },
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
      ? { status: "authenticated", user: { username: "me" } as never }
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
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

  it("saves the picks in place order once every place has its own team", async () => {
    savePrediction.mockResolvedValue(SAVED);
    await render(OPEN);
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
    expect(savePrediction).toHaveBeenCalledWith(88, [1, 2, 3]);
    expect(container.textContent).toContain("My prediction");
    expect(container.textContent).toContain("picked by 50%");
  });

  it("lets two teams swap when there are as many teams as places", async () => {
    const two = { ...OPEN, places: 2, team_ids: [1, 2] };
    await render({
      ...two,
      mine: { picks: PICKS.slice(0, 2), points: null, rank: null },
      shares: []
    });
    await click(button("Edit"));

    await pick(0, "Not chosen");
    await pick(1, "Alpha");
    await pick(0, "Beta");
    await click(button("Save prediction"));
    expect(savePrediction).toHaveBeenCalledWith(88, [2, 1]);
  });

  it("asks to finish a prediction that lost a team, and never keeps the lost team", async () => {
    await render({ ...SAVED, mine: { picks: PICKS.slice(0, 2), points: null, rank: null } });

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

    expect(toastError.mock.calls[0][0]).toBe(
      "Predictions are closed: the first match has started."
    );
    expect(button("Save prediction")).toBeUndefined();
    expect(button("Edit")).toBeUndefined();
    expect(container.textContent).toContain("My prediction");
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
        rank: 12
      }
    });

    expect(container.textContent).toContain("Points6of 10");
    expect(container.textContent).toContain("Place12of 64");
    expect([...container.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      expect.stringContaining("Alpha+5"),
      expect.stringContaining("Beta+1"),
      expect.stringContaining("Gamma0")
    ]);
    expect(button("Edit")).toBeUndefined();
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
