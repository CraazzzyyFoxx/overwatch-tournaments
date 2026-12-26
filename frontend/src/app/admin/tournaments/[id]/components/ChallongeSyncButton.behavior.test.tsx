// @vitest-environment happy-dom
//
// Hub header Challonge sync. What is pinned here:
//  1. an import that fits the counted quota runs on click;
//  2. a quota Challonge says is spent, or one too small for this tournament's import, disables the button.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import type { ChallongeBudget } from "@/types/admin.types";
import { ChallongeSyncButton } from "./ChallongeSyncButton";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const challongeBudget = vi.fn();
const challongeImport = vi.fn();

vi.mock("@/services/admin.service", () => ({
  default: {
    challongeBudget: (...args: unknown[]) => challongeBudget(...args),
    challongeImport: (...args: unknown[]) => challongeImport(...args),
    challongeSyncLog: () => Promise.resolve([])
  }
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn() } }));
vi.mock("@/lib/datetime/client", () => ({ useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }) }));
vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  // `vi.mock` factories are hoisted above static imports, so the messages load here.
  const { default: en } = await import("@/i18n/messages/en.json");
  return {
    ...actual,
    useTranslations: (namespace?: string) =>
      actual.createTranslator({ locale: "en", messages: en, namespace: namespace as never }),
    useLocale: () => "en"
  };
});

const budget = (overrides: Partial<ChallongeBudget> = {}): ChallongeBudget => ({
  limit: 500,
  window_days: 30,
  used: 10,
  remaining: 490,
  spent_until: null,
  import_cost: 2,
  ...overrides
});
const mounted: Root[] = [];

async function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ChallongeSyncButton tournamentId={7} />
        </TooltipProvider>
      </QueryClientProvider>
    );
  });
}

/** The button once the budget query answered; blocked, it is re-mounted inside the tooltip's span. */
async function settledButton(disabled: boolean) {
  await vi.waitFor(() => expect(document.querySelector("button")?.disabled).toBe(disabled));
  return document.querySelector("button") as HTMLButtonElement;
}

beforeEach(() => {
  challongeBudget.mockReset();
  challongeImport.mockReset().mockResolvedValue({ matches_synced: 1 });
});

afterEach(async () => {
  await act(async () => {
    for (const root of mounted.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
});

describe("ChallongeSyncButton", () => {
  it("imports when the counted quota fits", async () => {
    challongeBudget.mockResolvedValue(budget());
    await mount();
    const button = await settledButton(false);
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(challongeImport).toHaveBeenCalledWith(7);
  });

  it("is disabled while Challonge says the quota is spent", async () => {
    challongeBudget.mockResolvedValue(budget({ remaining: 0, spent_until: "2026-12-28T19:29:00Z" }));
    await mount();
    await settledButton(true);
  });

  it("is disabled when this tournament's import does not fit", async () => {
    challongeBudget.mockResolvedValue(budget({ remaining: 3, import_cost: 4 }));
    await mount();
    await settledButton(true);
  });
});
