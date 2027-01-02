// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useRealtimeStore } from "@/stores/realtime.store";
import type { TournamentStatus } from "@/types/tournament.types";

import { useLivePollMs } from "./useLivePollMs";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

const Probe = ({ status }: { status: TournamentStatus }) => String(useLivePollMs(status));

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
  useRealtimeStore.setState({ connectionState: "connected" });
});
afterEach(() => act(() => root.unmount()));

describe("useLivePollMs", () => {
  it("polls a live tournament slowly behind the socket and faster once it drops", () => {
    act(() => root.render(<Probe status="live" />));
    expect(container.textContent).toBe("120000");

    act(() => useRealtimeStore.setState({ connectionState: "reconnecting" }));
    expect(container.textContent).toBe("30000");

    act(() => useRealtimeStore.setState({ connectionState: "connected" }));
    expect(container.textContent).toBe("120000");
  });

  it.each(["announcement", "completed", "archived"] as const)("never polls a tournament that is %s", (status) => {
    act(() => root.render(<Probe status={status} />));
    act(() => useRealtimeStore.setState({ connectionState: "idle" }));
    expect(container.textContent).toBe("false");
  });
});
