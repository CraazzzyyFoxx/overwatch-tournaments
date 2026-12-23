import type { WorkspaceListItem } from "@/types/workspace.types";

/** The community's public links, in the order the mock shows them. */
export function communityLinks(
  workspace: Pick<WorkspaceListItem, "discord_url" | "twitch_url" | "boosty_url">
) {
  return [
    { key: "discord" as const, url: workspace.discord_url, img: "/discord-white.svg" },
    { key: "twitch" as const, url: workspace.twitch_url, img: "/twitch.png" },
    { key: "boosty" as const, url: workspace.boosty_url, img: "/boosty.svg" }
  ].filter((link): link is typeof link & { url: string } => Boolean(link.url));
}
