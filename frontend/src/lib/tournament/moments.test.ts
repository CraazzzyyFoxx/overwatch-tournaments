import { describe, expect, it } from "vitest";

import { makeChapter, makeMoment, makeVod } from "@/test/moments";

import { findMomentRecording } from "./moments";

/** Round 1's clock is zero at second 1000 of the recording, so the moment (`t` 300) is at 1300. */
const moment = makeMoment({ t: 300 });
const own = makeVod("own", { id: 1, team: { id: 10, name: "Alpha" } });
const teammate = makeVod("teammate", { id: 2, team: { id: 10, name: "Alpha" } });
const opponent = makeVod("opponent", { id: 3, team: { id: 20, name: "Beta" } });

describe("findMomentRecording", () => {
  it("prefers the player's own recording, then a teammate's, then an opponent's", () => {
    const pick = (...vods: Parameters<typeof findMomentRecording>[1]) => {
      const found = findMomentRecording(moment, vods);
      return [found?.vod.vod_id, found?.view, found?.start];
    };
    expect(pick(opponent, teammate, own)).toEqual(["own", "own", 1292]);
    expect(pick(opponent, teammate)).toEqual(["teammate", "teammate", 1292]);
    expect(pick(opponent)).toEqual(["opponent", "opponent", 1292]);
    // Equals keep the read's order.
    expect(pick(teammate, { ...teammate, vod_id: "second" })[0]).toBe("teammate");
  });

  it("does not call a streamer without a team an opponent", () => {
    const solo = makeVod("solo", { id: 4, team: null });
    const lobby = makeMoment({ team: { id: null, name: "Lobby 1" }, opponent: { id: null, name: "Lobby 2" } });
    expect(findMomentRecording(lobby, [solo])?.view).toBe("other");
  });

  it("offers nothing for a moment outside the recording", () => {
    const at = (offset_s: number) => ({ ...own, chapters: [makeChapter({ rounds: [{ round: 1, offset_s }] })] });
    expect(findMomentRecording(moment, [at(-301)])).toBeNull();
    // The recording lasts two hours.
    expect(findMomentRecording(moment, [at(7200 - 300)])).toBeNull();
    expect(findMomentRecording(moment, [at(7200 - 301)])).not.toBeNull();
    expect(findMomentRecording(moment, [at(-301), opponent])?.view).toBe("opponent");
  });

  it("needs the clock of the moment's own round and map", () => {
    expect(findMomentRecording({ ...moment, round: 2 }, [own])).toBeNull();
    // A replayed map has the position of the one it replaced, but a log of its own.
    expect(findMomentRecording({ ...moment, match_id: 51 }, [own])).toBeNull();
  });

  it("offers the later point of a pause only while the recording still runs there", () => {
    const pauseAt = (second: number) => {
      const rounds = [{ round: 1, offset_s: second - moment.t }];
      return findMomentRecording(moment, [{ ...own, chapters: [makeChapter({ rounds, pause_s: 70 })] }]);
    };
    expect(pauseAt(7129)?.pause_s).toBe(70);
    expect(pauseAt(7130)).toMatchObject({ start: 7122, pause_s: null });
    expect(pauseAt(7139)?.pause_s).toBeNull();
  });

  it("clamps the lead-in at the start of the recording", () => {
    const early = { ...own, chapters: [makeChapter({ rounds: [{ round: 1, offset_s: -297 }], pause_s: 70 })] };
    expect(findMomentRecording(moment, [early])).toMatchObject({ start: 0, pause_s: 70 });
  });
});
