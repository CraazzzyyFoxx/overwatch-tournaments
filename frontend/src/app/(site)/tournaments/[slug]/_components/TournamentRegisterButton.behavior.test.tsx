// @vitest-environment happy-dom
//
// The hero's action slot once registration has closed: the closed state while
// a latecomer could still be looking for the sign-up, a registered viewer's own
// status until the matches start, and otherwise nothing — never a dead,
// button-shaped box on a tournament that stopped asking for sign-ups.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Tournament, TournamentStatus } from "@/types/tournament.types";

import TournamentRegisterButton from "./TournamentRegisterButton";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getForm = vi.fn();
const getMyRegistration = vi.fn();
let auth: { status: string; user: unknown };
let pathname = "/tournaments/anak-cup/bracket";

vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

vi.mock("@/services/registration.service", () => ({
  default: {
    getForm: (...args: unknown[]) => getForm(...args),
    getMyRegistration: (...args: unknown[]) => getMyRegistration(...args)
  }
}));
vi.mock("@/hooks/useAuthProfile", () => ({ useAuthProfile: () => auth }));
vi.mock("@/stores/auth-modal.store", () => ({ useAuthModalStore: () => () => {} }));
// What the OPEN slot renders; this file is about the closed one.
vi.mock("@/components/registration/RegistrationWizard", () => ({ default: () => null }));
vi.mock("@/components/registration/TeamRegistrationEntry", () => ({ default: () => null }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: { href: string; children: React.ReactNode; prefetch?: boolean | null } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));

function makeTournament(status: TournamentStatus): Tournament {
  return {
    id: 88,
    created_at: new Date(0),
    updated_at: null,
    workspace_id: 3,
    name: "Anak Cup",
    slug: "anak-cup",
    start_date: new Date("2024-08-12T10:00:00Z"),
    end_date: new Date("2024-08-13T22:00:00Z"),
    description: null,
    rules: null,
    challonge_id: null,
    challonge_slug: null,
    is_finished: false,
    is_hidden: false,
    status,
    auto_transitions_enabled: true,
    discord_broadcasts_enabled: false,
    discord_dms_enabled: false,
    logs_official: false,
    pov_stream_delay_s: 0,
    // The node is open but its sign-up window closed long ago, whatever the status says.
    flow_nodes: [
      {
        id: 21,
        kind: "registration",
        name: "Registration",
        status: "open",
        config: {},
        schedule: [{ phase: "open", starts_at: "2024-08-01T10:00:00.000Z", ends_at: "2024-08-10T10:00:00.000Z" }],
        stage_id: null
      }
    ],
    stages: [],
    participants_count: 70,
    registrations_count: 75,
    teams_count: 14,
    division_grid_version_id: null,
    division_grid_version: null,
    discipline: "overwatch",
    identity_provider: "battlenet",
    roster_shape: null,
    roster_locked_by_draft: null,
    links: [],
    cover_image_url: null,
    logo_url: null
  };
}

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  getForm.mockResolvedValue({ id: 1 });
  getMyRegistration.mockResolvedValue(null);
  auth = { status: "anonymous", user: undefined };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function mount(tournament: Tournament) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <TournamentRegisterButton tournament={tournament} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  for (let tick = 0; tick < 4; tick += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

describe("the register button of an open registration node", () => {
  const openNode = (id: number, name: string) => ({
    id,
    kind: "registration" as const,
    name,
    status: "open" as const,
    config: {},
    schedule: [],
    stage_id: null
  });

  it("offers a plain label with one registration node", async () => {
    auth = { status: "authenticated", user: { id: 1 } };
    await mount({ ...makeTournament("live"), flow_nodes: [openNode(21, "Registration")] });

    expect(container.textContent).toBe(en.registration.button.register);
  });

  it("holds its place unseen until it is known who asks", async () => {
    const open = { ...makeTournament("live"), flow_nodes: [openNode(21, "Registration")] };
    auth = { status: "idle", user: undefined };
    await mount(open);
    expect(container.querySelector("button")?.classList.contains("invisible")).toBe(true);

    auth = { status: "anonymous", user: undefined };
    await mount(open);
    const button = container.querySelector("button");
    expect(button?.textContent).toBe(en.registration.button.loginToRegister);
    expect(button?.classList.contains("invisible")).toBe(false);
  });

  it("names the node when the tournament has several", async () => {
    auth = { status: "authenticated", user: { id: 1 } };
    await mount({ ...makeTournament("live"), flow_nodes: [openNode(21, "Day 1"), openNode(22, "Day 3")] });

    expect(container.textContent).toBe(en.registration.button.registerFor.replace("{node}", "Day 1"));
  });
});

describe("the slot while check-in waits for the viewer", () => {
  const checkingIn: Tournament = {
    ...makeTournament("live"),
    flow_nodes: makeTournament("live").flow_nodes?.map((node) => ({ ...node, status: "check_in", schedule: [] }))
  };

  beforeEach(() => {
    auth = { status: "authenticated", user: { id: 1 } };
    getMyRegistration.mockResolvedValue({ status: "approved", checked_in: false });
  });

  it.each(["/tournaments/anak-cup", "/tournaments/anak-cup/participants"])(
    "leaves the button to the card on %s",
    async (path) => {
      pathname = path;
      await mount(checkingIn);
      expect(container.textContent).toBe("");
    }
  );

  it("is the check-in itself on any other tab", async () => {
    pathname = "/tournaments/anak-cup/bracket";
    await mount(checkingIn);
    expect(container.textContent).toBe(en.registration.nextStep.checkIn.action);

    await act(async () => container.querySelector("button")?.click());
    expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain(en.common.confirmCheckIn);
  });

  it("still is while an earlier day is already played", async () => {
    pathname = "/tournaments/anak-cup/bracket";
    await mount({ ...checkingIn, stages: [{ status: "live" } as Tournament["stages"][number]] });
    expect(container.textContent).toBe(en.registration.nextStep.checkIn.action);
  });

  it("goes back to the status once the player has checked in", async () => {
    pathname = "/tournaments/anak-cup";
    getMyRegistration.mockResolvedValue({ status: "approved", checked_in: true });
    await mount(checkingIn);
    expect(container.textContent).toBe(en.common.approved);
  });
});

/** The node closed and nothing started: the tournament is `live`, the phase reads live. */
const closedRegistration = (tournament: Tournament): Tournament => ({
  ...tournament,
  flow_nodes: tournament.flow_nodes?.map((node) => ({ ...node, status: "closed" }))
});

describe("the action slot once registration has closed", () => {
  it("says so while a latecomer could still be looking for the sign-up", async () => {
    // Live because a registration node is open (its sign-up window long over): the phase reads registration.
    await mount(makeTournament("live"));

    expect(container.textContent).toBe(en.registration.button.closed);
  });

  it("says nothing once the teams are being formed", async () => {
    await mount(closedRegistration(makeTournament("live")));

    expect(container.textContent).toBe("");
  });

  it("shows a registered viewer their own status instead, until the matches start", async () => {
    auth = { status: "authenticated", user: { id: 1 } };
    getMyRegistration.mockResolvedValue({ status: "approved" });

    // Registration closed, no stage live yet: the teams are being formed.
    await mount(closedRegistration(makeTournament("live")));
    const link = container.querySelector("a");
    expect(link?.textContent).toBe(en.common.approved);
    expect(link?.getAttribute("href")).toBe("/tournaments/anak-cup/participants");

    await mount({ ...closedRegistration(makeTournament("live")), stages: [{ status: "live" } as Tournament["stages"][number]] });
    expect(container.textContent).toBe("");
  });

  it("does not call an incomplete entry one under review", async () => {
    auth = { status: "authenticated", user: { id: 1 } };
    getMyRegistration.mockResolvedValue({ status: "insufficient_data" });

    await mount(closedRegistration(makeTournament("live")));
    expect(container.textContent).toBe(en.registration.nextStep.incomplete.title);
  });
});
