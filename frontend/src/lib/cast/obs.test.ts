import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isObsOutputOn, readObs, reportObs, switchObsScene, watchObsTransition, type ObsStudio } from "./obs";

const ticks: (() => void)[] = [];
vi.mock("@/lib/realtime/background-interval", () => ({
  backgroundInterval: (_ms: number, callback: () => void) => {
    ticks.push(callback);
    return () => void ticks.splice(ticks.indexOf(callback), 1);
  }
}));

/** An OBS that, like the real one, never answers a call above the page's permission level. */
function fakeObs(level: number, names: string[], current: string) {
  const state = { current, streaming: false, recording: false, replaybuffer: false, transition: "Fade" };
  const obs: ObsStudio = {
    pluginVersion: "2.24.0",
    getControlLevel: (callback) => callback(level),
    getStatus: (callback) =>
      void (level >= 1 &&
        callback({ streaming: state.streaming, recording: state.recording, replaybuffer: state.replaybuffer })),
    getCurrentScene: (callback) => void (level >= 2 && callback({ name: state.current })),
    getScenes: (callback) => void (level >= 2 && callback(names)),
    getCurrentTransition: (callback) => void (level >= 2 && callback(state.transition)),
    saveReplayBuffer: vi.fn(),
    setCurrentScene: vi.fn((name: string) => {
      if (level >= 4) state.current = name;
    })
  };
  return { obs, state };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const WORKSPACE = 7;

beforeEach(() => {
  vi.stubGlobal("window", new EventTarget());
  // One holder of a name at a time, the rest queue: what the browser does within one profile. A shared one has no queue.
  const queues = new Map<string, Promise<unknown>>();
  const held: { name: string }[] = [];
  type Options = { signal: AbortSignal; mode?: "shared" };
  const request = (name: string, ...rest: [Options, () => unknown] | [() => unknown]) => {
    const [options, hold] = rest.length === 2 ? rest : [null, rest[0]];
    const before = options?.mode === "shared" ? undefined : queues.get(name);
    const turn = (before ?? Promise.resolve()).then(async () => {
      if (options?.signal.aborted) return;
      const lock = { name };
      held.push(lock);
      await hold();
      held.splice(held.indexOf(lock), 1);
    });
    queues.set(name, turn);
    return turn;
  };
  vi.stubGlobal("navigator", { locks: { request, query: async () => ({ held: [...held] }) } });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => void stored.set(name, value)
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("switchObsScene", () => {
  it("finds our scene in whichever language the collection was made in", async () => {
    const english = fakeObs(4, ["Camera", "Kacheli Match", "Kacheli Break"], "Camera");
    await switchObsScene(english.obs, WORKSPACE, "pause", 1);
    expect(english.state.current).toBe("Kacheli Break");
    const russian = fakeObs(5, ["Kacheli Матч", "Kacheli Пауза"], "Kacheli Матч");
    await switchObsScene(russian.obs, WORKSPACE, "pause", 2);
    expect(russian.state.current).toBe("Kacheli Пауза");
  });

  it("tells OBS once, however many scene pages were asked, and not at all when the scene is on", async () => {
    const { obs, state } = fakeObs(4, ["Kacheli Match", "Kacheli Break"], "Kacheli Match");
    await Promise.all(Array.from({ length: 7 }, () => switchObsScene(obs, WORKSPACE, "pause", 1)));
    expect(state.current).toBe("Kacheli Break");
    expect(obs.setCurrentScene).toHaveBeenCalledTimes(1);
    await switchObsScene(obs, WORKSPACE, "pause", 2);
    expect(obs.setCurrentScene).toHaveBeenCalledTimes(1);
  });

  it("leaves OBS on its scene beside a layer of the same community, which shows the scene itself", async () => {
    const { obs, state } = fakeObs(4, ["Kacheli Match", "Camera"], "Camera");
    const stop = reportObs(obs, WORKSPACE, async () => undefined, true);
    await settle();
    await switchObsScene(obs, WORKSPACE, "match", 1);
    expect(state.current).toBe("Camera");
    await switchObsScene(obs, WORKSPACE + 1, "match", 2);
    expect(state.current).toBe("Kacheli Match");
    stop();
  });

  it("does not go back for a page that brings its request late", async () => {
    const { obs, state } = fakeObs(4, ["Kacheli Match", "Kacheli Break", "Camera"], "Camera");
    await switchObsScene(obs, WORKSPACE, "match", 1);
    await switchObsScene(obs, WORKSPACE, "pause", 2);
    await switchObsScene(obs, WORKSPACE, "match", 1);
    expect(state.current).toBe("Kacheli Break");
    // Nor for the last request once the caster chose another scene in OBS itself.
    state.current = "Camera";
    await switchObsScene(obs, WORKSPACE, "pause", 2);
    expect(state.current).toBe("Camera");
  });

  it("switches an OBS that does not tell its scene, and does not hold up the next request", async () => {
    vi.useFakeTimers();
    const { obs } = fakeObs(4, ["Kacheli Match", "Kacheli Break"], "Camera");
    obs.getCurrentScene = () => undefined;
    const switched = Promise.all([
      switchObsScene(obs, WORKSPACE, "match", 1),
      switchObsScene(obs, WORKSPACE, "pause", 2)
    ]);
    await vi.advanceTimersByTimeAsync(5000);
    await switched;
    expect(obs.setCurrentScene).toHaveBeenLastCalledWith("Kacheli Break");
  });

  it("does nothing without the permission or without the scene", async () => {
    for (const { obs } of [fakeObs(2, ["Kacheli Match"], "Camera"), fakeObs(4, ["Camera"], "Camera")]) {
      await switchObsScene(obs, WORKSPACE, "match", 1);
      expect(obs.setCurrentScene).not.toHaveBeenCalled();
    }
  });
});

describe("readObs", () => {
  it("names only our scenes", async () => {
    const { obs } = fakeObs(4, ["Kacheli Пауза", "Моя сцена", "Kacheli Матч"], "Моя сцена");
    expect(await readObs(obs, 9)).toEqual({
      scene: null,
      scenes: ["match", "pause"],
      streaming: false,
      replay: false,
      level: 4,
      live: false
    });
  });

  it("promises a replay only where the page may save it", async () => {
    const replayAt = async (level: number) => {
      const { obs, state } = fakeObs(level, [], "Camera");
      state.replaybuffer = true;
      return (await readObs(obs, 9)).replay;
    };
    expect([await replayAt(1), await replayAt(3)]).toEqual([false, true]);
  });

  it("still answers when the page may read nothing", async () => {
    expect(await readObs(fakeObs(0, ["Kacheli Match"], "Kacheli Match").obs, 9)).toEqual({
      scene: null,
      scenes: [],
      streaming: false,
      replay: false,
      level: 0,
      live: false
    });
  });
});

it("takes an OBS that may not tell for one that streams", async () => {
  const { obs, state } = fakeObs(1, [], "Camera");
  expect(await isObsOutputOn(obs)).toBe(false);
  state.recording = true;
  expect(await isObsOutputOn(obs)).toBe(true);
  expect(await isObsOutputOn(fakeObs(0, [], "Camera").obs)).toBe(true);
});

describe("watchObsTransition", () => {
  it("tells the chosen transition and every change of it until stopped", async () => {
    const { obs, state } = fakeObs(4, [], "Camera");
    const tell = vi.fn();
    const stop = watchObsTransition(obs, tell);
    await settle();
    state.transition = "Kacheli Transition";
    window.dispatchEvent(new Event("obsTransitionChanged"));
    await settle();
    expect(tell.mock.calls).toEqual([["Fade"], ["Kacheli Transition"]]);
    stop();
    window.dispatchEvent(new Event("obsTransitionChanged"));
    await settle();
    expect(tell).toHaveBeenCalledTimes(2);
  });
});

describe("reportObs", () => {
  beforeEach(() => {
    ticks.length = 0;
  });

  it("reports from one page, at once on a change, and hands over when it closes", async () => {
    const { obs, state } = fakeObs(4, ["Kacheli Match", "Kacheli Break"], "Kacheli Match");
    const [first, second] = [vi.fn(async () => undefined), vi.fn(async () => undefined)];
    const stopFirst = reportObs(obs, 9, first);
    const stopSecond = reportObs(obs, 9, second);
    await settle();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();

    state.current = "Kacheli Break";
    window.dispatchEvent(new Event("obsSceneChanged"));
    await settle();
    expect(first).toHaveBeenLastCalledWith(expect.objectContaining({ scene: "pause" }));

    stopFirst();
    await settle();
    expect(second).toHaveBeenCalledTimes(1);
    ticks.forEach((tick) => tick());
    await settle();
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([2, 2]);
    stopSecond();
  });

  it("saves the replay buffer from the reporting page alone, and from the next one when it closes", async () => {
    const { obs } = fakeObs(4, [], "Camera");
    const send = async () => undefined;
    // Every scene page is a window of its own.
    const pages = [];
    for (let index = 0; index < 7; index += 1) {
      vi.resetModules();
      const page = await import("./obs");
      pages.push({ save: () => page.saveObsReplay(obs), stop: page.reportObs(obs, 9, send) });
    }
    await settle();
    pages.forEach((page) => page.save());
    expect(obs.saveReplayBuffer).toHaveBeenCalledTimes(1);

    pages[0].stop();
    await settle();
    pages.forEach((page) => page.save());
    expect(obs.saveReplayBuffer).toHaveBeenCalledTimes(2);
    pages.forEach((page) => page.stop());
  });

  it("tells of the layer at once, whichever page reports, and only of this community's", async () => {
    const { obs } = fakeObs(1, [], "Camera");
    const send = vi.fn(async () => undefined);
    const stopScene = reportObs(obs, 9, send);
    const stopOther = reportObs(obs, 10, vi.fn(async () => undefined), true);
    await settle();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ live: false }));

    const stopLayer = reportObs(obs, 9, send, true);
    await settle();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ live: true }));

    stopLayer();
    await settle();
    ticks.forEach((tick) => tick());
    await settle();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ live: false }));
    stopScene();
    stopOther();
  });

  it("goes on after a report that failed", async () => {
    const send = vi.fn(async () => {
      throw new Error("offline");
    });
    const stop = reportObs(fakeObs(4, [], "Camera").obs, 9, send);
    await settle();
    ticks.forEach((tick) => tick());
    await settle();
    expect(send).toHaveBeenCalledTimes(2);
    stop();
  });
});
