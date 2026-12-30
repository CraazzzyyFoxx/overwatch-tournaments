// @vitest-environment happy-dom
//
// The match-quality card: its scores are for whoever may read the v2 model, its flags and their reviews only for a
// viewer who may update analytics.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";

import MatchQualityCard from "./MatchQualityCard";

const viewer = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ hasPermission: (permission: string) => viewer.permissions.includes(permission) })
}));
const api = vi.hoisted(() => ({ getMatchQuality: vi.fn(), submitAnomalyFeedback: vi.fn() }));
vi.mock("@/services/analytics.service", () => ({ default: api }));
vi.mock("@/services/encounter.service", () => ({ default: { getAll: async () => ({ results: [] }) } }));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

async function render(permissions: string[]) {
  viewer.permissions = permissions;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <MatchQualityCard tournamentId={1} playerNames={new Map([[42, "Flagged player"]])} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await vi.waitFor(() => act(async () => expect(container.textContent).toContain("Encounter #501")));
}

/** The one encounter of the tournament, its flagged player answered with `verdict`. */
const quality = (verdict: string | null) => [
  {
    encounter_id: 501,
    algorithm_id: 3,
    competitiveness: 10,
    predictability: 20,
    skill_balance: 30,
    quality_score: 40,
    anomaly_flags: [{ player_id: 42, kind: "throw", score: 0.7, reasons: [], verdict }]
  }
];

const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.submitAnomalyFeedback.mockReset().mockResolvedValue({});
  api.getMatchQuality.mockReset().mockResolvedValue(quality(null));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("shows a reader the scores alone", async () => {
  await render(["analytics.read"]);

  expect(container.textContent).not.toContain("Flagged player");
  expect(container.querySelector("h3")?.textContent).toBe(messages.analytics.glossary.match_quality.label);
});

it("lets a reviewer confirm a flag and shows the saved verdict", async () => {
  await render(["analytics.read", "analytics.update"]);

  expect(container.textContent).toContain("Flagged player");
  // A throw's score is a magnitude, not a chance.
  expect(container.textContent).not.toContain("70%");
  const { confirm } = messages.analytics.matchQuality;
  expect(button(confirm)?.getAttribute("aria-pressed")).toBe("false");

  api.getMatchQuality.mockResolvedValue(quality("confirmed"));
  await act(async () => button(confirm)?.click());

  expect(api.submitAnomalyFeedback).toHaveBeenCalledWith({
    tournament_id: 1,
    player_id: 42,
    kind: "throw",
    verdict: "confirmed"
  });
  await vi.waitFor(() => act(async () => expect(button(confirm)?.getAttribute("aria-pressed")).toBe("true")));
});
