// @vitest-environment happy-dom
//
// The picker works in the browser's own zone. New York here, where the clocks go forward in the night of 13 to
// 14 March 2027: 19:00 is 00:00 UTC the day before the change and 23:00 UTC the day after.
import { NextIntlClientProvider } from "next-intl";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toInstant } from "@/app/balancer/mix/mix-activity";
import messages from "@/i18n/messages/en.json";

import { MixStartField } from "./MixStartField";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const zone = process.env.TZ;
const picked = vi.fn((_: string) => {});

type Shown = { saved?: boolean; error?: "time" | "past" };

function Field({ initial, ...props }: Readonly<{ initial: string } & Shown>) {
  const [value, setValue] = useState(initial);
  return (
    <MixStartField
      {...props}
      value={value}
      onInvalidTimeChange={() => {}}
      onChange={(next) => {
        setValue(next);
        picked(next);
      }}
    />
  );
}

async function mount(initial: string, props: Shown = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <Field initial={initial} {...props} />
      </NextIntlClientProvider>
    );
  });
  return container;
}

beforeEach(() => {
  process.env.TZ = "America/New_York";
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-13T17:00:20Z") });
  picked.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  document.body.innerHTML = "";
});

describe("MixStartField", () => {
  it("keeps the picked hour on either side of the clock change", async () => {
    const container = await mount("2027-03-13T19:00");
    expect(toInstant("2027-03-13T19:00")).toBe("2027-03-14T00:00:00.000Z");

    await act(async () => container.querySelector<HTMLButtonElement>("#pickup-start")?.click());
    const nextDay = [...document.querySelectorAll<HTMLButtonElement>('[role="gridcell"] button, td button')].find(
      (day) => day.textContent === "14"
    );
    await act(async () => nextDay?.click());

    expect(picked).toHaveBeenLastCalledWith("2027-03-14T19:00");
    expect(toInstant("2027-03-14T19:00")).toBe("2027-03-14T23:00:00.000Z");
    expect(container.querySelector<HTMLInputElement>("#pickup-start-time")?.value).toBe("19:00");
  });

  it("names the zone it works in, as it is on the picked day, and promises the reminder", async () => {
    const text = (await mount("")).textContent;
    expect(text).toContain("in your time zone (EST)");
    expect(text).toContain("reminder 30 minutes before");
    expect((await mount("2027-03-14T19:00")).textContent).toContain("in your time zone (EDT)");
  });

  it.each([
    // 12:00:20 there: half an hour ahead is already less than that.
    ["2027-03-13T12:30", "so there is no reminder"],
    ["2027-03-13T12:31", "gets a reminder"],
    ["2027-03-13T12:00", "This time has passed"]
  ])("says what %s means", async (value, copy) => {
    expect((await mount(value)).textContent).toContain(copy);
  });

  it("does not call the mix's own time late, and shows a refusal of the caller's", async () => {
    expect((await mount("2027-03-13T16:00:00Z", { saved: true })).querySelector('[role="alert"]')).toBeNull();
    expect((await mount("2027-03-13T12:01", { error: "past" })).querySelector('[role="alert"]')).not.toBeNull();
  });
});
