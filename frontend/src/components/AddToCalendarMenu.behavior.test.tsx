// @vitest-environment happy-dom
//
// The menu opens from the keyboard and its links point at the page's own feed
// on the host being read.
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import en from "@/i18n/messages/en.json";

import { AddToCalendarMenu } from "./AddToCalendarMenu";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("offers the feed to calendar apps and to Google", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale="en" messages={en}>
        <AddToCalendarMenu pagePath="/tournaments/cup" />
      </NextIntlClientProvider>
    );
  });
  const trigger = container.querySelector("button")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });

  const webcal = `webcal://${window.location.host}/tournaments/cup/calendar.ics`;
  const items = [...document.querySelectorAll('[role="menuitem"]')];
  expect(items.map((item) => item.textContent)).toEqual(["Subscribe", "Google Calendar", "Copy link"]);
  expect(items[0].getAttribute("href")).toBe(webcal);
  expect(items[1].getAttribute("href")).toBe(
    `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`
  );
});
