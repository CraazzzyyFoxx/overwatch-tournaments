"use client";

import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useTranslations } from "next-intl";

import type { CustomGameDiscordPost } from "@/services/custom-game.service";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

/**
 * Where one post of the mix (its signup card, its evening's summary) stands, beside the button that (re)posts it:
 * `pending` until the bot writes the row, then posted, or the reason Discord refused -- almost always the bot's
 * permissions in the mix channel, which the host fixes and then simply posts again. `lost` is the command that expired
 * in the queue before the bot ever saw it.
 *
 * The `role="status"` region stays mounted while there is nothing to say: screen readers only announce changes to a
 * live region that already existed.
 */
export function DiscordPostStatus({
  post,
  sending = false
}: Readonly<{
  post: CustomGameDiscordPost | null;
  /** A new one is being asked for, over whatever `post` says. */
  sending?: boolean;
}>) {
  const t = useTranslations("mixes.self");
  const status = sending ? "pending" : (post?.status ?? null);
  const error = post?.error?.trim().replace(/\.$/, "");

  return (
    <span role="status" className="block text-caption">
      {status === null ? <span className="text-[color:var(--aqt-fg-dim)]">{t("post.none")}</span> : null}
      {status === "pending" || status === "deleting" ? (
        <span className="flex items-center gap-1.5 text-[color:var(--aqt-fg-dim)]">
          <Spinner className="size-3.5" />
          {t(`post.${status}`)}
        </span>
      ) : null}
      {status === "posted" ? (
        <span className="flex items-center gap-1.5 text-[color:var(--aqt-teal)]">
          <CheckCircle2 className="size-3.5" aria-hidden="true" />
          {t("post.posted")}
        </span>
      ) : null}
      {status === "failed" || status === "lost" ? (
        <span className="block space-y-0.5">
          <span className="flex items-center gap-1.5 text-[color:var(--aqt-rose)]">
            <AlertTriangle className="size-3.5" aria-hidden="true" />
            {t(`post.${status}`)}
          </span>
          <span className="block text-label text-[color:var(--aqt-fg-muted)]">
            {status === "lost"
              ? t("post.lostHint")
              : error
                ? `${error}. ${t("post.failedHint")}`
                : t("post.failedHint")}
          </span>
        </span>
      ) : null}
    </span>
  );
}
