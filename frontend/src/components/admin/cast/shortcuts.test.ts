// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";

import { shortcutOf, type Shortcut } from "./shortcuts";

afterEach(() => document.body.replaceChildren());

function press(
  html: string,
  selector: string,
  init: KeyboardEventInit
): Shortcut | null | undefined {
  document.body.innerHTML = html;
  let shortcut: Shortcut | null | undefined;
  window.addEventListener("keydown", (event) => (shortcut = shortcutOf(event)), { once: true });
  document
    .querySelector(selector)!
    .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
  return shortcut;
}

const CANVAS = `<div id="canvas" data-cast-keys></div>`;

describe("editor shortcuts", () => {
  it("undoes and redoes on a Russian layout too", () => {
    const keys = { key: "я", code: "KeyZ", ctrlKey: true };
    expect(press(CANVAS, "#canvas", keys)).toEqual({ type: "undo" });
    expect(press(CANVAS, "#canvas", { ...keys, shiftKey: true })).toEqual({ type: "redo" });
  });

  it.each([
    [`<input id="field" />`],
    [`<textarea id="field"></textarea>`],
    [`<div role="menu"><div id="field"></div></div>`]
  ])("leaves every key to %s", (html) => {
    for (const init of [
      { key: "Backspace" },
      { key: "ArrowLeft" },
      { key: "Escape" },
      { key: "z", code: "KeyZ", metaKey: true }
    ]) {
      expect(press(html, "#field", init)).toBeNull();
    }
  });

  it("nudges by one, by ten with Shift, and only from the canvas or the layer list", () => {
    expect(press(CANVAS, "#canvas", { key: "ArrowUp" })).toEqual({ type: "nudge", dx: 0, dy: -1 });
    expect(press(CANVAS, "#canvas", { key: "ArrowRight", shiftKey: true })).toEqual({
      type: "nudge",
      dx: 10,
      dy: 0
    });
    expect(press(`<button id="tab"></button>`, "#tab", { key: "ArrowRight" })).toBeNull();
    expect(
      press(
        `<div data-cast-keys><button id="grip" aria-roledescription="sortable"></button></div>`,
        "#grip",
        {
          key: "ArrowDown"
        }
      )
    ).toBeNull();
  });
});
