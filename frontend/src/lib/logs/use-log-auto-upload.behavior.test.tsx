// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogDirectoryHandle, LogFileHandle } from "./browser-directory";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import WorkshopLogReader from "@/disciplines/overwatch/live-log";
import { ApiError } from "@/lib/api/error";
import type { CastLiveReport } from "@/types/cast.types";
import { useLogAutoUpload, useLogAutoUploadStore } from "./use-log-auto-upload";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const files = new Map<string, { lastModified: number; body: string | Uint8Array<ArrayBuffer> }>();
const folder: LogDirectoryHandle = {
  kind: "directory",
  name: "Workshop",
  queryPermission: async () => "granted",
  requestPermission: async () => "granted",
  async *values() {
    for (const name of files.keys()) {
      const getFile = async () => {
        const { body, lastModified } = files.get(name)!;
        return new File([body], name, { lastModified });
      };
      yield { kind: "file", name, getFile } as LogFileHandle;
    }
  },
  getDirectoryHandle: async () => { throw new Error("none"); }
};

const upload = vi.fn();
const reportLive = vi.fn();
vi.mock("@/services/cast-match.service", () => ({
  default: { reportLive: (...args: unknown[]) => reportLive(...args) }
}));
// happy-dom has no workers: the page's own timer, which the fake clock drives.
vi.mock("@/lib/realtime/background-interval", async (original) => {
  const actual = await original<typeof import("@/lib/realtime/background-interval")>();
  return { ...actual, backgroundInterval: actual.pageInterval };
});
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/services/admin.service", () => ({ default: { uploadMatchLogs: (...args: unknown[]) => upload(...args) } }));
vi.mock("@/stores/auth-profile.store", () => ({ useAuthProfileStore: { getState: () => ({ user: { id: 1 } }) } }));
const setting = vi.hoisted(() => ({ autoUpload: true }));
vi.mock("./use-log-directory", () => ({ useLogDirectory: () => ({ ...setting, handle: folder, accountId: 1 }) }));

afterEach(() => vi.useRealTimers());

it("ignores existing files, waits for quiet, uploads once, retries a rejected file after it changes", async () => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: (_name: string, _opts: unknown, cb: () => Promise<void>) => cb() }
  });
  files.set("old.log", { lastModified: 1, body: "old" });

  function Probe() {
    useLogAutoUpload({ enabled: true, scope: { tournamentId: 42, encounterId: 7 } });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  await tick(5_000);
  files.set("live.log", { lastModified: Date.now(), body: "0,match_start,0" });
  await tick(5_000); // seen, waiting
  expect(useLogAutoUploadStore.getState().entries[0]).toMatchObject({ name: "live.log", state: "waiting" });

  upload.mockResolvedValueOnce({ uploaded: [], errors: [{ filename: "live.log", error: "not finished", status: 400, fields: [{ msg: "not finished", code: "log_match_not_finished", field: null }] }] });
  await tick(25_000); // quiet window passes → one rejected attempt
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0][0]).toMatchObject({ tournamentId: 42, encounterId: 7 });
  expect(useLogAutoUploadStore.getState().entries[0]).toMatchObject({
    state: "rejected",
    failure: expect.objectContaining({
      details: [expect.objectContaining({ code: "log_match_not_finished", msg: "not finished" })]
    })
  });

  await tick(30_000); // unchanged after rejection: no retry
  expect(upload).toHaveBeenCalledTimes(1);

  files.set("live.log", { lastModified: Date.now(), body: "0,match_start,0\n0,match_end,9" });
  upload.mockResolvedValueOnce({ uploaded: [{ filename: "live.log" }], errors: [] });
  await tick(30_000);
  expect(upload).toHaveBeenCalledTimes(2);
  expect(useLogAutoUploadStore.getState().entries[0]).toMatchObject({ state: "uploaded" });

  await tick(60_000); // uploaded file stays uploaded; old.log never sent
  expect(upload).toHaveBeenCalledTimes(2);
  expect(upload.mock.calls.flatMap((call) => call[0].files.map((file: File) => file.name))).toEqual(["live.log", "live.log"]);

  act(() => root.unmount());
});

it("takes a log without kills, says what to switch on, and does not call it a failure", async () => {
  vi.useFakeTimers();
  upload.mockReset();
  vi.mocked(notify.success).mockClear();
  files.clear();
  function Probe() {
    useLogAutoUpload({ enabled: true, scope: { tournamentId: 42, encounterId: 7 } });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(5_000);
  files.set("bare.log", { lastModified: Date.now(), body: "0,match_end,9" });
  upload.mockResolvedValue({ uploaded: [{ filename: "bare.log", missing_events: ["kills", "ultimates"] }], errors: [] });
  await tick(40_000);

  expect(useLogAutoUploadStore.getState().entries[0]).toMatchObject({ state: "uploaded", missing: ["kills", "ultimates"] });
  expect(notify.warning).toHaveBeenCalledExactlyOnceWith("auto.uploadedToast", { description: "missingEvents" });
  expect(notify.success).not.toHaveBeenCalled();
  expect(upload).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
});

it("never watches on a page that did not opt in, even with the account setting on", async () => {
  vi.useFakeTimers();
  upload.mockClear();
  function AdminProbe() {
    useLogAutoUpload({ enabled: false, scope: { tournamentId: 42, encounterId: null } });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<AdminProbe />));
  files.set("admin-page.log", { lastModified: Date.now(), body: "0,match_end,1" });
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  expect(upload).not.toHaveBeenCalled();
  act(() => root.unmount());
});

it("targets a mix lobby and keeps watching when the host re-renders with an equal scope object", async () => {
  vi.useFakeTimers();
  upload.mockReset();
  files.clear();
  const baseline = Date.now();
  files.set("old.log", { lastModified: baseline, body: "old" });
  function LobbyProbe() {
    // A fresh object each render, as the lobby room builds it: only its value may restart the watcher.
    useLogAutoUpload({ enabled: true, scope: { customGameId: 5, lobbyIndex: 1 } });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<LobbyProbe />));
  const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(5_000);
  await act(async () => root.render(<LobbyProbe />));
  files.set("mix.log", { lastModified: Date.now(), body: "0,match_start,0\n0,match_end,9" });
  upload.mockResolvedValue({ uploaded: [{ filename: "mix.log" }], errors: [] });
  await tick(40_000);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0][0]).toMatchObject({ customGameId: 5, lobbyIndex: 1 });
  expect(upload.mock.calls[0][0]).not.toHaveProperty("encounterId");
  act(() => root.unmount());
});

describe("while the match is on air", () => {
  const LIVE = { workspaceId: 3, encounterId: 7, discipline: "overwatch", onAir: true };
  const row = (...fields: (string | number)[]) => `[00:00:00],${fields.join(",")}\n`;
  const START =
    row("match_start", 0, "Ilios", "Control", "Red", "Blue") +
    row("player_joined", 0, "Аня", "Red") +
    row("player_joined", 0, "Bob", "Blue");
  const streak = (...times: number[]) =>
    times.map((time) => row("kill", time, "Red", "Аня", "Ana", "Blue", "Bob", "Ana", 0, 1, "False", "False")).join("");
  const END = row("match_end", 600, "Red", 2, 1);

  const write = (body: string, name = "live.log") => {
    const before = files.get(name)?.body ?? "";
    files.set(name, { lastModified: Date.now(), body: before + body });
  };
  const tick = async (ms = 2_000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const reports = () => reportLive.mock.calls.map(([, , report]: [number, number, CastLiveReport]) => report);
  /** What the scenes show. */
  const events = () => reports().filter(({ state }) => !state);
  const told = () => events().map(({ won, kills }) => (won ? "won" : kills?.count));
  /** What the match page shows, by match time. */
  const states = () => reports().flatMap(({ state }) => (state ? [state.time] : []));

  let root: ReturnType<typeof createRoot>;
  function Probe({ live }: { live: typeof LIVE | null }) {
    useLogAutoUpload({ enabled: true, scope: { tournamentId: 42, encounterId: live?.encounterId ?? 7 }, live });
    return null;
  }
  const open = async (live: typeof LIVE | null = LIVE) => {
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Probe live={live} />));
    await tick(0);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    files.clear();
    setting.autoUpload = true;
    reportLive.mockReset().mockResolvedValue(undefined);
    upload.mockReset().mockResolvedValue({ uploaded: [{ filename: "live.log" }], errors: [] });
    // One holder at a time, the rest in line, as the browser keeps it.
    let line: Promise<unknown> = Promise.resolve();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, { signal }: { signal: AbortSignal }, hold: () => Promise<void>) =>
          (line = line.then(() => (signal.aborted ? undefined : hold())))
      }
    });
  });
  afterEach(async () => act(async () => root.unmount()));

  it("tells the streak and the winner as the game writes them, and uploads the log once it is quiet", async () => {
    await open();
    // A name cut in the middle of a letter must survive.
    const bytes = new TextEncoder().encode(START);
    const cut = bytes.indexOf(0xd0) + 1;
    files.set("live.log", { lastModified: 1, body: bytes.slice(0, cut) });
    await tick();
    files.set("live.log", { lastModified: 2, body: bytes });
    await tick();
    expect(useLogAutoUploadStore.getState().entries[0]).toMatchObject({ state: "waiting", map: "Ilios" });

    files.set("live.log", { lastModified: 3, body: START + streak(10, 12, 14) });
    await tick();
    expect(events()).toEqual([
      {
        log: "live.log",
        map: "Ilios",
        team: ["Аня"],
        opponents: ["Bob"],
        kills: { player: "Аня", hero: "Ana", count: 3, at: 10, seconds: 4 }
      }
    ]);
    expect(reportLive).toHaveBeenCalledWith(3, 7, events()[0]);

    // Half a minute without a row is a quiet map, not its end.
    await tick(30_000);
    expect(upload).not.toHaveBeenCalled();

    write(END);
    await tick();
    expect(told()).toEqual([3, "won"]);
    await tick(18_000);
    expect(upload).not.toHaveBeenCalled();
    await tick();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(useLogAutoUploadStore.getState().entries[0]).toMatchObject({ state: "uploaded", map: "Ilios" });
  });

  it.each([
    ["on air", LIVE],
    ["off air", { ...LIVE, onAir: false }]
  ])("%s, uploads once and whole a log that goes on after its end", async (_case, live) => {
    await open(live);
    write(START);
    await tick();
    write(END);
    // The statistics come within a second of the end, the last rows after a silent gap.
    for (const pause of [1_000, 3_000, 17_000]) {
      await tick(pause);
      write(row("player_stat", 600, 1, "Red", "Аня", "Ana", pause));
    }
    await tick(19_000);
    expect(reports().at(-1)).toMatchObject({ state: { finished: true } });
    expect(upload).not.toHaveBeenCalled();
    await tick(60_000);
    expect(upload.mock.calls.map(([{ files: sent }]) => (sent[0] as File).size)).toEqual([
      new Blob([files.get("live.log")!.body]).size
    ]);
  });

  it("tells the winner even when the row before the end has a later time", async () => {
    await open();
    write(START);
    await tick();
    write(row("ultimate_end", 620, "Red", "Аня", "Ana") + END);
    await tick();
    expect(told()).toEqual(["won"]);
  });

  it("opened or reloaded in the middle of a map, tells only what is fresh", async () => {
    write(START + streak(10, 12, 14) + streak(100, 102, 104));
    await open();
    write(row("round_start", 110, 2));
    await tick();
    expect(told()).toEqual([3]);

    await act(async () => root.unmount());
    reportLive.mockClear();
    // Nine seconds after the streak: the server would take it for a new one.
    write(row("round_end", 113, 2));
    await open();
    write(END);
    await tick();
    expect(told()).toEqual(["won"]);
  });

  it("goes on from a map already in play when it was opened", async () => {
    write(START + streak(10, 12, 14));
    await open();
    write(row("round_start", 200, 2));
    await tick();
    write(END);
    await tick();
    expect(told()).toEqual(["won"]);
    expect(events()[0]).toMatchObject({ team: ["Аня"] });
  });

  it("tells the winner to a page opened just before the end", async () => {
    write(START);
    await open();
    write(END);
    await tick();
    expect(told()).toEqual(["won"]);
  });

  it("never tells about a log that was finished when it was first seen", async () => {
    write(START + streak(590, 592, 594) + END, "old.log");
    await open();
    write(START + streak(590, 592, 594) + END, "copied.log");
    await tick(10_000);
    write(row("round_end", 601, 2), "old.log");
    await tick(10_000);
    expect(reportLive).not.toHaveBeenCalled();
  });

  it.each([
    ["the network", new TypeError("Failed to fetch"), 3],
    ["a broken server", new ApiError(502, []), 3],
    ["a refusal", new ApiError(422, []), 1]
  ])("after %s asks as often as it helps, and goes on with the next event", async (_case, failure, asked) => {
    await open();
    write(START);
    await tick();
    reportLive.mockRejectedValue(failure);
    write(streak(10, 12, 14));
    await tick(8_000);
    expect(events()).toHaveLength(asked);
    reportLive.mockReset().mockResolvedValue(undefined);
    write(END);
    await tick(4_000);
    expect(told()).toEqual(["won"]);
  });

  it("gives up on a request nobody answers, and goes on reading", async () => {
    const { default: service } = await vi.importActual<typeof import("@/services/cast-match.service")>(
      "@/services/cast-match.service"
    );
    // The browser's own clock is not the fake one.
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("", "TimeoutError")), ms);
      return controller.signal;
    });
    const silent = vi.fn(
      (_url: string, { signal }: RequestInit) =>
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)))
    );
    vi.stubGlobal("fetch", silent);
    try {
      await open();
      write(START);
      await tick();
      reportLive.mockImplementation(service.reportLive);
      write(streak(10, 12, 14));
      await tick(50_000);
      expect(events()).toHaveLength(3);
      // And the state once.
      expect(silent).toHaveBeenCalledTimes(4);
      reportLive.mockReset().mockResolvedValue(undefined);
      write(END);
      await tick(24_000);
      expect(told()).toEqual(["won"]);
      expect(upload).toHaveBeenCalledTimes(1);
    } finally {
      timeout.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("reads a file the game has emptied from its new start", async () => {
    await open();
    write(START + streak(10, 12, 14));
    await tick();
    write(streak(16));
    await tick();
    expect(told()).toEqual([3, 4]);
    files.set("live.log", { lastModified: Date.now(), body: "" });
    await tick();
    write(START + streak(593, 595, 597) + END);
    await tick();
    expect(told()).toEqual([3, 4, 3, "won"]);
  });

  describe("and the watcher stops", () => {
    const uploaded = () =>
      upload.mock.calls.map(([{ encounterId, files: sent }]) => [encounterId, (sent[0] as File).size]);
    const played = async () => {
      await open();
      write(START);
      await tick();
      write(END);
      await tick();
      expect(upload).not.toHaveBeenCalled();
    };

    it("still uploads a map that has just ended, once the game has written its statistics", async () => {
      await played();
      await act(async () => root.unmount());
      await tick(1_000);
      write(row("player_stat", 600, 1, "Red", "Аня", "Ana"));
      await tick(17_000);
      write(row("ultimate_end", 617, "Red", "Аня", "Ana"));
      await tick(19_000);
      expect(upload).not.toHaveBeenCalled();
      await tick(3_000);
      expect(uploaded()).toEqual([[7, new Blob([files.get("live.log")!.body]).size]]);
    });

    it("files it under its own match, and once, when the page goes on to the next", async () => {
      await played();
      await act(async () => root.render(<Probe live={{ ...LIVE, encounterId: 8 }} />));
      write(row("player_stat", 600, 1, "Red", "Аня", "Ana"));
      await tick(60_000);
      expect(uploaded().map(([encounterId]) => encounterId)).toEqual([7]);
      expect(told()).toEqual(["won"]);
    });

    it("tells the end but uploads nothing for an account that uploads by hand", async () => {
      setting.autoUpload = false;
      await open();
      write(START);
      await tick();
      write(END);
      await act(async () => root.unmount());
      await tick();
      expect(states()).toEqual([0, 600]);
      expect(reports().at(-1)?.state).toMatchObject({ finished: true, score: [2, 1] });
      // Nor does it keep the next room waiting for a log it will not send.
      expect(useLogAutoUploadStore.getState().holder).toBeNull();
      await tick(60_000);
      expect(upload).not.toHaveBeenCalled();
    });

    it.each(["before", "after"])("uploads in the next room a map begun %s the last one is left", async (begun) => {
      await played();
      if (begun === "before") {
        write(START, "next.log");
        await tick();
      }
      await act(async () => root.render(<Probe live={{ ...LIVE, encounterId: 8 }} />));
      await tick(3_000);
      if (begun === "after") write(START, "next.log");
      await tick(40_000);
      write(END, "next.log");
      await tick(30_000);
      const whole = (name: string) => new Blob([files.get(name)!.body]).size;
      expect(uploaded()).toEqual([[7, whole("live.log")], [8, whole("next.log")]]);
    });

    it("leaves a map that is not over alone", async () => {
      await open();
      write(START);
      await tick();
      await act(async () => root.unmount());
      write(row("round_start", 20, 1));
      await tick(60_000);
      expect(upload).not.toHaveBeenCalled();
    });
  });

  it("stops telling once another match is on air, until this one is back", async () => {
    await open();
    write(START);
    await tick();
    reportLive.mockRejectedValueOnce(new ApiError(409, [{ code: "cast_match_changed", msg: "" }]));
    write(streak(10, 12, 14));
    await tick();
    write(streak(16));
    await tick();
    expect(told()).toEqual([3]);

    await act(async () => root.render(<Probe live={{ ...LIVE, onAir: false }} />));
    await tick(5_000);
    // The match page goes on: only the scenes have moved to another match.
    expect(states()).toEqual([0, 16]);
    await act(async () => root.render(<Probe live={LIVE} />));
    await tick(5_000);
    write(END);
    await tick();
    expect(told()).toEqual([3, "won"]);
  });

  it("does not double what the room and the panel both follow", async () => {
    await open();
    const panel = createRoot(document.createElement("div"));
    await act(async () => panel.render(<Probe live={LIVE} />));
    write(START);
    await tick();
    write(streak(10, 12, 14));
    await tick();
    write(END);
    await tick(24_000);
    expect(told()).toEqual([3, "won"]);
    expect(upload).toHaveBeenCalledTimes(1);
    await act(async () => panel.unmount());
  });

  it("tells the score but uploads nothing for an account that uploads by hand", async () => {
    setting.autoUpload = false;
    await open();
    write(START);
    await tick();
    write(END);
    await tick(60_000);
    expect(told()).toEqual(["won"]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("does not ask again for an upload the site forbids", async () => {
    upload.mockRejectedValue(new ApiError(403, [{ code: "forbidden", msg: "No" }]));
    await open();
    write(START);
    await tick();
    write(END);
    await tick(60_000);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(useLogAutoUploadStore.getState().entries[0]).toMatchObject({ state: "rejected" });
  });

  describe("or only played", () => {
    const PLAYED = { ...LIVE, onAir: false };

    it("tells where the map stands every five seconds and at the end, and no streaks", async () => {
      await open(PLAYED);
      write(START);
      await tick();
      expect(reports()).toEqual([
        {
          log: "live.log",
          map: "Ilios",
          team: ["Аня"],
          opponents: ["Bob"],
          state: { time: 0, round: 0, finished: false, score: [0, 0], kills: [0, 0], ready: [], feed: [] }
        }
      ]);
      // A row every two seconds for twenty.
      for (let time = 2; time <= 20; time += 2) {
        write(streak(time));
        await tick();
      }
      expect(states()).toEqual([0, 6, 12, 18]);

      write(END);
      await tick();
      expect(states()).toEqual([0, 6, 12, 18, 600]);
      expect(reports().at(-1)?.state).toMatchObject({ finished: true, score: [2, 1], kills: [10, 0] });
      write(row("player_stat", 600, 1, "Red", "Аня", "Ana"));
      await tick(24_000);
      expect(states()).toHaveLength(5);
      expect(told()).toEqual([]);
      expect(upload).toHaveBeenCalledTimes(1);
    });

    it("says nothing while the file does not grow, and does not lose what came within the five seconds", async () => {
      await open(PLAYED);
      write(START);
      await tick();
      write(streak(10));
      await tick();
      expect(states()).toEqual([0]);
      await tick(60_000);
      expect(states()).toEqual([0, 10]);
    });

    // The server takes such a log: the game may leave out the last line break.
    const CUT = END.trimEnd();

    it("uploads a log whose last row has no line break, once it has been quiet", async () => {
      await open(PLAYED);
      write(START);
      await tick();
      write(CUT);
      await tick(16_000);
      expect(upload).not.toHaveBeenCalled();
      await tick(10_000);
      expect(upload).toHaveBeenCalledTimes(1);
      // The cut row is growth, but says nothing until the file is quiet.
      expect(states()).toEqual([0, 0, 600]);
      expect(reports().at(-1)?.state).toMatchObject({ finished: true, score: [2, 1] });
    });

    it("uploads such a log that was finished when it was first seen, and tells nothing", async () => {
      await open(PLAYED);
      write(START + CUT);
      await tick(30_000);
      expect(upload).toHaveBeenCalledTimes(1);
      expect(reportLive).not.toHaveBeenCalled();
    });

    it("tells the end to the match page when the room is left before the next look", async () => {
      await open(PLAYED);
      write(START);
      await tick();
      write(END);
      await act(async () => root.render(<Probe live={{ ...PLAYED, encounterId: 8 }} />));
      await tick();
      // The match page does not wait for the upload.
      expect(states()).toEqual([0, 600]);
      expect(upload).not.toHaveBeenCalled();
      await tick(30_000);
      expect(states()).toEqual([0, 600]);
      expect(reportLive.mock.calls.map(([, encounterId]) => encounterId)).toEqual([7, 7]);
      expect(upload).toHaveBeenCalledTimes(1);
    });

    it("does not tell the end twice when the room is left after it", async () => {
      await open(PLAYED);
      write(START);
      await tick();
      write(END);
      await tick();
      await act(async () => root.unmount());
      await tick(30_000);
      expect(states()).toEqual([0, 600]);
      expect(upload).toHaveBeenCalledTimes(1);
    });

    it("looks for the end of a quiet log once, until it grows", async () => {
      const settle = vi.spyOn(WorkshopLogReader.prototype, "settle");
      await open(PLAYED);
      write(START);
      await tick();
      settle.mockClear();
      write(streak(10));
      await tick(120_000);
      expect(settle).toHaveBeenCalledTimes(1);
      write(streak(200));
      await tick(120_000);
      expect(settle).toHaveBeenCalledTimes(2);
      settle.mockRestore();
    });

    it("says nothing more of a map once the next one is told of, and still uploads its log", async () => {
      await open(PLAYED);
      write(START, "one.log");
      await tick();
      // Its end is seen only after twenty quiet seconds, and by then the next map is on.
      write(CUT, "one.log");
      await tick(10_000);
      write(START, "two.log");
      await tick(30_000);
      expect(reports().map(({ log }) => log)).toEqual(["one.log", "one.log", "two.log"]);
      expect(upload.mock.calls.map(([{ files: sent }]) => (sent[0] as File).name)).toEqual(["one.log"]);
    });

    it("does not read a file the server would refuse for its size", async () => {
      const slice = vi.spyOn(Blob.prototype, "slice");
      await open(PLAYED);
      files.set("huge.txt", { lastModified: Date.now(), body: new Uint8Array(25 * 1024 * 1024 + 1) });
      await tick(30_000);
      expect(slice).not.toHaveBeenCalled();
      // Sent as before, and the server says why it does not take it.
      expect(upload).toHaveBeenCalledTimes(1);
      slice.mockRestore();
    });

    it("reads nothing for an account that uploads by hand", async () => {
      setting.autoUpload = false;
      const list = vi.spyOn(folder, "values");
      await open(PLAYED);
      write(START + streak(10, 12, 14) + END);
      await tick(60_000);
      expect(list).not.toHaveBeenCalled();
      expect(reportLive).not.toHaveBeenCalled();
      list.mockRestore();
    });

    it("does not repeat a state the server has not taken, except the last one", async () => {
      reportLive.mockRejectedValue(new TypeError("Failed to fetch"));
      await open(PLAYED);
      write(START);
      await tick(4_000);
      expect(states()).toEqual([0]);
      write(END);
      await tick(30_000);
      expect(states()).toEqual([0, 600, 600, 600]);
      expect(upload).toHaveBeenCalledTimes(1);
    });
  });
});
