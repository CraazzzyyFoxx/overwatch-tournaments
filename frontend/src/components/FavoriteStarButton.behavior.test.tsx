// @vitest-environment happy-dom
// This button is nested inside clickable rows (search CommandItems, the
// profile toolbar) and gates its action on auth state, so the two ways it can
// silently misbehave are cheap to make: forgetting stopPropagation (which
// fires the row's own onSelect/onClick alongside the star) and calling the
// favorites API for an anonymous visitor instead of prompting login. Both are
// pinned here against the real component and the real useFavoritePlayers hook
// (only the services are mocked), so the add/remove branch selection is
// exercised end to end too, as is the offer of Discord messages after a star.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import FavoriteStarButton from "@/components/FavoriteStarButton";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getFavoritePlayers = vi.fn();
const addFavoritePlayer = vi.fn();
const removeFavoritePlayer = vi.fn();
const openAuthModal = vi.fn();
const preferences = vi.fn();
const updatePreferences = vi.fn();
const toast = vi.fn();

let currentUser: { id: number; linkedPlayers: { playerId: number }[] } | null = null;

vi.mock("@/services/me.service", () => ({
  default: {
    getFavoritePlayers: (...args: unknown[]) => getFavoritePlayers(...args),
    addFavoritePlayer: (...args: unknown[]) => addFavoritePlayer(...args),
    removeFavoritePlayer: (...args: unknown[]) => removeFavoritePlayer(...args),
  },
}));

vi.mock("@/services/notification.service", () => ({
  default: {
    preferences: () => preferences(),
    updatePreferences: (body: unknown) => updatePreferences(body),
  },
}));

vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { message: (...args: unknown[]) => toast(...args), success: vi.fn(), apiError: vi.fn() },
}));

// Labels come through as their message keys, so the aria-label assertions (if
// any were added) would read as the keys the component is contracted to use.
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

vi.mock("@/hooks/useAuthProfile", () => ({
  useAuthProfile: () => ({
    status: currentUser ? "authenticated" : "anonymous",
    user: currentUser,
    error: null,
    refetch: () => {},
  }),
}));

vi.mock("@/stores/auth-modal.store", () => ({
  useAuthModalStore: (select: (state: unknown) => unknown) =>
    select({ isOpen: false, nextPath: "/", open: openAuthModal, close: vi.fn() }),
}));

async function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  await act(async () => {
    await promise;
  });
}

async function mount(playerId = 42) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const parentClick = vi.fn();
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <div onClick={parentClick}>
          <FavoriteStarButton playerId={playerId} />
        </div>
      </QueryClientProvider>
    );
  });
  await tick();
  await tick();
  return { container, parentClick };
}

function starButton(container: HTMLElement): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>("button");
  expect(found, "favorite star button").toBeTruthy();
  return found!;
}

const dms = (favorites: boolean, discord_linked = true) => ({
  discord_dm: { tournament: true, matches: true, team: true, favorites, invites: true, staff: true, platform: true },
  discord_linked,
  staff_workspaces: [],
  invite_workspaces: [],
});

/** Clicks the star of a freshly mounted button and lets the offer settle. */
async function star(playerId: number) {
  const { container } = await mount(playerId);
  await act(async () => starButton(container).click());
  await tick();
  await tick();
}

beforeEach(() => {
  document.body.innerHTML = "";
  window.localStorage.clear();
  preferences.mockReset().mockResolvedValue(dms(false));
  updatePreferences.mockReset().mockResolvedValue(dms(true));
  toast.mockReset();
  currentUser = null;
  getFavoritePlayers.mockReset();
  addFavoritePlayer.mockReset();
  removeFavoritePlayer.mockReset();
  openAuthModal.mockReset();
  getFavoritePlayers.mockResolvedValue([]);
  addFavoritePlayer.mockResolvedValue(undefined);
  removeFavoritePlayer.mockResolvedValue(undefined);
});

describe("FavoriteStarButton", () => {
  it("opens the auth modal for an anonymous visitor and never calls the favorites API", async () => {
    const { container, parentClick } = await mount(42);
    const button = starButton(container);

    await act(async () => {
      button.click();
    });

    expect(openAuthModal).toHaveBeenCalledTimes(1);
    expect(addFavoritePlayer).not.toHaveBeenCalled();
    expect(removeFavoritePlayer).not.toHaveBeenCalled();
    expect(parentClick).not.toHaveBeenCalled();
  });

  it("adds the player when authenticated and not yet favorited", async () => {
    currentUser = { id: 5, linkedPlayers: [{ playerId: 50 }] };
    getFavoritePlayers.mockResolvedValue([]);
    const { container } = await mount(42);
    await tick();
    const button = starButton(container);

    await act(async () => {
      button.click();
    });
    await tick();

    expect(addFavoritePlayer).toHaveBeenCalledWith(42);
    expect(removeFavoritePlayer).not.toHaveBeenCalled();
    expect(openAuthModal).not.toHaveBeenCalled();
  });

  it("removes the player when authenticated and already favorited", async () => {
    currentUser = { id: 5, linkedPlayers: [{ playerId: 50 }] };
    getFavoritePlayers.mockResolvedValue([{ id: 42, name: "Someone" }]);
    const { container } = await mount(42);
    await tick();
    const button = starButton(container);

    await act(async () => {
      button.click();
    });
    await tick();

    expect(removeFavoritePlayer).toHaveBeenCalledWith(42);
    expect(addFavoritePlayer).not.toHaveBeenCalled();
  });

  it("never bubbles the click to a parent handler, even when authenticated", async () => {
    currentUser = { id: 5, linkedPlayers: [{ playerId: 50 }] };
    getFavoritePlayers.mockResolvedValue([]);
    const { container, parentClick } = await mount(42);
    await tick();
    const button = starButton(container);

    await act(async () => {
      button.click();
    });

    expect(parentClick).not.toHaveBeenCalled();
  });
});

describe("the offer of Discord messages", () => {
  beforeEach(() => {
    currentUser = { id: 5, linkedPlayers: [{ playerId: 50 }] };
  });

  it("is made after the first star only, and its button turns the switch on", async () => {
    await star(1);
    expect(toast).toHaveBeenCalledTimes(1);

    toast.mock.calls[0][1].action.onClick();
    expect(updatePreferences).toHaveBeenCalledWith({ discord_dm: { favorites: true } });

    // Another page view, the switch still off: declined or ignored, it is not asked again.
    await star(2);
    expect(addFavoritePlayer).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("neither comes with a star on the viewer's own player nor is used up by it", async () => {
    await star(50);
    expect(addFavoritePlayer).toHaveBeenCalledWith(50);
    expect(toast).not.toHaveBeenCalled();

    await star(1);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("is not made with the switch on, without a linked Discord, or on removing a star", async () => {
    preferences.mockResolvedValue(dms(true));
    await star(1);
    preferences.mockResolvedValue(dms(false, false));
    await star(2);
    preferences.mockResolvedValue(dms(false));
    getFavoritePlayers.mockResolvedValue([{ id: 3, name: "Someone" }]);
    await star(3);

    expect(addFavoritePlayer).toHaveBeenCalledTimes(2);
    expect(removeFavoritePlayer).toHaveBeenCalledWith(3);
    expect(toast).not.toHaveBeenCalled();
  });
});
