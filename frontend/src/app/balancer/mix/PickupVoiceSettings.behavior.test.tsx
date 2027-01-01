// @vitest-environment happy-dom
//
// Where a mix's players sit in Discord, picked once in the settings:
//
//  1. no voice category in the workspace -> nothing to pick, so it says what to fix instead of showing empty selects;
//  2. a pick is the mix's WHOLE voice state (`voicePatch`), because the endpoint replaces it rather than patching;
//  3. a voice another open mix already took is labelled with that mix, but still selectable -- two mixes sharing a
//     voice is legal, just usually a mistake;
//  4. a saved voice that is no longer in the category still renders, or the host would silently lose the pick;
//  5. a permission the bot lacks disables the voice and is named on the lobby it concerns.
//
// Moving people is `LobbyVoiceMenu`, tested beside it.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createContext, useContext, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CustomGame,
  CustomGameLobby,
  MixVoiceOptions,
} from "@/services/custom-game.service";

import { voicePatch } from "./pickup-voice";
import { PickupVoiceSettings } from "./PickupVoiceSettings";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Values matter here (which team, which lobby, which mix is holding a voice),
// so the stand-in renders them next to the key instead of the key alone.
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values == null
      ? key
      : `${key}(${Object.entries(values)
          .map(([name, value]) => `${name}=${value}`)
          .join(",")})`,
}));

// Radix renders its items in a portal behind a pointer-driven trigger. The
// stand-in keeps the same contract (root owns the value, items report a pick)
// as plain DOM, so a pick is a click.
const SelectCtx = createContext<{ onValueChange?: (value: string) => void; disabled?: boolean }>({});
vi.mock("@craazzzyyfoxx/admin-kit/ui/select", () => ({
  Select: ({
    children,
    onValueChange,
    disabled,
  }: {
    children: ReactNode;
    value?: string;
    onValueChange?: (value: string) => void;
    disabled?: boolean;
  }) => (
    <SelectCtx.Provider value={{ onValueChange, disabled }}>
      <div data-select="">{children}</div>
    </SelectCtx.Provider>
  ),
  SelectTrigger: ({ children, ...rest }: { children: ReactNode }) => (
    <button type="button" disabled={useContext(SelectCtx).disabled} {...rest}>
      {children}
    </button>
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectItem: ({
    children,
    value,
    disabled,
  }: {
    children: ReactNode;
    value: string;
    disabled?: boolean;
  }) => {
    const ctx = useContext(SelectCtx);
    return (
      <button type="button" role="option" aria-selected="false" disabled={disabled} onClick={() => ctx.onValueChange?.(value)}>
        {children}
      </button>
    );
  },
}));

const onSave = vi.fn();

function lobby(overrides: Partial<CustomGameLobby> = {}): CustomGameLobby {
  return {
    lobby_index: 0,
    selected_variant_index: 0,
    next_map_id: null,
    balanced_at: null,
    team1_voice_channel_id: null,
    team2_voice_channel_id: null,
    ...overrides,
  };
}

function game(overrides: Partial<CustomGame> = {}): CustomGame {
  return {
    id: 3,
    workspace_id: 7,
    host_user_id: 9,
    co_hosts: [],
    host_display_name: null,
    name: "Thursday scrim",
    status: "balanced",
    settings: { points_per_win: 0, rating_mode: "points", team_names: {}, workspace_discord_channel_id: null },
    created_at: null,
    lobby_count: 1,
    lobbies: [lobby()],
    roster_shape: null,
    players: [],
    matches_count: 0,
    last_match_at: null,
    self_signup: "closed",
    self_role_edit: false,
    general_voice_channel_id: null,
    ...overrides,
  };
}

function options(overrides: Partial<MixVoiceOptions> = {}): MixVoiceOptions {
  return {
    category_id: "100",
    category_missing_permissions: null,
    general: [{ id: "1", name: "Waiting room", missing_permissions: null }],
    team: [
      { id: "2", name: "Alpha", missing_permissions: null },
      { id: "3", name: "Bravo", missing_permissions: null },
    ],
    error: null,
    ...overrides,
  };
}

function tick() {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

async function mount(
  props: {
    game?: CustomGame;
    games?: CustomGame[];
    options?: MixVoiceOptions;
  } = {},
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <PickupVoiceSettings
        game={props.game ?? game()}
        games={props.games ?? []}
        options={props.options ?? options()}
        optionsLoading={false}
        saving={false}
        onSave={onSave}
      />,
    );
  });
  await act(async () => {
    await tick();
  });
  return container;
}

function click(node: Element | null | undefined) {
  if (!node) throw new Error("Expected a clickable node");
  return act(async () => {
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await tick();
  });
}

/** The select whose trigger carries this accessible name. */
function selectByLabel(scope: ParentNode, label: string) {
  const trigger = [...scope.querySelectorAll("button")].find(
    (node) => node.getAttribute("aria-label") === label,
  );
  const root = trigger?.closest("[data-select]");
  if (!root) throw new Error(`No select labelled ${label}`);
  return root;
}

function optionByText(scope: ParentNode, text: string) {
  return (
    [...scope.querySelectorAll<HTMLButtonElement>("[role='option']")].find((node) =>
      node.textContent?.includes(text),
    ) ?? null
  );
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("PickupVoiceSettings", () => {
  it("tells the host where to configure voices instead of showing empty pickers", async () => {
    const container = await mount({ options: options({ category_id: null, general: [], team: [] }) });

    expect(container.textContent).toContain("notConfigured");
    expect(container.querySelectorAll("[data-select]").length).toBe(0);
  });

  it("says Discord could not be reached while the category is still configured", async () => {
    const container = await mount({ options: options({ error: "discord timeout" }) });

    expect(container.textContent).toContain("unreachable");
  });

  it("saves the mix's whole voice state when one team voice is picked", async () => {
    const current = game({
      lobby_count: 2,
      general_voice_channel_id: "1",
      lobbies: [lobby({ team2_voice_channel_id: "3" }), lobby({ lobby_index: 1 })],
    });
    const container = await mount({ game: current });

    await click(optionByText(selectByLabel(container, "teamInLobby(n=1,letter=A)"), "Alpha"));

    expect(onSave).toHaveBeenCalledWith(
      voicePatch(current, { lobbyIndex: 0, team: 1, channelId: "2" }),
    );
  });

  it("names every picker for its own lobby, so two lobbies never offer the same control twice", async () => {
    const container = await mount({
      game: game({ lobby_count: 2, lobbies: [lobby(), lobby({ lobby_index: 1 })] }),
    });

    const names = [...container.querySelectorAll("button")]
      .map((node) => node.getAttribute("aria-label"))
      .filter((name): name is string => name != null);

    expect(names).toContain("teamInLobby(n=1,letter=A)");
    expect(names).toContain("teamInLobby(n=1,letter=B)");
    expect(new Set(names).size).toBe(names.length);
  });

  it("clears a pick through the none item", async () => {
    const current = game({ lobbies: [lobby({ team1_voice_channel_id: "2" })] });
    const container = await mount({ game: current });

    await click(optionByText(selectByLabel(container, "team(n=1)"), "none"));

    expect(onSave).toHaveBeenCalledWith(
      voicePatch(current, { lobbyIndex: 0, team: 1, channelId: null }),
    );
  });

  it("marks a voice another open mix is using, and still lets this mix take it", async () => {
    const container = await mount({
      games: [
        game({ id: 3 }),
        game({
          id: 4,
          name: "Friday cup",
          lobbies: [lobby({ lobby_index: 1, team1_voice_channel_id: "3" })],
        }),
      ],
    });

    const bravo = optionByText(selectByLabel(container, "team(n=2)"), "Bravo");
    expect(bravo?.textContent).toContain("busy(mix=Friday cup,letter=B)");
    expect(bravo?.disabled).toBe(false);
  });

  it("keeps a saved voice that left the category visible rather than losing it silently", async () => {
    const container = await mount({
      game: game({ lobbies: [lobby({ team1_voice_channel_id: "77" })] }),
    });

    expect(selectByLabel(container, "team(n=1)").textContent).toContain("outsideCategory");
  });

  it("refuses a voice the bot cannot use, and names the missing permission on its lobby", async () => {
    const container = await mount({
      game: game({
        lobby_count: 2,
        lobbies: [lobby({ team1_voice_channel_id: "2" }), lobby({ lobby_index: 1 })],
      }),
      options: options({
        team: [
          { id: "2", name: "Alpha", missing_permissions: ["move_members"] },
          { id: "3", name: "Bravo", missing_permissions: null },
        ],
      }),
    });

    const alerts = [...container.querySelectorAll("[role='alert']")];
    expect(alerts.map((node) => node.textContent)).toEqual(["missing(permissions=permission.move_members)"]);
    expect(alerts[0].closest("[role='group']")?.getAttribute("aria-label")).toBe("lobby(letter=A)");
    expect(optionByText(selectByLabel(container, "teamInLobby(n=1,letter=A)"), "Alpha")?.disabled).toBe(true);
  });

  it("says a gap of the whole category once, not on every lobby", async () => {
    const container = await mount({
      game: game({ lobby_count: 2, lobbies: [lobby(), lobby({ lobby_index: 1 })] }),
      options: options({ category_missing_permissions: ["connect"] }),
    });

    const alerts = [...container.querySelectorAll("[role='alert']")];
    expect(alerts.map((node) => node.textContent)).toEqual(["missing(permissions=permission.connect)"]);
  });
});
