/** Hub pages where an organizer gets stuck without the article: the page under the hub, and the article about it. */
const HELP = {
  "bracket/flow": { topic: "flow", href: "/docs/organizers/flow" },
  "settings/registration": { topic: "registration", href: "/docs/organizers/registration" },
  "settings/admission": { topic: "admission", href: "/docs/organizers/subscriptions" },
  "teams/draft": { topic: "draft", href: "/docs/organizers/draft" },
  "matches/logs": { topic: "logs", href: "/docs/organizers/logs" }
} as const;

export const HELP_LINKS = Object.values(HELP);

export function helpFor(basePath: string, pathname: string): (typeof HELP_LINKS)[number] | null {
  const page = pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length + 1) : "";
  return Object.entries(HELP).find(([path]) => page === path || page.startsWith(`${path}/`))?.[1] ?? null;
}
