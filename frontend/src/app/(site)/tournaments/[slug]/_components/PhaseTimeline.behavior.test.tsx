// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";

import { PhaseTimeline, type PhaseTimelineProps } from "./PhaseTimeline";

const NOW = Date.parse("2026-12-20T09:00:00Z");
const { schedule } = en.tournamentDetail.publicPages;

function node(id: number, kind: string, status: string, rows: [phase: string, start: string, end?: string][] = []) {
  return {
    id,
    kind,
    name: `Node ${id}`,
    status,
    config: {},
    stage_id: null,
    // The server leaves an empty end out.
    schedule: rows.map(([phase, starts_at, ends_at]) => ({ phase, starts_at, ...(ends_at && { ends_at }) }))
  };
}

/** The right side of each step. */
function times(
  nodes: ReturnType<typeof node>[],
  { stageRound, locale = "en" }: Pick<PhaseTimelineProps, "stageRound"> & { locale?: "en" | "ru" } = {}
): (string | null)[] {
  const tournament = {
    flow_nodes: nodes,
    stages: [],
    auto_transitions_enabled: true
  } as unknown as PhaseTimelineProps["tournament"];
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : ru} timeZone="Europe/Moscow">
      <PhaseTimeline tournament={tournament} stageRound={stageRound} now={NOW} />
    </NextIntlClientProvider>
  );
  return [...root.querySelectorAll("li")].map((step) => step.querySelector(".aqt-tnum")?.textContent ?? null);
}

describe("PhaseTimeline", () => {
  it("says what is known of a stage without a time: nothing when played, on, not announced", () => {
    expect(times([node(1, "stage", "completed"), node(2, "stage", "live"), node(3, "stage", "draft")])).toEqual([
      "",
      schedule.live,
      schedule.notAnnounced
    ]);
  });

  it("shows a played stage's round in place of its start, on that stage only", () => {
    const start: [string, string] = ["start", "2026-12-20T08:00:00Z"];

    expect(
      times([node(1, "stage", "live", [start]), node(2, "stage", "live", [start])], {
        stageRound: { nodeId: 1, name: "round 1 of 5" }
      })
    ).toEqual(["on, round 1 of 5", schedule.live]);
  });

  it("prints both ends of a window that closes on the viewer's same day, else the start alone", () => {
    const windows = (start: string, end: string) =>
      times([node(1, "registration", "closed", [["open", start, end]])], { locale: "ru" })[0];

    expect(windows("2026-12-26T07:00:00Z", "2026-12-26T11:45:00Z")).toBe("сб, 26 дек., 10:00\u201314:45");
    expect(windows("2026-12-26T07:00:00Z", "2026-12-28T11:45:00Z")).toBe("сб, 26 дек., 10:00");
    // One UTC day, two days in Moscow.
    expect(windows("2026-12-26T19:00:00Z", "2026-12-26T22:00:00Z")).toBe("сб, 26 дек., 22:00");
  });
});
