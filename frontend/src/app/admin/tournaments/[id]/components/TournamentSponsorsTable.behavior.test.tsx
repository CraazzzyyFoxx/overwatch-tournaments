// @vitest-environment happy-dom
//
// The sponsor dialog saves with two requests: the fields, then the logo to the id the first one returned.
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import en from "@/i18n/messages/en.json";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { mutationFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import type { TournamentSponsor } from "@/types/tournament.types";
import { TournamentSponsorsTable } from "./TournamentSponsorsTable";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  createSponsor: vi.fn(),
  updateSponsor: vi.fn(),
  uploadSponsorLogo: vi.fn(),
  deleteSponsorLogo: vi.fn()
}));
vi.mock("@/services/admin.service", () => ({ default: api }));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn(), dismissFailures: vi.fn() }
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/tournaments/64/settings/prizes",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams()
}));

const TEXT = en.adminTournament.sponsors;
const VOLTIK: TournamentSponsor = {
  id: 5,
  created_at: new Date("2026-12-24T00:00:00Z"),
  updated_at: null,
  tournament_id: 64,
  name: "Voltik",
  label: null,
  url: null,
  logo_url: "https://s3.example/voltik.png",
  sort_order: 0
};
const LOGO = new File(["binary"], "logo.png", { type: "image/png" });

let container: HTMLDivElement;
let root: Root;

async function settle(turns = 4) {
  for (let turn = 0; turn < turns; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function render(sponsors: TournamentSponsor[]) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ mutationCache: new MutationCache(mutationFailures) })}>
        <TooltipProvider>
          <TournamentSponsorsTable tournamentId={64} sponsors={sponsors} disabled={false} />
        </TooltipProvider>
      </QueryClientProvider>
    );
  });
  await settle();
}

async function click(node: Element | null | undefined) {
  if (!node) throw new Error("nothing to click");
  await act(async () => {
    // A Radix menu opens on `pointerdown`.
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await settle();
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const save = () => click(dialog()?.querySelector('button[type="submit"]'));

async function openNew(name: string) {
  await click([...container.querySelectorAll("button")].find((node) => node.textContent === TEXT.add));
  await act(async () => {
    const input = dialog()!.querySelector<HTMLInputElement>('input:not([type="file"])')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openEdit() {
  await click(container.querySelector('button[aria-label="Actions for Voltik"]'));
  await click(
    [...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === TEXT.edit)
  );
}

async function pickLogo() {
  const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    input.files = [LOGO] as unknown as FileList;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  URL.createObjectURL = vi.fn(() => "blob:logo");
  URL.revokeObjectURL = vi.fn();
  api.createSponsor.mockResolvedValue({ ...VOLTIK, id: 9, logo_url: null });
  api.updateSponsor.mockResolvedValue(VOLTIK);
  api.uploadSponsorLogo.mockResolvedValue(VOLTIK);
  api.deleteSponsorLogo.mockResolvedValue(VOLTIK);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("TournamentSponsorsTable dialog", () => {
  it("uploads the picked logo to the sponsor it has just created", async () => {
    await render([]);
    await openNew("Voltik");
    await pickLogo();
    expect(dialog()!.querySelector("img")?.getAttribute("src")).toBe("blob:logo");
    expect(api.uploadSponsorLogo).not.toHaveBeenCalled();

    await save();

    expect(api.createSponsor).toHaveBeenCalledWith(64, {
      name: "Voltik",
      label: null,
      url: null,
      sort_order: 0
    });
    expect(api.uploadSponsorLogo).toHaveBeenCalledWith(9, LOGO);
  });

  it("keeps the sponsor when its logo is refused, and does not offer to create it again", async () => {
    api.uploadSponsorLogo.mockRejectedValue(new Error("Failed to upload to S3"));
    await render([]);
    await openNew("Voltik");
    await pickLogo();
    await save();

    expect(api.createSponsor).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    expect(notify.apiError).toHaveBeenCalledExactlyOnceWith(
      expect.any(Error),
      expect.objectContaining({ title: TEXT.logoError })
    );
  });

  it("deletes a stored logo only when it was removed in the dialog", async () => {
    await render([VOLTIK]);
    await openEdit();
    await save();
    expect(api.updateSponsor).toHaveBeenCalledTimes(1);
    expect(api.deleteSponsorLogo).not.toHaveBeenCalled();

    await openEdit();
    await click(dialog()!.querySelector(`button[aria-label="${en.kit.avatar.remove}"]`));
    expect(api.deleteSponsorLogo).not.toHaveBeenCalled();
    await save();

    expect(api.deleteSponsorLogo).toHaveBeenCalledWith(5);
    expect(api.uploadSponsorLogo).not.toHaveBeenCalled();
  });
});
