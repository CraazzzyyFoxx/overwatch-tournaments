// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mount, press, unmount } from "@/components/admin/cast/__fixtures__/dom";

const service = vi.hoisted(() => ({
  listStyles: vi.fn(),
  getTournamentStyle: vi.fn(),
  setTournamentStyle: vi.fn()
}));
vi.mock("@/services/cast.service", () => ({ default: service }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/tournaments/14/settings/links",
  useSearchParams: () => new URLSearchParams()
}));

import { CastStyleForm } from "./CastStyleForm";

const trigger = () => document.querySelector<HTMLElement>("#settings-cast-style")!;
const summary = (id: number, name: string) => ({
  id,
  name,
  revision: 1,
  tournaments: [],
  on_air: false
});

beforeEach(() => {
  vi.clearAllMocks();
  service.listStyles.mockResolvedValue([summary(1, "Winter"), summary(2, "Summer")]);
});
afterEach(unmount);

describe("the style of a tournament", () => {
  it.each([
    [2, "Same as the previous tournament (Summer)"],
    [null, "Same as the previous tournament (The platform’s sample)"]
  ])("says what the previous tournament gives (%s)", async (effective_style_id, label) => {
    service.getTournamentStyle.mockResolvedValue({
      choice: "inherit",
      style_id: null,
      effective_style_id
    });
    await mount(<CastStyleForm workspaceId={3} tournamentId={14} />);
    expect(trigger().textContent).toBe(label);
  });

  it("sends the picked style with the page's save bar, not before", async () => {
    service.getTournamentStyle.mockResolvedValue({
      choice: "style",
      style_id: 2,
      effective_style_id: 2
    });
    service.setTournamentStyle.mockResolvedValue({
      choice: "style",
      style_id: 1,
      effective_style_id: 1
    });
    await mount(<CastStyleForm workspaceId={3} tournamentId={14} />);

    await press(trigger());
    await press(
      [...document.querySelectorAll<HTMLElement>("[role=option]")].find(
        (o) => o.textContent === "Winter"
      )!
    );
    expect(service.setTournamentStyle).not.toHaveBeenCalled();
    await press("Save changes");
    expect(service.setTournamentStyle).toHaveBeenCalledExactlyOnceWith(3, 14, {
      choice: "style",
      style_id: 1
    });
    expect(trigger().textContent).toBe("Winter");
  });

  it("sends the platform's look as a choice of its own", async () => {
    service.getTournamentStyle.mockResolvedValue({
      choice: "inherit",
      style_id: null,
      effective_style_id: 2
    });
    service.setTournamentStyle.mockResolvedValue({
      choice: "template",
      style_id: null,
      effective_style_id: null
    });
    await mount(<CastStyleForm workspaceId={3} tournamentId={14} />);
    await press(trigger());
    await press("The platform’s sample");
    await press("Save changes");
    expect(service.setTournamentStyle).toHaveBeenCalledExactlyOnceWith(3, 14, {
      choice: "template"
    });
  });
});
