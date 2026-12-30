// @vitest-environment happy-dom
//
// One claim: dragging a stage above the one that feeds it asks first, and only a
// yes writes, the flow and the phases in one edit. Any other drag moves the
// phases alone.
import { ru as kitMessages } from "@craazzzyyfoxx/admin-kit/messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ru from "@/i18n/messages/ru.json";
import type { Stage } from "@/types/tournament.types";

import { StageList } from "./components/StageList";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const writes: string[] = [];
const updateStage = vi.fn(async (id: number, body: { order: number }) => {
  writes.push(`stage ${id} → ${body.order}`);
});
const applyChanges = vi.fn();
const getAdminFlow = vi.fn();
// What the server has when a drag is planned or confirmed.
let saved: Stage[] = [];

vi.mock("@/services/admin.service", () => ({
  default: {
    updateStage: (id: number, body: { order: number }) => updateStage(id, body),
    getStages: async () => saved,
    getStagesProgress: async () => []
  }
}));
vi.mock("@/services/flow.service", () => ({
  default: {
    getAdmin: () => getAdminFlow(),
    applyChanges: (id: number, changes: unknown) => applyChanges(id, changes)
  }
}));

// The drop is what this pins, not dnd-kit's pointer maths: the kit reports the new array and the dragged item.
let drop: ((next: Stage[], moved: Stage) => void) | undefined;
vi.mock("@/components/kit/SortableRows", () => ({
  SortableRows: ({
    items,
    onReorder,
    children
  }: {
    items: readonly Stage[];
    onReorder: (next: Stage[], moved: Stage) => void;
    children: (item: Stage) => ReactNode;
  }) => {
    drop = onReorder;
    return <div>{items.map((item) => children(item))}</div>;
  },
  useSortableRow: () => ({ ref: () => {}, style: {}, handleProps: {}, isDragging: false }),
  SortableGrip: ({ label }: { label: string }) => <button type="button" aria-label={label} />
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/admin/tournaments/84/bracket",
  useSearchParams: () => new URLSearchParams()
}));

const stage = (id: number, name: string, order: number, stage_type: string) =>
  ({ id, tournament_id: 84, name, stage_type, order, node_id: id * 10, status: "draft", items: [{ id, inputs: [] }] }) as unknown as Stage;
const playoff = stage(1, "Плей-офф", 0, "single_elimination");
const group = stage(2, "Группа", 1, "round_robin");

const flowWith = (edges: [number, number, string, number, string][], playoffStatus = "draft") => ({
  nodes: [
    { id: 5, kind: "formation", name: "Команды", config: {}, status: "completed", position_x: 0, position_y: 0 },
    { id: 10, kind: "stage", name: "Плей-офф", config: {}, status: playoffStatus, stage_id: 1, position_x: 300, position_y: 0 },
    { id: 9, kind: "filter", name: "Топ", config: { mode: "top", n: 8 }, status: "pending", position_x: 600, position_y: 0 },
    { id: 20, kind: "stage", name: "Группа", config: {}, status: "draft", stage_id: 2, position_x: 900, position_y: 0 }
  ],
  edges: edges.map(([id, source_node_id, source_port, target_node_id, target_port]) => ({
    id,
    source_node_id,
    source_port,
    target_node_id,
    target_port
  }))
});
const PLAYOFF_FIRST: [number, number, string, number, string][] = [
  [1, 5, "teams", 10, "participants"],
  [2, 10, "ranking", 9, "ranking"],
  [3, 9, "passed", 20, "participants"]
];

let container: HTMLDivElement;
let root: Root;
const failed = vi.fn();
const onChanged = vi.fn();

async function settle(times = 6) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.getMutationCache().config.onError = (error) => failed((error as Error).message);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ru" messages={{ ...ru, ...kitMessages }}>
        <QueryClientProvider client={client}>
          <StageList
            tournamentId={84}
            stages={[playoff, group]}
            progressByStageId={new Map()}
            selectedStageId={null}
            onSelect={() => {}}
            onChanged={onChanged}
          />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  await settle();
}

const listedNames = () =>
  [...container.querySelectorAll('button[aria-label^="Изменить порядок"]')].map((grip) => grip.getAttribute("aria-label"));

async function dragGroupUp() {
  act(() => drop!([group, playoff], group));
  await settle();
}

async function answer(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
    (each) => each.textContent === label
  );
  await act(async () => button!.click());
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  writes.length = 0;
  saved = [playoff, group];
  getAdminFlow.mockResolvedValue(flowWith(PLAYOFF_FIRST));
  applyChanges.mockImplementation(async () => {
    writes.push("flow");
    return flowWith(PLAYOFF_FIRST);
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Dragging a stage", () => {
  it("asks before it goes against the flow, and writes nothing until the answer", async () => {
    await mount();
    await dragGroupUp();

    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("Поставить этап «Группа» перед «Плей-офф»?");
    expect([...dialog.querySelectorAll("dd")].map((line) => line.textContent)).toEqual([
      "Команды → Плей-офф → Группа",
      "Команды → Группа → Плей-офф"
    ]);
    expect(dialog.querySelector("strong")?.textContent).toBe("Группа");
    expect(dialog.textContent).toContain("В «Плей-офф» пройдут 8 лучших команд.");
    expect(writes).toEqual([]);

    await answer("Переставить");
    expect(writes).toEqual(["flow"]);
    expect(applyChanges.mock.calls[0][1].stage_orders).toEqual({ 2: 0, 1: 1 });
    expect(applyChanges.mock.calls[0][1].edges.map((edge: { id: number; source: number; target: number }) => [edge.id, edge.source, edge.target])).toEqual([
      [1, 5, 20],
      [2, 20, 9],
      [3, 9, 10]
    ]);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it("does not claim the teams reach a playoff nothing feeds", async () => {
    getAdminFlow.mockResolvedValue(flowWith(PLAYOFF_FIRST.slice(1)));
    await mount();
    await dragGroupUp();

    expect([...document.querySelectorAll('[role="alertdialog"] dd')].map((line) => line.textContent)).toEqual([
      "Плей-офф → Группа",
      "Команды → Группа → Плей-офф"
    ]);
  });

  it("puts the row back on cancel and writes nothing", async () => {
    await mount();
    const before = listedNames();
    await dragGroupUp();
    expect(listedNames()).toEqual([...before].reverse());

    await answer("Отмена");
    expect(listedNames()).toEqual(before);
    expect(writes).toEqual([]);
  });

  it("moves only the phases when the stages are not wired to each other", async () => {
    getAdminFlow.mockResolvedValue(flowWith([]));
    await mount();
    await dragGroupUp();

    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(applyChanges).not.toHaveBeenCalled();
    expect(writes.sort()).toEqual(["stage 1 → 1", "stage 2 → 0"]);
  });

  it("says why a started stage stays and puts the row back", async () => {
    getAdminFlow.mockResolvedValue(flowWith(PLAYOFF_FIRST, "live"));
    await mount();
    const before = listedNames();
    await dragGroupUp();

    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(failed).toHaveBeenCalledWith(expect.stringContaining("«Плей-офф» уже вышел из черновика"));
    expect(listedNames()).toEqual(before);
    expect(writes).toEqual([]);
  });

  it("asks again when the flow was edited while the question was open", async () => {
    await mount();
    await dragGroupUp();
    const edited = flowWith(PLAYOFF_FIRST);
    edited.nodes[2].config = { mode: "top", n: 4 };
    getAdminFlow.mockResolvedValue(edited);

    await answer("Переставить");
    expect(writes).toEqual([]);
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("В «Плей-офф» пройдут 4 лучшие команды.");
    expect(dialog.querySelector('[role="status"]')?.textContent).toContain("схему турнира изменили");

    await answer("Переставить");
    expect(writes).toEqual(["flow"]);
  });

  it("refuses on confirmation what became impossible while the question was open", async () => {
    await mount();
    await dragGroupUp();
    getAdminFlow.mockResolvedValue(flowWith(PLAYOFF_FIRST, "ready"));

    await answer("Переставить");
    expect(writes).toEqual([]);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(failed).toHaveBeenCalledWith(expect.stringContaining("«Плей-офф» уже вышел из черновика"));
  });

  it("asks for another drag when the stage it was dropped next to is gone", async () => {
    await mount();
    await dragGroupUp();
    saved = [group];

    await answer("Переставить");
    expect(writes).toEqual([]);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(failed).toHaveBeenCalledWith(expect.stringContaining("Перетащите этап ещё раз"));
  });

  it("puts the row back and refetches when the server refuses the edit", async () => {
    applyChanges.mockRejectedValueOnce(new Error("refused"));
    await mount();
    await dragGroupUp();
    await answer("Переставить");

    expect(writes).toEqual([]);
    expect(failed).toHaveBeenCalledWith("refused");
    expect(onChanged).toHaveBeenCalled();
    expect(listedNames()[0]).toContain("Плей-офф");
  });
});

describe("The phase menu", () => {
  it("refuses to run a stage in parallel with the one that feeds it", async () => {
    await mount();
    const menu = container.querySelector<HTMLElement>('button[aria-label="Фаза этапа «Группа»"]')!;
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await settle();
    const parallel = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) =>
      item.textContent?.startsWith("Параллельно")
    );
    await act(async () => parallel!.click());
    await settle();

    expect(failed).toHaveBeenCalledWith(expect.stringContaining("«Группа» получает участников из «Плей-офф»"));
    expect(writes).toEqual([]);
  });
});
