// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SiteBottomNav } from "./SiteBottomNav";

const viewer = vi.hoisted(() => ({ admin: false, signedIn: true }));
const logout = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("next/link", () => ({
  default: ({ prefetch: _prefetch, ...rest }: ComponentProps<"a"> & { prefetch?: boolean | null }) => <a {...rest} />
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/hooks/useAuthProfile", () => ({
  useAuthProfile: () => ({ user: viewer.signedIn ? { username: "viewer" } : undefined })
}));
vi.mock("@/lib/auth/logout", () => ({ logout }));
vi.mock("@/components/site/SiteSidebar", () => ({ useSignIn: () => () => {}, useSiteNavGroups: () => [] }));
vi.mock("@/components/site/useCanAccessAdminEntry", () => ({ useCanAccessAdminEntry: () => viewer.admin }));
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

const logoutRow = (sheet: Element) =>
  [...sheet.querySelectorAll("button")].find((row) => row.textContent === "common.logout");

afterEach(async () => {
  viewer.admin = false;
  viewer.signedIn = true;
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

// Phones have no sidebar, so this sheet is their only way to the admin panel and out of the account.
describe("the phone's More sheet", () => {
  it("signs the viewer out", async () => {
    const sheet = await openMore();
    await act(async () => logoutRow(sheet)?.click());
    expect(logout).toHaveBeenCalledOnce();
  });

  it("offers a guest no sign-out", async () => {
    viewer.signedIn = false;
    expect(logoutRow(await openMore())).toBeUndefined();
  });

  it.each([true, false])("has the admin entry only with admin access (%s)", async (admin) => {
    viewer.admin = admin;
    const sheet = await openMore();
    expect(sheet.querySelector('a[href="/admin"]') !== null).toBe(admin);
  });
});
