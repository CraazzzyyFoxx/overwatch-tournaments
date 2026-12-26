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
const api = vi.hoisted(() => ({ getMatchQuality: vi.fn(), getAnomalyFeedback: vi.fn() }));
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

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.getAnomalyFeedback.mockReset().mockResolvedValue([]);
  api.getMatchQuality.mockReset().mockResolvedValue([
    {
      encounter_id: 501,
      algorithm_id: 3,
      competitiveness: 10,
      predictability: 20,
      skill_balance: 30,
      quality_score: 40,
      anomaly_flags: [{ player_id: 42, kind: "smurf", score: 0.7, reasons: [] }]
    }
  ]);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("shows a reader the scores alone and does not ask for the reviews", async () => {
  await render(["analytics.read"]);

  expect(container.textContent).not.toContain("Flagged player");
  expect(container.querySelector("h3")?.textContent).toBe(messages.analytics.glossary.match_quality.label);
  expect(api.getAnomalyFeedback).not.toHaveBeenCalled();
});

it("shows a reviewer the flags with their verdict buttons", async () => {
  await render(["analytics.read", "analytics.update"]);

  expect(container.textContent).toContain("Flagged player");
  expect(container.querySelector(`button[aria-label="${messages.analytics.matchQuality.confirm}"]`)).not.toBeNull();
  expect(api.getAnomalyFeedback).toHaveBeenCalledWith(1);
});
