// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Encounter } from "@/types/encounter.types";

import EncounterHeader from "./EncounterHeader";

const seat = (slot: number, name: string) => ({ id: slot, slot, team_id: slot, name, score: 0 });
const DORADO = { position: 2, map_id: 5, map: { id: 5, name: "Dorado" }, state: "awaiting_result", teams: [] };

function draw(fields: object) {
  const encounter = {
    id: 1,
    status: "open",
    is_live: true,
    best_of: 3,
    current_map_index: null,
    teams: [seat(1, "Alpha"), seat(2, "Bravo")],
    games: [],
    matches: [],
    ...fields
  } as unknown as Encounter;
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <EncounterHeader encounter={encounter} picture={null} crumbs={null} actions={null} facts={[]} />
    </NextIntlClientProvider>
  );
  return container;
}

describe("EncounterHeader", () => {
  it("says which map a live series is on, and rings its pip", () => {
    const header = draw({ games: [DORADO] });

    expect(header.textContent).toContain("Playing map 2: Dorado");
    expect(header.querySelector('[role="img"]')?.getAttribute("aria-label")).toContain(en.encounters.state.live);
  });

  it("is only live before a map is chosen, and unfinished when nothing is played", () => {
    const { verdictPending } = en.encounters.detail;

    const starting = draw({}).textContent;
    expect(starting).toContain(en.encounters.state.live);
    expect(starting).not.toContain(verdictPending);
    expect(draw({ is_live: false }).textContent).toContain(verdictPending);
  });
});
