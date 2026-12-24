// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SiteBottomNav } from "./SiteBottomNav";

const access = vi.hoisted(() => ({ admin: false }));

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("next/link", () => ({
  default: ({ prefetch: _prefetch, ...rest }: ComponentProps<"a"> & { prefetch?: boolean | null }) => <a {...rest} />
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/hooks/useAuthProfile", () => ({ useAuthProfile: () => ({ user: { username: "viewer" } }) }));
vi.mock("@/components/site/SiteSidebar", () => ({ useSignIn: () => () => {}, useSiteNavGroups: () => [] }));
vi.mock("@/components/site/useCanAccessAdminEntry", () => ({ useCanAccessAdminEntry: () => access.admin }));
vi.mock("@/components/LanguageSwitcher", () => ({ default: () => null }));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;

async function openMore() {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(<SiteBottomNav />));
  await act(async () => container.querySelector<HTMLButtonElement>("[aria-expanded]")?.click());
  const sheet = document.querySelector('[role="dialog"]');
  expect(sheet).not.toBeNull();
  return sheet!;
}

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

// Phones have no sidebar, so this sheet is their only way to the admin panel.
describe("the phone's admin entry", () => {
  it.each([true, false])("follows the viewer's admin access (%s)", async (admin) => {
    access.admin = admin;
    const sheet = await openMore();
    expect(sheet.querySelector('a[href="/admin"]') !== null).toBe(admin);
  });
});
