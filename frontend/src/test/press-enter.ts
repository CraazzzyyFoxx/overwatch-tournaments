import { act } from "react";

/**
 * Enter in a one-line field, as a browser performs it: the press first, then, unless something cancelled it, a click
 * on the form's submit button.
 */
export async function pressEnter(field: HTMLInputElement) {
  let submits = false;
  await act(async () => {
    field.focus();
    submits = field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  if (!submits || !field.form) return;
  const button = [...field.form.elements].find((node): node is HTMLButtonElement => (node as HTMLButtonElement).type === "submit");
  await act(async () => button?.click());
}
