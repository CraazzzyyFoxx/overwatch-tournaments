// @vitest-environment happy-dom
// The right panel lends itself to the player's card and is given back as it was: folded, or the list at its own width.
import { act, useImperativeHandle, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { RAIL_WIDTH_PX, useRightPanel } from "./useBalancerLayout";

let width = RAIL_WIDTH_PX;
const handle = {
  isCollapsed: () => width === RAIL_WIDTH_PX,
  getSize: () => ({ inPixels: width, asPercentage: 0 }),
  resize: (size: number | string) => void (width = Number(size)),
  collapse: () => void (width = RAIL_WIDTH_PX),
  expand: () => {}
};

let root: Root;
let panel: ReturnType<typeof useRightPanel>;
const expose = (next: typeof panel) => void (panel = next);
function Harness({ card, onPanel }: Readonly<{ card: boolean; onPanel: typeof expose }>) {
  const right = useRightPanel(true, card);
  // As the library does it: the handle is there before the page's effects run.
  useImperativeHandle(right.panelRef, () => handle);
  useLayoutEffect(() => onPanel(right));
  return null;
}
const show = (card: boolean) => act(async () => root.render(<Harness card={card} onPanel={expose} />));

beforeEach(async () => {
  localStorage.clear();
  width = RAIL_WIDTH_PX;
  root = createRoot(document.createElement("div"));
  await show(false);
});
afterEach(() => act(() => root.unmount()));

it("folds back after the card when it was folded before", async () => {
  await show(true);
  expect(width).toBe(360);
  await show(false);
  expect(width).toBe(RAIL_WIDTH_PX);
});

it("gives the list its own width back, whatever the card was drawn out to", async () => {
  panel.toggleList();
  width = 300;
  panel.saveWidth();
  await show(true);
  width = 480;
  panel.saveWidth();
  await show(false);
  expect(width).toBe(300);
  await show(true);
  expect(width).toBe(480);
});

it("still gives the list back after the panels were gone with the card open", async () => {
  panel.toggleList();
  await show(true);
  await act(async () => root.render(null));
  await show(true);
  await show(false);
  expect(width).toBe(320);
});

it("opens the list when the card is left for it", async () => {
  await show(true);
  panel.askForList();
  await show(false);
  expect(width).toBe(320);
  expect(localStorage.getItem("balancer-players-open")).toBe("1");
});
