export const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7;

export const SIDEBAR_COOKIE_NAMES = {
  default: "sidebar_state",
  admin: "admin_sidebar_state",
  /** The public site from 2xl, where the sidebar stands beside the page. */
  site: "site_sidebar_state",
  /** Below it: opening is momentary, so nothing reads this one back. */
  siteOverlay: "site_sidebar_overlay",
} as const;

/** "1" once this browser was seen at 2xl or wider, so the server draws the right sidebar first. */
export const SITE_SHELL_WIDE_COOKIE = "site_shell_wide";

export function parseSidebarOpenCookie(value: string | undefined): boolean | undefined {
  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  return undefined;
}
