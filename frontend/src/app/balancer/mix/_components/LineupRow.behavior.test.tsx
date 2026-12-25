// @vitest-environment happy-dom
//
// One person at no table: the row is one big tick, and every control inside it keeps its own click. Somebody a running
// draft already holds has nothing to tick, only a sheet to open. The rotation
// hint is worded here too, from the server's reason CODE and the count beside it: a sentence from the server would be
// in one language for every reader.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { CustomGamePlayer, CustomGamePlayerPatch, RotationRecommendation } from "@/services/custom-game.service";

import { LOL_OWNER, OW_OWNER } from "../mix-owner.fixture";
import type { MixOwner } from "../pickup-lineup";
import { LineupRow } from "./LineupRow";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/PlayerRoleIcon", () => ({ default: () => null }));
vi.mock("@/components/DivisionIcon", () => ({ default: () => null }));

const onPatch = vi.fn();
const onOpen = vi.fn();

const ROW: CustomGamePlayer = {
  id: 1,
  workspace_member_id: 7,
  player_id: null,
  display_name: null,
  display: { name: "Aria#1111", tag: null, canonical: "Aria#1111", snapshot: null },
  identity: { provider: "battlenet", handle: "Aria#1111" },
  sort_order: 0,
  participation: "pool",
  role_selection_mode: "all_ranked",
  is_flex: false,
  away: false,
  roles: null,
  ranks: { tank: 2400, damage: 2600, support: 2500 },
  rank_sources: { tank: "workspace", damage: "workspace", support: "workspace" },
  author_ranks: {}
};

function hint(overrides: Partial<RotationRecommendation>): RotationRecommendation {
  return {
    workspace_member_id: 7,
    status: "must_play",
    reason: "owed_seat",
    consecutive_sat: 0,
    consecutive_played: 0,
    games_played: 0,
    ...overrides
  };
}

async function mount(
  overrides: Partial<CustomGamePlayer> = {},
  props: {
    canWrite?: boolean;
    /** A running draft holds them: the row gets no `onPatch`. */
    held?: boolean;
    owner?: MixOwner;
    rotationHint?: RotationRecommendation;
    locale?: "en" | "ru";
  } = {}
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale={props.locale ?? "en"} messages={props.locale === "ru" ? ru : en}>
        <ul>
          <LineupRow
            row={{ ...ROW, ...overrides }}
            rotationHint={props.rotationHint}
            owner={props.owner ?? OW_OWNER}
            canWrite={props.canWrite ?? true}
            mine={false}
            onPatch={props.held ? undefined : onPatch}
            onOpen={onOpen}
          />
        </ul>
      </NextIntlClientProvider>
    );
  });
  return container;
}

/** Every accessible image label the row renders; the rotation hint is one of them. */
async function labelsOf(
  locale: "en" | "ru",
  rotationHint: RotationRecommendation,
  overrides: Partial<CustomGamePlayer> = {}
): Promise<(string | null)[]> {
  const container = await mount(overrides, { locale, rotationHint });
  return [...container.querySelectorAll('[role="img"][aria-label]')].map((node) => node.getAttribute("aria-label"));
}

function click(node: Element | null) {
  if (!node) throw new Error("Expected a clickable node");
  return act(async () => {
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const byLabel = (scope: ParentNode, label: string) => scope.querySelector(`[aria-label="${label}"]`);
const tickOf = (scope: ParentNode) => byLabel(scope, "Aria#1111: playing");
const pinOf = (scope: ParentNode) => byLabel(scope, "Aria#1111: guaranteed seat");
const roleRefs = (...roles: string[]) => roles.map((role) => ({ dimension: "player_role", role }));

beforeEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("LineupRow tick", () => {
  it.each([
    ["benches a playing member", {}, "true", { participation: "benched" }],
    ["benches a pinned member", { participation: "must_play" }, "true", { participation: "benched" }],
    ["puts a benched member into play", { participation: "benched" }, "false", { away: false, participation: "pool" }],
    ["brings an away member back", { away: true }, "false", { away: false, participation: "pool" }],
    [
      "brings an away member back with the pin they left with",
      { away: true, participation: "must_play" },
      "false",
      { away: false, participation: "must_play" }
    ]
  ] satisfies [string, Partial<CustomGamePlayer>, string, CustomGamePlayerPatch][])(
    "%s",
    async (_case, overrides, checked, patch) => {
      const scope = await mount(overrides);
      expect(tickOf(scope)?.getAttribute("aria-checked")).toBe(checked);

      await click(tickOf(scope));

      expect(onPatch.mock.calls).toEqual([[patch]]);
    }
  );

  it("ticks from anywhere on the row", async () => {
    const scope = await mount();

    await click(scope.querySelector("li"));

    expect(onPatch.mock.calls).toEqual([[{ participation: "benched" }]]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("opens the player's sheet from the name, a button of its own, without ticking", async () => {
    const scope = await mount();
    const name = byLabel(scope, "Advanced settings for Aria#1111");
    expect(name?.tagName).toBe("BUTTON");

    await click(name);

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onPatch).not.toHaveBeenCalled();
  });
});

describe("LineupRow roles", () => {
  it("writes the whole selection when a role is toggled, and does not tick", async () => {
    // `roles: null` is "not configured"; once the host has touched it nothing is left to a server-side default.
    const scope = await mount();

    await click(byLabel(scope, "Tank for Aria#1111, first choice, 2400 points"));

    expect(onPatch.mock.calls).toEqual([[{ roles: roleRefs("damage", "support") }]]);
  });

  it("appends a switched-on role to the end of the stored order, not by its rank", async () => {
    // Support (2500) outranks the already-selected tank (2400), but must not jump in front of it.
    const scope = await mount({ roles: roleRefs("tank") });

    await click(byLabel(scope, "Support for Aria#1111, off, 2500 points"));

    expect(onPatch.mock.calls).toEqual([[{ roles: roleRefs("tank", "support") }]]);
  });

  it("names the first choice from the stored order, not the rank", async () => {
    const scope = await mount({ roles: roleRefs("tank", "damage") });

    expect(byLabel(scope, "Tank for Aria#1111, first choice, 2400 points")).not.toBeNull();
    expect(byLabel(scope, "Damage for Aria#1111, also plays, 2600 points")).not.toBeNull();
  });

  it("toggles the positions of the mix's own game", async () => {
    const scope = await mount(
      { roles: [{ dimension: "position", role: "jungle" }], ranks: { jungle: 2200 } },
      { owner: LOL_OWNER }
    );

    await click(byLabel(scope, "Top for Aria#1111, off, no rank"));

    expect(onPatch.mock.calls).toEqual([
      [{ roles: ["jungle", "top"].map((role) => ({ dimension: "position", role })) }]
    ]);
  });

  it("only shows the roles of a benched member: a click among them is the row's tick", async () => {
    const scope = await mount({ participation: "benched" });
    expect(byLabel(scope, "Tank for Aria#1111, first choice, 2400 points")?.hasAttribute("disabled")).toBe(true);

    // A browser hands a click on a dead glyph to the rail behind it; happy-dom has no hit testing.
    await click(byLabel(scope, "Roles for Aria#1111"));

    expect(onPatch.mock.calls).toEqual([[{ away: false, participation: "pool" }]]);
  });
});

describe("LineupRow pin", () => {
  it("guarantees a seat, and takes the guarantee back, without unticking", async () => {
    const pool = await mount();
    expect(pinOf(pool)?.getAttribute("aria-pressed")).toBe("false");
    await click(pinOf(pool));
    expect(onPatch.mock.calls).toEqual([[{ participation: "must_play" }]]);

    onPatch.mockClear();
    const pinned = await mount({ participation: "must_play" });
    expect(pinOf(pinned)?.getAttribute("aria-pressed")).toBe("true");
    await click(pinOf(pinned));
    expect(onPatch.mock.calls).toEqual([[{ participation: "pool" }]]);
  });

  it("is not offered to a benched member", async () => {
    expect(pinOf(await mount({ participation: "benched" }))).toBeNull();
  });
});

describe("LineupRow of somebody a draft holds", () => {
  it("leaves a writer the name onto the sheet and nothing to switch", async () => {
    const scope = await mount({ participation: "must_play" }, { held: true });

    expect(tickOf(scope)).toBeNull();
    expect(pinOf(scope)).toBeNull();
    expect(byLabel(scope, "Tank for Aria#1111, first choice, 2400 points")?.hasAttribute("disabled")).toBe(true);
    await click(scope.querySelector("li"));
    expect(onOpen).not.toHaveBeenCalled();

    await click(byLabel(scope, "Advanced settings for Aria#1111"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("says in words who is on the bench, with no tick to read it from", async () => {
    const scope = await mount({ participation: "benched" }, { held: true });

    expect([...scope.querySelectorAll("span")].map((node) => node.textContent)).toContain("bench");
  });
});

describe("LineupRow for a viewer", () => {
  it("has no controls: no tick, no pin, a plain name, and a click does nothing", async () => {
    const scope = await mount({}, { canWrite: false, rotationHint: hint({ consecutive_sat: 2 }) });

    expect(scope.querySelector('[role="checkbox"], button:not([disabled])')).toBeNull();
    expect(scope.textContent).toContain("Aria#1111");
    expect(scope.querySelector('[aria-label^="Sat out"]')).toBeNull();
    await click(scope.querySelector("li"));
    expect(onPatch).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("says in words who is on the bench and who is away", async () => {
    const wordsOf = async (overrides: Partial<CustomGamePlayer>) =>
      [...(await mount(overrides, { canWrite: false })).querySelectorAll("span")].map((node) => node.textContent);

    expect(await wordsOf({ participation: "benched" })).toContain("bench");
    expect(await wordsOf({ away: true })).toContain("Away");
    expect(await wordsOf({})).not.toContain("bench");
  });
});

describe("LineupRow rotation hint", () => {
  it("words an owed seat with the sat-out streak, in English", async () => {
    expect(await labelsOf("en", hint({ reason: "owed_seat", consecutive_sat: 2 }))).toContain(
      "Sat out 2 maps in a row — next to play"
    );
  });

  it("words an owed seat in Russian with the right plural", async () => {
    expect(await labelsOf("ru", hint({ reason: "owed_seat", consecutive_sat: 1 }))).toContain(
      "Сидел 1 карту подряд — очередь играть"
    );
  });

  it("words a should-rest streak from consecutive_played", async () => {
    const rest = hint({ status: "should_rest", reason: "played_streak", consecutive_played: 3, games_played: 5 });
    expect(await labelsOf("en", rest)).toContain("Played 3 maps in a row");
    expect(await labelsOf("ru", rest)).toContain("Сыграл 3 карты подряд");
  });

  it("words a should-rest by volume from games_played", async () => {
    const rest = hint({ status: "should_rest", reason: "played_most", games_played: 5 });
    expect(await labelsOf("en", rest)).toContain("Played 5 maps — time to give up the seat");
    expect(await labelsOf("ru", rest)).toContain("Сыграл 5 карт — пора уступить место");
  });

  it("stays silent on a pinned row, whose pin already says it, and on a neutral verdict", async () => {
    const owed = hint({ reason: "pinned", consecutive_played: 2 });
    expect(await labelsOf("en", owed, { participation: "must_play" })).not.toContain("Pinned by the host");
    expect(await labelsOf("en", hint({ status: "neutral", reason: "pool_fits" }))).not.toContain(
      "Seats cover the whole pool"
    );
  });
});
