// @vitest-environment happy-dom
//
// The two settings sections that carve up the old registration form. The
// message-parity test only proves en.json and ru.json agree with each other; it
// cannot see a key a page ASKS for that neither file defines — next-intl then
// renders the raw key path, which reads as a broken page.
//
// The subscription-rule summary is asserted here because it moved out of the
// questionnaire builder with the rest of the admission rules, and it is the one
// string on these screens that is composed rather than looked up.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act, forwardRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import { ApiError } from "@/lib/api/error";
import AdmissionSettingsPage from "./admission/page";
import RegistrationSettingsPage from "./registration/page";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getRegistrationForm = vi.fn();
const getTournament = vi.fn();
const upsertRegistrationForm = vi.fn();
const applyChanges = vi.fn();

vi.mock("@/services/balancer-admin.service", () => ({
  default: {
    getRegistrationForm: (...args: unknown[]) => getRegistrationForm(...args),
    upsertRegistrationForm: (...args: unknown[]) => upsertRegistrationForm(...args)
  }
}));

vi.mock("@/services/flow.service", () => ({
  default: { applyChanges: (...args: unknown[]) => applyChanges(...args) }
}));

vi.mock("@/services/admin.service", () => ({
  default: {
    getTournament: (...args: unknown[]) => getTournament(...args)
  }
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "1" }),
  usePathname: () => "/admin/tournaments/1/settings/admission",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() })
}));

vi.mock("next/link", () => ({
  default: forwardRef<
    HTMLAnchorElement,
    { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>
  >(function Link({ href, children, ...props }, ref) {
    return (
      <a ref={ref} href={href} {...props}>
        {children}
      </a>
    );
  })
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ isLoaded: true, canAccessPermission: () => true })
}));

vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({
  notify: { success: vi.fn(), error: vi.fn(), apiError: vi.fn() }
}));

const MESSAGES = { en, ru } as const;

// The intake settings are the registration node's config, not the form's.
const REGISTRATION_NODE = {
  id: 21,
  kind: "registration",
  name: "Registration",
  status: "open",
  config: { require_subscription: true, max_participants: 60, max_substitutes: 2 },
  schedule: [],
  stage_id: null
};

let container: HTMLDivElement;
let root: Root;

async function renderSection(page: () => React.ReactNode, locale: "en" | "ru") {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

  await act(async () => {
    root.render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <QueryClientProvider client={client}>{page()}</QueryClientProvider>
      </NextIntlClientProvider>
    );
  });
  // No early break on "a switch exists": the switches render from defaults
  // before the saved form lands, and the composed rule summary below is the one
  // string that only appears once it has.
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 10);
      await promise;
    });
  }
}

beforeEach(() => {
  getTournament.mockReset().mockResolvedValue({
    id: 1,
    workspace_id: 3,
    discipline: "overwatch",
    identity_provider: "battlenet",
    flow_nodes: [{ ...REGISTRATION_NODE, config: { ...REGISTRATION_NODE.config, intake: "team" } }]
  });
  getRegistrationForm.mockReset().mockResolvedValue({
    id: 9,
    tournament_id: 1,
    workspace_id: 3,
    require_open_profile: true,
    open_profile_scope: "all",
    subscription_requirement_json: {
      mode: "any",
      requirements: [
        { provider: "boosty", min_tier_rank: 2 },
        { provider: "twitch", min_tier_rank: 1 }
      ]
    },
    show_ranks: false,
    hide_registrations: true,
    form_schema: { schema_version: 1, sections: [] },
    version_id: 1,
    version_number: 1
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("registration settings sections i18n", () => {
  for (const locale of ["en", "ru"] as const) {
    it(`resolves every Registration key in ${locale}`, async () => {
      await renderSection(() => <RegistrationSettingsPage />, locale);

      const text = container.textContent ?? "";
      expect(text).not.toMatch(/registrationFormAdmin\./);
      expect(text).toContain(MESSAGES[locale].registrationFormAdmin.page.display.maxParticipants);
      expect(text).toContain(MESSAGES[locale].registrationFormAdmin.status.autoApproveLabel);
    });

    it(`resolves every Admission key in ${locale}, rule summary included`, async () => {
      await renderSection(() => <AdmissionSettingsPage />, locale);

      const text = container.textContent ?? "";
      expect(text).not.toMatch(/registrationFormAdmin\./);
      expect(text).not.toMatch(/subscriptionRequirement\./);
      // Composed from the workspace rule, not looked up — the string that used
      // to come out Russian in both locales.
      expect(text).toContain(
        locale === "ru" ? "Boosty уровень 2 или Twitch" : "Boosty level 2 or Twitch"
      );
      // Team-formation gated: these rows exist only for registered teams.
      expect(text).toContain(MESSAGES[locale].registrationFormAdmin.page.team.rankSpread);
    });
  }

  it.each([
    ["The form is locked", "The node is closed", "The form is locked\nThe node is closed"],
    ["No connection", "No connection", "No connection"]
  ])("says why each of the two Admission writes failed (%s, %s)", async (formReason, nodeReason, said) => {
    const refusal = (msg: string) => new ApiError(409, [{ code: "error", msg }]);
    upsertRegistrationForm.mockReset().mockRejectedValue(refusal(formReason));
    applyChanges.mockReset().mockRejectedValue(refusal(nodeReason));
    await renderSection(() => <AdmissionSettingsPage />, "en");

    const click = (node: Element | null | undefined) =>
      act(async () => {
        node?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 10);
        await promise;
      });
    await click(container.querySelector('[id$="-open-profile"]'));
    await click(container.querySelector('[id$="-subscription"]'));
    await click([...document.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Save")));

    expect(upsertRegistrationForm).toHaveBeenCalledTimes(1);
    expect(applyChanges).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(said);
  });

  it("leaves the team-level rules out of a tournament with no registered teams", async () => {
    // Rank spread and duplicate-identity checks need a roster to run against;
    // a balancer tournament has none until the balancer builds one.
    getTournament.mockResolvedValue({
      id: 1,
      workspace_id: 3,
      discipline: "overwatch",
      identity_provider: "battlenet",
      flow_nodes: [REGISTRATION_NODE]
    } as never);

    await renderSection(() => <AdmissionSettingsPage />, "en");

    const text = container.textContent ?? "";
    expect(text).toContain(en.registrationFormAdmin.page.admission.requireOpenProfile);
    expect(text).not.toContain(en.registrationFormAdmin.page.team.rankSpread);
  });
});
