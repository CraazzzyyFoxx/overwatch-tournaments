// @vitest-environment happy-dom
//
// One seat at the table: the rating the solver balanced on, with the host's own a hover away when the ranker moved it,
// and the crown, which a captain keeps while dragged across the matchup (spec §7.2) and nobody else gains.
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";

import { OW_OWNER } from "../mix-owner.fixture";
import type { PickupSeat } from "../pickup-lineup";
import { SeatDragPreview, SeatRow } from "./SeatRow";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// dnd-kit resolves its own React copy under pnpm, so a seat renders inertly here.
const useDroppable = vi.hoisted(() =>
  vi.fn((_: { disabled?: boolean }) => ({ setNodeRef: () => {}, isOver: false }))
);
vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({ listeners: {}, setNodeRef: () => {}, isDragging: false }),
  useDroppable
}));

function seat(overrides: Partial<PickupSeat> = {}): PickupSeat {
  return {
    uuid: "8",
    name: "DemonDimon",
    display: { name: "DemonDimon", tag: null, canonical: null, snapshot: null },
    role: "tank",
    rating: 3900,
    openRating: null,
    offRole: false,
    isFlex: false,
    isCaptain: false,
    subRole: null,
    ...overrides,
  };
}

async function mount(node: ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale="en" messages={en}>
        {node}
      </NextIntlClientProvider>
    );
  });
  return container;
}

const mountPreview = (value: PickupSeat) => mount(<SeatDragPreview seat={value} owner={OW_OWNER} />);
const mountRow = (value: PickupSeat) =>
  mount(
    <SeatRow
      seat={value}
      owner={OW_OWNER}
      teamIndex={0}
      lane={null}
      canDrag
      activeDrag={null}
      onMakeCaptain={() => {}}
    />
  );

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("SeatRow", () => {
  it("shows the rating the solver used and names the host's own only when they differ", async () => {
    const title = (scope: ParentNode) =>
      [...scope.querySelectorAll("span")].find((node) => node.textContent === "3900" && node.children.length === 0)
        ?.title;

    const moved = await mountRow(seat({ rating: 3900.4, openRating: 3700 }));
    expect(title(moved)).toBe("Open rating 3700; the ranker balanced on 3900");

    const same = await mountRow(seat({ rating: 3900.4, openRating: 3900 }));
    expect(title(same)).toBe("");
  });

  it("stops taking the dragged seat once the lineup freezes mid-drag", async () => {
    const dragged = { uuid: "9", role: "tank", teamIndex: 1, lane: null, seat: seat({ uuid: "9" }) };
    for (const canDrag of [true, false]) {
      await mount(
        <SeatRow seat={seat()} owner={OW_OWNER} teamIndex={0} lane={null} canDrag={canDrag} activeDrag={dragged} />
      );
      expect(useDroppable.mock.lastCall?.[0].disabled).toBe(!canDrag);
    }
  });

  it("offers no crown to the captain who already wears it", async () => {
    const captain = await mountRow(seat({ isCaptain: true }));
    expect(captain.querySelector('[role="img"][aria-label="Captain"]')).not.toBeNull();
    expect(captain.querySelector('button[aria-label="Make captain"]')).toBeNull();

    const other = await mountRow(seat());
    expect(other.querySelector('[aria-label="Captain"]')).toBeNull();
    expect(other.querySelector('button[aria-label="Make captain"]')).not.toBeNull();
  });
});

describe("SeatDragPreview", () => {
  it("keeps the captain's crown on a dragged captain", async () => {
    const scope = await mountPreview(seat({ isCaptain: true }));

    expect(scope.textContent).toContain("DemonDimon");
    expect(scope.querySelector('[role="img"][aria-label="Captain"]')).not.toBeNull();
  });

  it("draws no crown on a dragged seat that is not the captain", async () => {
    const scope = await mountPreview(seat());

    expect(scope.textContent).toContain("DemonDimon");
    expect(scope.querySelector('[aria-label="Captain"]')).toBeNull();
  });
});
