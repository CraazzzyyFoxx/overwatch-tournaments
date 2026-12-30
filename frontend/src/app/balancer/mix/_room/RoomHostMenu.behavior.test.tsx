// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { DraftMutations } from "@/hooks/useDraftData";
import type { DraftBoard, DraftPick } from "@/types/draft.types";

import { RoomHostMenu } from "./RoomHostMenu";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key)
}));

const autopick = vi.fn();
const lifecycle = vi.fn();
const mutations = {
  autopick: { mutate: autopick, isPending: false },
  lifecycle: { mutate: lifecycle, isPending: false },
  extendClock: { mutate: vi.fn(), isPending: false }
} as unknown as DraftMutations;

const pick = (id: number, player: number | null, status = player == null ? "on_clock" : "completed") =>
  ({ id, overall_no: id, draft_team_id: id * 10, status, picked_player_id: player, version: 1 }) as DraftPick;
/** Player 1 on pick 1, player 2 on pick 2, and so on; the last pick is on the clock. */
const boardOf = (...picks: DraftPick[]) =>
  ({
    session: { id: 7, status: "live" },
    picks,
    current_pick: picks.at(-1),
    teams: picks.map(({ draft_team_id: id }) => ({ id, name: `Team ${id}` })),
    players: [1, 2, 9].map((id) => ({ id, display: { name: `P${id}` } }))
  }) as unknown as DraftBoard;

let root: Root;
const show = (board: DraftBoard) =>
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <RoomHostMenu
          phase="draft"
          board={board}
          draftMutations={mutations}
          heroEncounterId={null}
          heroState={null}
          heroQueryKey={[]}
          adminOpen={false}
          onAdminOpenChange={() => {}}
          cancellingMatch={false}
          onCancelMatch={() => {}}
        />
      </QueryClientProvider>
    )
  );
const openMenu = () =>
  act(() => {
    document.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
const item = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((node) => node.textContent?.startsWith(name))!;
const press = (name: string) => act(() => item(name).click());

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  document.body.innerHTML = "";
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => act(() => root.unmount()));

it("acts on the picks it was opened on", () => {
  show(boardOf(pick(1, 1), pick(2, null)));
  openMenu();
  press("autopick");
  expect(autopick).toHaveBeenCalledWith({ pickId: 2, teamId: 20, version: 1 });

  openMenu();
  press("rollback");
  expect(lifecycle).toHaveBeenCalledWith({ sessionId: 7, action: "rollback", pick: pick(1, 1) }, expect.anything());
});

it.each([
  ["a captain picks", [pick(1, 1), pick(2, 2), pick(3, null)], 'picked:{"pick":2,"team":"Team 20","player":"P2"}'],
  ["the last pick is made again", [pick(1, 9), pick(2, null)], 'picked:{"pick":1,"team":"Team 10","player":"P9"}']
])("refuses the rollback under an open menu when %s, and says what happened", (_, picks, said) => {
  show(boardOf(pick(1, 1), pick(2, null)));
  openMenu();
  show(boardOf(...picks));

  expect(item("rollback").textContent).toContain(said);
  press("rollback");
  expect(lifecycle).not.toHaveBeenCalled();
});

it("refuses the autopick under an open menu once the captain has picked", () => {
  show(boardOf(pick(1, 1), pick(2, null)));
  openMenu();
  show(boardOf(pick(1, 1), pick(2, 2), pick(3, null)));

  expect(item("autopick").getAttribute("aria-disabled")).toBe("true");
  press("autopick");
  expect(autopick).not.toHaveBeenCalled();
});
