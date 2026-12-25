// @vitest-environment happy-dom
//
// A viewer reads the time and trusts the link: each line must open the very
// second it names, and a platform whose recording we cannot address must not
// pretend to have links.
import { NextIntlClientProvider } from "next-intl";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import ru from "@/i18n/messages/ru.json";
import type { OfficialVod, StreamChapter } from "@/types/stream.types";

import { BroadcastRecording } from "./BroadcastRecording";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function chapter(overrides: Partial<StreamChapter>): StreamChapter {
  return {
    encounter_id: 5,
    encounter_name: "Alpha vs Bravo",
    kind: "map",
    map_position: null,
    map_name: null,
    player: null,
    kills: null,
    offset_s: 0,
    ...overrides
  };
}

function recording(overrides: Partial<OfficialVod> = {}): OfficialVod {
  return {
    vod_id: "700",
    url: "https://www.twitch.tv/videos/700",
    channel: "owtmain",
    started_at: "2026-10-25T17:00:00Z",
    ended_at: "2026-10-25T21:00:00Z",
    player: null,
    chapters: [
      chapter({ kind: "air", offset_s: 7030 }),
      chapter({ map_position: 1, map_name: "New Junk City", offset_s: 7090 }),
      chapter({ kind: "moment", offset_s: 7200 }),
      chapter({ kind: "moment", player: "CryZz", kills: 3, offset_s: 7265 })
    ],
    ...overrides
  };
}

function render(vods: OfficialVod[]) {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
        <BroadcastRecording vods={vods} />
      </NextIntlClientProvider>
    )
  );
}

const lines = () => [...container.querySelectorAll("ol > li")];
const words = (line: Element) => [...line.querySelectorAll("span")].map((span) => span.textContent);
const hrefs = (scope: ParentNode) =>
  [...scope.querySelectorAll("a")].map((link) => link.getAttribute("href"));

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("BroadcastRecording", () => {
  it("opens Twitch at the second each line names", () => {
    render([recording()]);

    expect(lines().map(words)).toEqual([
      ["1:57:10", "Матч в эфире"],
      ["1:58:10", "Карта 1, New Junk City"],
      ["2:00:00", "Момент"],
      ["2:01:05", "Момент: 3 убийства, CryZz"]
    ]);
    expect(lines().flatMap(hrefs)).toEqual([
      "https://www.twitch.tv/videos/700?t=1h57m10s",
      "https://www.twitch.tv/videos/700?t=1h58m10s",
      "https://www.twitch.tv/videos/700?t=2h0m0s",
      "https://www.twitch.tv/videos/700?t=2h1m5s"
    ]);
    const button = [...container.querySelectorAll("a")].at(-1);
    expect(button?.textContent).toBe("Смотреть на Twitch");
    expect(button?.getAttribute("href")).toBe("https://www.twitch.tv/videos/700?t=1h57m10s");
  });

  it("tells the times without links on a platform nobody polls", () => {
    render([recording({ vod_id: null, url: "https://www.youtube.com/@owt", channel: "OWT" })]);

    expect(lines().map((line) => words(line)[0])).toEqual(["1:57:10", "1:58:10", "2:00:00", "2:01:05"]);
    expect(hrefs(container)).toEqual(["https://www.youtube.com/@owt"]);
    expect(container.querySelector("a")?.textContent).toBe("Смотреть на YouTube");
  });
});
