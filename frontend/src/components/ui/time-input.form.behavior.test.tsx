// @vitest-environment happy-dom
//
// The time field inside a form. Enter submits without a blur, so the form must get the time that was typed, and must
// get nothing while the text is not a time: whoever pressed Enter would otherwise send the time they had just replaced.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { pressEnter } from "@/test/press-enter";

import { TimeInput } from "./time-input";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const sent = vi.fn();

function Form({ onInvalidChange }: { onInvalidChange?: (invalid: boolean) => void }) {
  const [time, setTime] = useState("12:00");
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        sent(time);
      }}
    >
      <TimeInput value={time} onValueChange={setTime} onInvalidChange={onInvalidChange} />
      <button type="submit">Send</button>
    </form>
  );
}

async function mount(onInvalidChange?: (invalid: boolean) => void) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(<Form onInvalidChange={onInvalidChange} />));
  return container.querySelector("input")!;
}

async function type(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  sent.mockReset();
});

it.each([
  ["on its own", undefined],
  ["reporting to its form", vi.fn()]
])("sends what Enter finds typed, and nothing while that is no time, %s", async (_, onInvalidChange) => {
  const field = await mount(onInvalidChange);

  await type(field, "2575");
  await pressEnter(field);
  expect(sent).not.toHaveBeenCalled();
  expect(field.value).toBe("2575");
  expect(field.getAttribute("aria-invalid")).toBe("true");

  await type(field, "1930");
  await pressEnter(field);
  expect(sent.mock.calls).toEqual([["19:30"]]);
  expect(field.getAttribute("aria-invalid")).toBeNull();
});

it("goes back to its time once left, with nothing wrong any more", async () => {
  const field = await mount();
  await type(field, "2575");
  await pressEnter(field);
  await act(async () => field.blur());

  expect(field.value).toBe("12:00");
  expect(field.getAttribute("aria-invalid")).toBeNull();
});
