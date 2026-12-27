// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useDoublePress } from "./useDoublePress";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const onEdit = vi.fn();
const onSelect = vi.fn();
const onTool = vi.fn();

function Rows() {
  const { notePress, onClickCapture } = useDoublePress(onEdit);
  const select = (id: number) => {
    notePress(id);
    onSelect(id);
  };
  return (
    <div onClickCapture={onClickCapture}>
      <button id="one" onClick={() => select(1)} />
      <button id="two" onClick={() => select(2)} />
      <button id="tool" onClick={onTool} />
    </div>
  );
}

const press = (id: string, at: number, init: MouseEventInit = {}) =>
  act(async () => {
    const event = new MouseEvent("click", { bubbles: true, detail: 1, clientX: 100, clientY: 100, ...init });
    Object.defineProperty(event, "timeStamp", { value: at });
    document.getElementById(id)!.dispatchEvent(event);
  });

async function mount() {
  const container = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(container).render(<Rows />));
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("useDoublePress", () => {
  it("edits the player pressed first, though another row is under the second press", async () => {
    await mount();
    await press("one", 1000);
    await press("two", 1200);

    expect(onEdit.mock.calls).toEqual([[1]]);
    expect(onSelect.mock.calls).toEqual([[1]]);
  });

  it("leaves presses apart in time or place, and presses of a key, alone", async () => {
    await mount();
    await press("one", 1000);
    await press("two", 1700);
    await press("one", 1900, { clientY: 146 });
    await press("one", 2000, { detail: 0, clientY: 146 });

    expect(onEdit).not.toHaveBeenCalled();
    expect(onSelect.mock.calls).toEqual([[1], [2], [1], [1]]);
  });

  it("does not run a command that came under the pointer for the second press", async () => {
    await mount();
    await press("one", 1000);
    await press("tool", 1200);

    expect(onTool).not.toHaveBeenCalled();
    expect(onEdit.mock.calls).toEqual([[1]]);
  });

  it("leaves two quick presses on a command to the command", async () => {
    await mount();
    await press("tool", 1000);
    await press("tool", 1200);

    expect(onTool).toHaveBeenCalledTimes(2);
    expect(onEdit).not.toHaveBeenCalled();
  });
});
