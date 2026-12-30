// @vitest-environment happy-dom
//
// The player card cites impact only when the viewer has a real v2 score: without one the impact figure, its bar and
// every "why" line that refers to impact are absent. The low-rank estimate is a chance with two answers, apart from the
// watch flag.
import fs from "node:fs";
import path from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import { OW_METADATA } from "@/test/discipline-metadata";
import type { TournamentAnalytics } from "@/types/analytics.types";
import type { PlayerVM } from "@/disciplines/overwatch/analytics/useAnalyticsViewModel";

import PlayerDetail from "./PlayerDetail";

vi.mock("@/components/DivisionIcon", () => ({ default: () => null }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ hasPermission: () => false }) }));
const api = vi.hoisted(() => ({ submitAnomalyFeedback: vi.fn(), patchPlayerShift: vi.fn() }));
vi.mock("@/services/analytics.service", () => ({ default: api }));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface Capture {
  input_old_wire: { analytics: { body: TournamentAnalytics } };
}
const FIXTURE = path.join(__dirname, "..", "..", "..", "__fixtures__", "pre-move", "analytics.tournament.linear.json");
// A frozen analytics-service response, never edited: its body is the wire type.
const CAPTURE = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as Capture;
const CAPTURED = CAPTURE.input_old_wire.analytics.body.teams[0].players[0];
// The capture predates `display`: with no game override a roster row is shown under its own name.
const BASE = { ...CAPTURED, display: { name: CAPTURED.name, tag: null, canonical: CAPTURED.name, snapshot: null } };

const WHY = messages.analytics.community.why;
/** The fixed text of a `why` message up to its first placeholder. */
const lead = (message: string) => message.split("{")[0];

let root: Root | null = null;
let container: HTMLElement;

function render(
  direction: PlayerVM["predicted_direction"],
  impact: number | null,
  anomalies: PlayerVM["anomalies"] = []
) {
  const player: PlayerVM = { ...BASE, predicted_direction: direction, anomalies, impact, precision: impact === null ? null : 0.4 };
  act(() => {
    root = createRoot(container);
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <QueryClientProvider client={new QueryClient()}>
          <PlayerDetail player={player} teamName="Alpha" ontology={OW_METADATA} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  return container.textContent ?? "";
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

describe("PlayerDetail low-rank estimate", () => {
  const { raise, right, raiseNote } = messages.analytics.underrated;
  const ESTIMATE = { player_id: BASE.id, kind: "underrated", score: 0.32, reasons: ["low_rank"] };
  const button = (text: string) => [...container.querySelectorAll("button")].find((one) => one.textContent === text);

  it("shows the chance with its reasons, and an answer touches no rank or shift", async () => {
    api.submitAnomalyFeedback.mockResolvedValue({});
    const text = render("flat", null, [ESTIMATE]);

    expect(text).toContain("32%");
    expect(text).toContain(messages.analytics.anomalyReason.low_rank);
    // A chance has no "signal strength", and the forecast keeps its own explanation.
    expect(text).not.toContain(lead(WHY.flagSignal));
    expect(button(raise)).toBeDefined();
    await act(async () => button(right)?.click());

    expect(api.submitAnomalyFeedback).toHaveBeenCalledExactlyOnceWith({
      tournament_id: BASE.tournament_id,
      player_id: BASE.id,
      kind: "underrated",
      verdict: "dismissed"
    });
    expect(api.patchPlayerShift).not.toHaveBeenCalled();
  });

  it("says that the rank has not changed once it is to be raised", () => {
    expect(render("flat", null, [{ ...ESTIMATE, verdict: "confirmed" }])).toContain(raiseNote);
    expect(button(raise)?.getAttribute("aria-pressed")).toBe("true");
    expect(button(right)?.getAttribute("aria-pressed")).toBe("false");
  });

  it("does not hide a flag of another kind", () => {
    const text = render("flat", null, [ESTIMATE, { player_id: BASE.id, kind: "throw", score: 2.5, reasons: [] }]);

    expect(text).toContain("32%");
    expect(text).toContain(messages.analytics.glossary.throw.label);
    expect(text).toContain(lead(WHY.flagSignal));
  });

  it("asks nothing without an estimate", () => {
    render("flat", null);

    expect(button(raise)).toBeUndefined();
    expect(button(right)).toBeUndefined();
  });
});

describe("PlayerDetail impact copy", () => {
  it("says nothing about impact on a climb or drop without a v2 score", () => {
    const climb = render("promote", null);
    expect(climb).not.toContain(lead(WHY.climbImpact));
    expect(climb).toContain(lead(WHY.climbConfidence));
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
    expect(climb).not.toContain("precision");
    act(() => root?.unmount());

    const drop = render("demote", null);
    expect(drop).not.toContain(lead(WHY.dropImpact));
    expect(drop).toContain(lead(WHY.dropConsistent));
  });

  it("cites impact when the viewer's v2 score is in the matching bucket", () => {
    expect(render("promote", 85)).toContain(lead(WHY.climbImpact));
    expect(container.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(container.textContent).toContain("precision 40%");
    act(() => root?.unmount());

    expect(render("demote", 20)).toContain(lead(WHY.dropImpact));
  });

  it("compares the strength with the role that was played, never with the registered role and division", () => {
    const text = render("promote", 85);
    expect(text).toContain(messages.analytics.community.player.percentileVs);
    // Registered role and division are the player's identity: said once, in the header, and in the predicted move.
    const strength = container.querySelector('[role="progressbar"]')?.closest("section")?.textContent ?? "";
    expect(strength).not.toMatch(/Div|Damage/i);
    for (const line of [WHY.climbImpact, WHY.dropImpact, messages.analytics.community.player.percentileVs]) {
      expect(line).not.toContain("{");
    }
  });

  it("never claims an impact the score contradicts", () => {
    const climb = render("promote", 20);
    expect(climb).not.toContain(lead(WHY.climbImpact));
    expect(climb).toContain(lead(WHY.climbConfidence));
    act(() => root?.unmount());

    const drop = render("demote", 85);
    expect(drop).not.toContain(lead(WHY.dropImpact));
    expect(drop).toContain(lead(WHY.dropConsistent));
  });
});
