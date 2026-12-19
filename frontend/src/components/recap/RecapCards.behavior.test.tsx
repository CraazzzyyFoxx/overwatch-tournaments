// @vitest-environment happy-dom
import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/error";
import type { RecapStory } from "@/types/recap.types";

import CardPanel from "./RecapCards";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/fetch", () => ({ apiFetch }));
// happy-dom has no canvas: the drawing itself is covered by RecapCardArt.test.ts and the browser.
const renderPng = vi.hoisted(() => vi.fn());
vi.mock("./RecapCardArt", () => ({
  CARD_WIDTH: 1080,
  CARD_HEIGHT: 1350,
  paintRecapCard: vi.fn().mockResolvedValue(true),
  renderRecapCardPng: renderPng,
  saveRecapCardPng: vi.fn()
}));

const TOKEN = "tok_ABCDEFGH-1234";
const OTHER = "tok_ZYXWVUTS-9876";

function story(
  over: { scope?: string; shares?: RecapStory["shares"]; awards?: boolean } = {}
): RecapStory {
  const stats = Object.fromEntries(
    [
      "tournaments",
      "podiums",
      "gold",
      "silver",
      "bronze",
      "series",
      "wins",
      "draws",
      "losses",
      "mixes",
      "rounds",
      "mix_wins",
      "maps",
      "seconds",
      "teammates",
      "opponents",
      "heroes",
      "mvp",
      "hero_damage_dealt",
      "final_blows",
      "eliminations",
      "healing_dealt",
      "damage_blocked",
      "defensive_assists"
    ].map((key) => [key, 1])
  ) as RecapStory["player"]["stats"];
  return {
    year: 2026,
    asOf: "2026-12-13",
    phase: "open",
    scope: { id: over.scope ?? "all", name: "Все турниры" },
    shares: over.shares ?? {},
    player: {
      id: "7",
      name: "Тестовый",
      role: "tank",
      title: { name: "Титул", detail: "" },
      awards: over.awards ? [{ name: "N", detail: "D", recipients: 1, rarity: "Редкая" }] : [],
      facts: [],
      heroes: [],
      arenas: [],
      stats,
      partner: null,
      rival: null,
      bestMatch: null,
      bestArena: null,
      comparison: null
    }
  };
}

function RecapCards({ story, canPublish }: { story: RecapStory; canPublish: boolean }) {
  const [shares, setShares] = useState(story.shares);
  return (
    <CardPanel story={{ ...story, shares }} canPublish={canPublish} onSharesChange={setShares} />
  );
}

const writeText = vi.fn();

async function mount(node: ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  return { container, root, rerender: (next: ReactNode) => act(async () => root.render(next)) };
}

const button = (scope: HTMLElement, label: string) =>
  [...scope.querySelectorAll("button")].find((element) => element.textContent?.includes(label)) ??
  null;

async function click(element: Element | null) {
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const linkField = (scope: HTMLElement) =>
  scope.querySelector<HTMLInputElement>('input[aria-label="Ссылка на карточку"]');
const status = (scope: HTMLElement) => scope.querySelector("[aria-live]")?.textContent ?? "";

beforeEach(() => {
  apiFetch.mockReset();
  renderPng.mockReset();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

describe("RecapCards", () => {
  it("publishes only on request, copies the public URL, then revokes it", async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ token: TOKEN })));
    const { container } = await mount(<RecapCards story={story()} canPublish />);

    // Looking at the card published nothing.
    expect(apiFetch).not.toHaveBeenCalled();
    expect(linkField(container)).toBeNull();

    await click(button(container, "Создать ссылку"));
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/v1/recap/2026/cards",
      expect.objectContaining({
        method: "POST",
        query: { scope: "all", kind: "personal" },
        skipWorkspace: true
      })
    );
    expect(linkField(container)?.value).toBe(`${window.location.origin}/recap/card/${TOKEN}`);
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/recap/card/${TOKEN}`);
    expect(button(container, "Создать ссылку")).toBeNull();

    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ revoked: true })));
    await click(button(container, "Отозвать"));
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/api/v1/recap/2026/cards",
      expect.objectContaining({ method: "DELETE", query: { scope: "all", kind: "personal" } })
    );
    expect(linkField(container)).toBeNull();
    expect(button(container, "Создать ссылку")).not.toBeNull();
  });

  it("shows no link controls when the viewer cannot publish, but still lets them download", async () => {
    const { container } = await mount(
      <RecapCards story={story({ shares: { personal: TOKEN } })} canPublish={false} />
    );
    expect(button(container, "Создать ссылку")).toBeNull();
    expect(button(container, "Отозвать")).toBeNull();
    expect(linkField(container)).toBeNull();
    expect(button(container, "Скачать PNG")).not.toBeNull();
  });

  it("starts from the shares the story already has and keeps one switch per card kind", async () => {
    const { container } = await mount(
      <RecapCards story={story({ shares: { awards: TOKEN }, awards: true })} canPublish />
    );
    expect(button(container, "Создать ссылку")).not.toBeNull();
    await click(button(container, "Награды"));
    expect(linkField(container)?.value).toContain(TOKEN);
    expect(button(container, "Отозвать")).not.toBeNull();
  });

  it("disables a card with nothing on it", async () => {
    const { container } = await mount(<RecapCards story={story()} canPublish />);
    expect(button(container, "Награды")?.disabled).toBe(true);
    expect(button(container, "Дуэт")?.disabled).toBe(true);
    expect(button(container, "Личная")?.disabled).toBe(false);
  });

  it("drops a publish that was answered after the story changed", async () => {
    let answer!: (response: Response) => void;
    apiFetch.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));
    const { container, rerender } = await mount(
      <RecapCards story={story({ scope: "1" })} canPublish />
    );

    await click(button(container, "Создать ссылку"));
    await rerender(<RecapCards story={story({ scope: "2" })} canPublish />);
    await act(async () => answer(new Response(JSON.stringify({ token: OTHER }))));

    // The answer belonged to scope 1: scope 2 shows no link, did not copy anything, and is not busy.
    expect(linkField(container)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    expect(button(container, "Создать ссылку")?.disabled).toBe(false);
  });

  it("aborts the request of a story that went away", async () => {
    let signal: AbortSignal | undefined;
    apiFetch.mockImplementationOnce((_path: string, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return new Promise(() => undefined);
    });
    const { container, rerender } = await mount(
      <RecapCards story={story({ scope: "1" })} canPublish />
    );
    await click(button(container, "Создать ссылку"));
    expect(signal?.aborted).toBe(false);
    await rerender(<RecapCards story={story({ scope: "2" })} canPublish />);
    expect(signal?.aborted).toBe(true);
  });

  it("does not reset when the parent rebuilds an identical story", async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ token: TOKEN })));
    const { container, rerender } = await mount(<RecapCards story={story()} canPublish />);
    await click(button(container, "Создать ссылку"));
    await rerender(<RecapCards story={story()} canPublish />);
    expect(linkField(container)).not.toBeNull();
  });

  it("explains a failed publish in fixed words, never in the server's", async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(500, [{ msg: "relation recap_cards does not exist", code: "internal" }])
    );
    const { container } = await mount(<RecapCards story={story()} canPublish />);
    await click(button(container, "Создать ссылку"));
    expect(status(container)).toBe("Не удалось изменить ссылку. Попробуйте ещё раз.");
    expect(container.textContent).not.toContain("recap_cards");
    expect(linkField(container)).toBeNull();
    expect(button(container, "Создать ссылку")?.disabled).toBe(false);
  });

  it("treats a publish answer without a usable token as a failure", async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ token: "../x" })));
    const { container } = await mount(<RecapCards story={story()} canPublish />);
    await click(button(container, "Создать ссылку"));
    expect(linkField(container)).toBeNull();
    expect(status(container)).toContain("Не удалось");
  });

  it("keeps the link when a revoke fails", async () => {
    apiFetch.mockRejectedValueOnce(new ApiError(429, [{ msg: "slow down", code: "rate" }]));
    const { container } = await mount(
      <RecapCards story={story({ shares: { personal: TOKEN } })} canPublish />
    );
    await click(button(container, "Отозвать"));
    expect(linkField(container)).not.toBeNull();
    expect(status(container)).toBe("Слишком много запросов. Попробуйте через минуту.");
  });

  it("points at the field when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const { container } = await mount(
      <RecapCards story={story({ shares: { personal: TOKEN } })} canPublish />
    );
    await click(button(container, "Скопировать ссылку"));
    expect(status(container)).toContain("Ctrl+C");
  });

  it("keeps touches and pointer gestures on the panel away from the slide's native listeners", async () => {
    const slide = document.createElement("div");
    const seen: string[] = [];
    for (const type of ["touchstart", "pointerdown", "wheel"])
      slide.addEventListener(type, () => seen.push(type));
    document.body.appendChild(slide);
    const stage = document.createElement("div");
    slide.appendChild(stage);
    const root = createRoot(stage);
    await act(async () => root.render(<RecapCards story={story()} canPublish />));

    const target = button(stage, "Скачать PNG")!;
    await act(async () => {
      for (const type of ["touchstart", "pointerdown", "wheel"])
        target.dispatchEvent(new Event(type, { bubbles: true }));
    });
    expect(seen).toEqual([]);
    expect(stage.querySelector("[data-noswipe]")).not.toBeNull();
  });

  it("keeps clicks and the slide's navigation keys on the panel away from React handlers above it", async () => {
    const onClick = vi.fn();
    const onKeyDown = vi.fn();
    const { container } = await mount(
      <div onClick={onClick} onKeyDown={onKeyDown}>
        <RecapCards story={story()} canPublish />
      </div>
    );
    const target = button(container, "Скачать PNG")!;
    await click(target);
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(onClick).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();

    // Escape is not a slide key: it still reaches whoever owns it.
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });
});
