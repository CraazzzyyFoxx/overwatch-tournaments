// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { SeasonRow } from "./SeasonRow";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => undefined }) }));

let root: Root;
let container: HTMLDivElement;

const mount = (node: ReactNode) =>
  act(async () =>
    root.render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        {node}
      </NextIntlClientProvider>
    )
  );

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("opens and closes the tournaments a player's points came from", async () => {
  await mount(
    <table>
      <tbody>
        <SeasonRow
          row={{
            rank: 4,
            id: 1,
            display: { name: "Fox", tag: "#2130", canonical: "Fox#2130", snapshot: null },
            avatar_url: null,
            points: 150,
            tournaments: 7,
            titles: 1,
            podiums: 1,
            counted: [
              {
                tournament_id: 84,
                tournament_name: "Winter Cup",
                tournament_slug: "winter-cup",
                placement: 1,
                field_size: 20,
                points: 150
              }
            ]
          }}
        />
      </tbody>
    </table>
  );
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Counted tournaments: Fox"]')!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("ul")).toBeNull();

  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const item = container.querySelector("li")!;
  expect(item.querySelector('a[href="/tournaments/winter-cup"]')?.textContent).toBe("Winter Cup");
  expect(item.textContent).toContain("1st of 20");
  expect(item.textContent).toContain("150 points");

  await act(async () => toggle.click());
  expect(container.querySelector("ul")).toBeNull();
});
