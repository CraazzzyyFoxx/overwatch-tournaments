// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useTranslations } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ZoneMessages } from "./ZoneMessages";
import type { Zone } from "./zones";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function Line() {
  const t = useTranslations();
  return <p>{`${t("common.save" as never)} / ${t("pickBan.mixBans.none" as never)} / ${t("pickBan.room.title" as never)}`}</p>;
}

const files: Record<string, unknown> = {
  "/root": { common: { save: "Save" }, pickBan: { mixBans: { none: "No bans" } } },
  "/web": { pickBan: { room: { title: "Room" } } }
};
const fetched = vi.fn();
let container: HTMLDivElement;

const zone = (name: Zone, href: string, children: React.ReactNode) => (
  <ZoneMessages zone={name} href={href} locale="en" now={new Date(0)} timeZone="UTC">
    {children}
  </ZoneMessages>
);

async function mount(run: string) {
  const root = createRoot(container);
  await act(async () => root.render(zone("root", `/root${run}`, zone("web", `/web${run}`, <Line />))));
  return root;
}

beforeEach(() => {
  container = document.createElement("div");
  fetched.mockReset();
  fetched.mockImplementation(async (href: string) => Response.json(files[href.split("?")[0]]));
  vi.stubGlobal("fetch", fetched);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ZoneMessages", () => {
  it("reads the zone's texts on top of the root ones, a split namespace included, and asks for each file once", async () => {
    const root = await mount("?v=1");
    expect(container.textContent).toBe("Save / No bans / Room");
    await act(async () => root.unmount());

    await mount("?v=1");
    expect(container.textContent).toBe("Save / No bans / Room");
    expect(fetched.mock.calls.map(([href]) => href).sort()).toEqual(["/root?v=1", "/web?v=1"]);
  });

  it("asks again after a refusal and a cut connection, and leaves the page as it is meanwhile", async () => {
    vi.useFakeTimers();
    container.textContent = "server HTML";
    fetched.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    fetched.mockImplementationOnce(async () => new Response(null, { status: 503 }));
    fetched.mockImplementationOnce(async () => Promise.reject(new TypeError("offline")));

    await mount("?v=2");
    expect(container.textContent).toBe("server HTML");

    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(container.textContent).toBe("Save / No bans / Room");
  });
});
