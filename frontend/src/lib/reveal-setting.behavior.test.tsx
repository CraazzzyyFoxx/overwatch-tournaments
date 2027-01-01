// @vitest-environment happy-dom
//
// `revealSetting` against real `SettingGroup` / `SettingRow` markup: it finds one row once the page has drawn it,
// focuses its control and outlines it, and never lands on what the reader cannot reach.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SettingGroup, SettingRow } from "@/components/kit/SettingRow";
import { revealSetting } from "@/lib/reveal-setting";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

let container: HTMLDivElement;
let root: Root;
const scrollIntoView = vi.fn();

const render = (node: ReactNode) => act(async () => root.render(node));
const after = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const marked = () => document.querySelector("[data-setting-found]");

const row = (id: string, control: ReactNode = <Input id={id} />) => (
  <SettingRow htmlFor={id} label={id}>
    {control}
  </SettingRow>
);
const page = (rows: ReactNode = row("delay")) => (
  <SettingGroup id="streams" title="Streams">
    {rows}
  </SettingGroup>
);

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/admin/tournaments/7/settings/links");
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await after(60_000);
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

it("scrolls to the row, focuses its control and outlines it for a while", async () => {
  await render(page());
  revealSetting({ group: "streams", row: "delay" });
  await after(500);
  expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  expect(document.activeElement).toBe(document.getElementById("delay"));
  expect(marked()?.getAttribute("data-setting")).toBe("delay");
  await after(4_000);
  expect(marked()).toBeNull();
});

it("finds a row that is drawn once per game by its id and a suffix", async () => {
  await render(page([<div key="a">{row("mix-points")}</div>, <div key="b">{row("mix-points-per-win-deadlock")}</div>]));
  revealSetting({ group: "streams", row: "mix-points-per-win" });
  await after(500);
  expect(marked()?.getAttribute("data-setting")).toBe("mix-points-per-win-deadlock");
  expect(document.activeElement?.id).toBe("mix-points-per-win-deadlock");
});

it("prefers the exact row to one with a suffix", async () => {
  await render(page([<div key="a">{row("delay-pov")}</div>, <div key="b">{row("delay")}</div>]));
  revealSetting({ group: "streams", row: "delay" });
  await after(500);
  expect(marked()?.getAttribute("data-setting")).toBe("delay");
});

it("passes over a hidden row of another game", async () => {
  await render(
    page([
      <div key="a" style={{ display: "none" }}>
        {row("delay-overwatch")}
      </div>,
      <div key="b">{row("delay-deadlock")}</div>
    ])
  );
  revealSetting({ group: "streams", row: "delay" });
  await after(500);
  expect(marked()?.getAttribute("data-setting")).toBe("delay-deadlock");
});

it("never lands in the inert preview of the next page", async () => {
  await render(
    <div inert aria-hidden>
      {page()}
    </div>
  );
  revealSetting({ group: "streams", row: "delay" });
  await after(3_000);
  expect(marked()).toBeNull();
});

it("waits for the page it was sent to, not a card of the same name on the page being left", async () => {
  await render(page());
  revealSetting({ group: "streams", path: "/admin/tournaments/7/settings/roster" });
  await after(3_000);
  expect(marked()).toBeNull();
  window.history.replaceState(null, "", "/admin/tournaments/7/settings/roster");
  await after(500);
  expect(marked()?.id).toBe("streams");
});

it("waits for a row that is drawn later", async () => {
  await render(<p>Loading</p>);
  revealSetting({ group: "streams", row: "delay" });
  await after(3_000);
  await render(page());
  await after(500);
  expect(marked()?.getAttribute("data-setting")).toBe("delay");
});

it("does not take a card that is still loading for one without the row", async () => {
  await render(<div aria-busy>{page(<p>Loading</p>)}</div>);
  revealSetting({ group: "streams", row: "delay" });
  await after(5_000);
  expect(marked()).toBeNull();
  await render(<div aria-busy={false}>{page()}</div>);
  await after(500);
  expect(marked()?.getAttribute("data-setting")).toBe("delay");
});

it("waits for the registration it was sent to, not the one still open on the same page", async () => {
  await render(page());
  revealSetting({ group: "streams", row: "delay", path: "/admin/tournaments/7/settings/links?node=2" });
  await after(1_000);
  expect(marked()).toBeNull();
  window.history.replaceState(null, "", "?node=2");
  await after(500);
  expect(marked()?.getAttribute("data-setting")).toBe("delay");
});

it("settles for the card when the row does not exist", async () => {
  await render(page(<p>Not for this game</p>));
  revealSetting({ group: "streams", row: "delay" });
  await after(3_000);
  expect(marked()?.id).toBe("streams");
  expect(document.activeElement?.id).toBe("streams");
});

it("focuses the row itself when its control is disabled", async () => {
  await render(page(row("delay", <Input id="delay" disabled />)));
  revealSetting({ group: "streams", row: "delay" });
  await after(500);
  expect(document.activeElement?.getAttribute("data-setting")).toBe("delay");
});

it("focuses the button of a picker, not its hidden file input", async () => {
  await render(
    page(
      <SettingRow anchor="cover" label="Cover">
        <Input type="file" hidden />
        <Button>Upload</Button>
      </SettingRow>
    )
  );
  revealSetting({ group: "streams", row: "cover" });
  await after(500);
  expect(document.activeElement?.textContent).toBe("Upload");
});

it("gives up once the reader does something else", async () => {
  await render(<p>Loading</p>);
  revealSetting({ group: "streams", row: "delay" });
  await after(200);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  await render(page());
  await after(500);
  expect(marked()).toBeNull();
});
