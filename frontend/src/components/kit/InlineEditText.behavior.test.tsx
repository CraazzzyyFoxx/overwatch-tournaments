// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { InlineEditText } from "@/components/kit/InlineEditText";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function mount(node: ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  return container;
}

function button(scope: HTMLElement, label: string) {
  return scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

function input(scope: HTMLElement) {
  return scope.querySelector<HTMLInputElement>('input[aria-label="group name"]');
}

async function click(element: HTMLElement | null) {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}
// React overrides the input's own `value` setter to track changes; assigning through it
// makes React think nothing changed, so write via the prototype setter instead.
const nativeValueSetter = Object.getOwnPropertyDescriptor(
  HTMLInputElement.prototype,
  "value"
)?.set;

async function typeInto(field: HTMLInputElement, value: string) {
  await act(async () => {
    nativeValueSetter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("InlineEditText", () => {
  it("renames through pencil -> input -> save", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const scope = await mount(
      <InlineEditText value="Group 1" label="group name" onSave={onSave} />
    );

    expect(scope.textContent).toContain("Group 1");
    await click(button(scope, "Edit group name"));

    const field = input(scope);
    expect(field?.value).toBe("Group 1");
    await typeInto(field!, "  Group A  ");
    await click(button(scope, "Save group name"));

    expect(onSave).toHaveBeenCalledWith("Group A");
    expect(input(scope)).toBeNull();
  });

  it("keeps the draft when saving fails and drops it on cancel", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("boom"));
    const scope = await mount(
      <InlineEditText value="Group 1" label="group name" onSave={onSave} />
    );

    await click(button(scope, "Edit group name"));
    await typeInto(input(scope)!, "Group B");
    await click(button(scope, "Save group name"));

    expect(input(scope)?.value).toBe("Group B");

    await click(button(scope, "Cancel group name edit"));
    expect(input(scope)).toBeNull();
  });

  it("skips the save call when the name is unchanged", async () => {
    const onSave = vi.fn();
    const scope = await mount(
      <InlineEditText value="Group 1" label="group name" onSave={onSave} />
    );

    await click(button(scope, "Edit group name"));
    await click(button(scope, "Save group name"));

    expect(onSave).not.toHaveBeenCalled();
    expect(input(scope)).toBeNull();
  });

  it("hides the pencil when editing is not allowed", async () => {
    const scope = await mount(
      <InlineEditText value="Group 1" label="group name" canEdit={false} onSave={() => {}} />
    );
    expect(button(scope, "Edit group name")).toBeNull();
  });

  it("opens in the editor when asked to, and tells the caller once it closes: on save and on cancel", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const editor = (
      <InlineEditText value="" label="group name" startEditing onSave={onSave} onClose={onClose} />
    );

    const saved = await mount(editor);
    await typeInto(input(saved)!, "Group A");
    expect(onClose).not.toHaveBeenCalled();
    await click(button(saved, "Save group name"));
    expect(onSave).toHaveBeenCalledWith("Group A");
    expect(onClose).toHaveBeenCalledTimes(1);

    const cancelled = await mount(editor);
    await click(button(cancelled, "Cancel group name edit"));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("stays open, and says nothing to the caller, when saving fails", async () => {
    const onClose = vi.fn();
    const scope = await mount(
      <InlineEditText
        value="Group 1"
        label="group name"
        startEditing
        onSave={vi.fn().mockRejectedValue(new Error("boom"))}
        onClose={onClose}
      />
    );

    await typeInto(input(scope)!, "Group B");
    await click(button(scope, "Save group name"));

    expect(input(scope)?.value).toBe("Group B");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows what belongs to the value only while it is read", async () => {
    const scope = await mount(
      <InlineEditText value="Group 1" label="group name" onSave={() => {}}>
        <button type="button">Copy</button>
      </InlineEditText>
    );

    expect(scope.textContent).toContain("Copy");
    await click(button(scope, "Edit group name"));
    expect(scope.textContent).not.toContain("Copy");
    await click(button(scope, "Cancel group name edit"));
    expect(scope.textContent).toContain("Copy");
  });
});
