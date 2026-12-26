import { describe, expect, it } from "vitest";

import type { StreamEntry } from "@/types/stream.types";

import { onAirCount, watchLabel } from "./watch";

const channel = (name: string, live: boolean | null = true) =>
  ({ platform: "twitch", channel: name, live }) as StreamEntry;

describe("onAirCount", () => {
  it("counts every live channel once, and no channel whose state is unknown", () => {
    expect(
      onAirCount({
        official: [channel("cup"), channel("youtube", null), channel("spare", false)],
        participants: [channel("cup"), channel("player")],
        cast: null
      })
    ).toBe(2);
    expect(onAirCount(undefined)).toBe(0);
  });
});

describe("watchLabel", () => {
  const label = (official: StreamEntry[], participants: StreamEntry[] = []) =>
    watchLabel({ official, participants, cast: null }, ((key: string, values?: { count: number }) =>
      values ? `${key}:${values.count}` : key) as never);

  it("offers a broadcast nobody can check, and passes over one that is off", () => {
    expect(label([channel("youtube", null)])).toBe("tournamentDetail.watchStream");
    expect(label([channel("cup", false)], [channel("player"), channel("other", false)])).toBe(
      "tournamentDetail.watchLive:1"
    );
    expect(label([channel("cup", false)])).toBeNull();
  });
});
