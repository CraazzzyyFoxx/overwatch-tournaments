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

const answer = (known: object) => ({
  choice: "inherit",
  theme: null,
  style_id: null,
  effective_theme: null,
  effective_style_id: null,
  ...known
});
const pick = (name: string) =>
  press([...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => o.textContent === name)!);

beforeEach(() => {
  vi.clearAllMocks();
  service.listStyles.mockResolvedValue([summary(1, "Winter"), summary(2, "Summer")]);
});
afterEach(unmount);

describe("the style of a tournament", () => {
  it.each([
    ["Summer", { effective_style_id: 2 }],
    ["Arena", { effective_theme: "arena" }],
    ["The platform’s sample", {}]
  ])("says what the previous tournament gives (%s)", async (name, effective) => {
    service.getTournamentStyle.mockResolvedValue(answer(effective));
    await mount(<CastStyleForm workspaceId={3} tournamentId={14} />);
    expect(trigger().textContent).toBe(`Same as the previous tournament (${name})`);
  });

  it("sends a ready theme by its name, and shows it as the choice", async () => {
    service.getTournamentStyle.mockResolvedValue(answer({}));
    service.setTournamentStyle.mockResolvedValue(
      answer({ choice: "theme", theme: "poster", effective_theme: "poster" })
    );
    await mount(<CastStyleForm workspaceId={3} tournamentId={14} />);
    await press(trigger());
    await pick("“Poster” theme");
    await press("Save changes");
    expect(service.setTournamentStyle).toHaveBeenCalledExactlyOnceWith(3, 14, { choice: "theme", theme: "poster" });
    expect(trigger().textContent).toBe("“Poster” theme");
  });

  it("sends the picked style with the page's save bar, not before", async () => {
    service.getTournamentStyle.mockResolvedValue(answer({ choice: "style", style_id: 2, effective_style_id: 2 }));
    service.setTournamentStyle.mockResolvedValue(answer({ choice: "style", style_id: 1, effective_style_id: 1 }));
    await mount(<CastStyleForm workspaceId={3} tournamentId={14} />);

    await press(trigger());
    await pick("Winter");
    expect(service.setTournamentStyle).not.toHaveBeenCalled();
    await press("Save changes");
    expect(service.setTournamentStyle).toHaveBeenCalledExactlyOnceWith(3, 14, {
      choice: "style",
      style_id: 1
    });
    expect(trigger().textContent).toBe("Winter");
  });

  it("sends the platform's look as a choice of its own", async () => {
    service.getTournamentStyle.mockResolvedValue(answer({ effective_style_id: 2 }));
    service.setTournamentStyle.mockResolvedValue(answer({ choice: "template" }));
    await mount(<CastStyleForm workspaceId={3} tournamentId={14} />);
    await press(trigger());
    await press("The platform’s sample");
    await press("Save changes");
    expect(service.setTournamentStyle).toHaveBeenCalledExactlyOnceWith(3, 14, {
      choice: "template"
    });
  });
});
