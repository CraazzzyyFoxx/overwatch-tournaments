import type { ResolvedError } from "@craazzzyyfoxx/admin-kit/provider";
import type { useTranslations } from "next-intl";

import { ApiError } from "@/lib/api/error";

export type DiscordSettingsTranslator = ReturnType<
  typeof useTranslations<"adminWorkspace.workspaceSettings.discord">
>;

type DescribeError = (error: unknown) => ResolvedError;

const refusedWith = (error: unknown, code: string) =>
  error instanceof ApiError && error.details.some((detail) => detail.code === code);

/**
 * Why a server could not be linked. The shared words name the fix for each
 * refusal; only an unreachable Discord says more here: nothing was linked.
 */
export function bindFailure(
  error: unknown,
  t: DiscordSettingsTranslator,
  describeError: DescribeError
): string {
  return refusedWith(error, "discord_unavailable")
    ? t("bindUnreachable")
    : describeError(error).message;
}

/**
 * Why the announcement settings could not be saved. A server unlinked since
 * the page loaded and an unreachable Discord get this screen's own words: what
 * to do right here, and that nothing was saved.
 */
export function announcementFailure(
  error: unknown,
  t: DiscordSettingsTranslator,
  describeError: DescribeError
): string {
  if (refusedWith(error, "discord_guild_not_linked")) return t("announcementUnlinked");
  if (refusedWith(error, "discord_unavailable")) return t("announcementUnreachable");
  return describeError(error).message;
}
