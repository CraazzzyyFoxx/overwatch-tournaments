import { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { createRoot, type Root } from "react-dom/client";

import { en as kitEn } from "@craazzzyyfoxx/admin-kit/messages";
import messages from "@/i18n/messages/en.json";
import { useAuthProfileStore } from "@/stores/auth-profile.store";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let root: Root | undefined;

/** Lets the queries, the mutations and what they render settle. */
export async function settle() {
  for (let turn = 0; turn < 5; turn += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

/** Pass the client of an earlier mount to come back to a page within one session. */
export async function mount(
  node: ReactNode,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ ...messages, ...kitEn }}>
          {node}
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await settle();
  return client;
}

/** The system chooser gave these files to the picker that takes this kind. */
export async function chooseFile(accept: string, file: File) {
  const input = document.querySelector<HTMLInputElement>(`input[type=file][accept="${accept}"]`)!;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
}

export async function unmount() {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
}

/** Signed in with these grants in workspace 3. */
export function signIn(...permissions: string[]) {
  useAuthProfileStore.setState({
    status: "authenticated",
    user: {
      id: 1,
      username: "organizer",
      roles: [],
      permissions: [],
      denies: [],
      isSuperuser: false,
      linkedPlayers: [],
      workspaces: [{ workspace_id: 3, slug: "gnc", roles: [], permissions }]
    }
  });
}

/** The last control with this text or name: a dialog's button comes after the page's own. */
export function control(name: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>("button, a, [role=menuitem], [role=option], input")
  ].findLast(
    (node) => node.textContent?.trim() === name || node.getAttribute("aria-label") === name
  );
  if (!found) throw new Error(`No control "${name}" in: ${document.body.textContent}`);
  return found;
}

/** Menus and selects open on the pointer, options are chosen from the keyboard, buttons act on the click. */
export async function press(target: string | HTMLElement) {
  const node = typeof target === "string" ? control(target) : target;
  await act(async () => {
    if (node.getAttribute("role") === "option") {
      node.focus();
      node.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      return;
    }
    const init = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" };
    node.dispatchEvent(new PointerEvent("pointerdown", init));
    node.dispatchEvent(new PointerEvent("pointerup", init));
    node.click();
  });
  await settle();
}
