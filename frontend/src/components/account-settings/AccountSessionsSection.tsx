"use client";

import { ChevronDown, HelpCircle, LogOut, Monitor, Smartphone } from "lucide-react";
import { useNow, useTranslations } from "next-intl";
import { useFormatter } from "@/lib/datetime/client";

import { SettingGroup } from "@/components/kit/SettingRow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { disclosureChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { PageStateCard } from "@/components/ui/page-state-card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { useAccountSessions, useRevokeAccountSession } from "@/hooks/useAccountSessions";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { detectBrowser, detectPlatform } from "@/lib/user-agent";
import { cn } from "@/lib/utils";
import type { AccountSession } from "@/types/auth.types";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";

/** One body row of the sessions group: hairlines come from the group's `divide-y`. */
const ROW_CLASS = "flex items-center gap-3 py-3 first:pt-0 last:pb-0";

type Meta = { text: string; title?: string };

/**
 * One session as a device row: what it is, where from, and the one timestamp
 * that answers "is this still me?". The raw user agent and the session id used
 * to be printed on every row (plus four boxed timestamps); neither helps a
 * person recognise a device, so the UA survives only as the name's tooltip.
 */
function SessionRow({
  session,
  now,
  pending,
  onRevoke
}: Readonly<{
  session: AccountSession;
  now: Date;
  pending: boolean;
  onRevoke?: (sessionId: string) => void;
}>) {
  const t = useTranslations("accountSettings.sessions");
  const format = useFormatter();

  const ua = session.user_agent ?? null;
  const browser = ua ? detectBrowser(ua) : null;
  const platform = ua ? detectPlatform(ua) : null;
  const device = !ua
    ? t("unknownDevice")
    : browser && platform
      ? t("deviceOn", { browser, platform })
      : (browser ?? platform ?? ua);
  const day = (value: string) => format.dateTime(new Date(value), { dateStyle: "medium" });
  const exact = (value: string) =>
    format.dateTime(new Date(value), { dateStyle: "medium", timeStyle: "short" });
  const DeviceIcon = !ua
    ? HelpCircle
    : platform === "iOS" || platform === "Android"
      ? Smartphone
      : Monitor;

  const ended = session.status !== "active";
  const meta: Meta[] = [];
  if (session.ip_address) meta.push({ text: session.ip_address });
  if (session.status === "revoked") {
    const at = session.revoked_at ?? session.last_seen_at;
    meta.push({ text: t("endedOn", { date: day(at) }), title: exact(at) });
  } else if (session.status === "expired") {
    meta.push({ text: t("expiredOn", { date: day(session.expires_at) }), title: exact(session.expires_at) });
  } else {
    if (!session.is_current) {
      meta.push({
        text: t("lastActive", { time: format.relativeTime(new Date(session.last_seen_at), now) }),
        title: exact(session.last_seen_at)
      });
    }
    meta.push({ text: t("signedInOn", { date: day(session.login_at) }), title: exact(session.login_at) });
  }

  return (
    <li className={ROW_CLASS}>
      <span
        aria-hidden
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-md bg-[color:var(--aqt-overlay-3)]",
          ended ? "text-[color:var(--aqt-fg-dim)]" : "text-[color:var(--aqt-fg-muted)]"
        )}
      >
        <DeviceIcon className="size-4" />
      </span>

      <div className="min-w-0 flex-1">
        {/* Wraps rather than truncating the name to fit the badge on phones. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <p
            className={cn(
              "max-w-full truncate text-ui font-medium",
              ended ? "text-[color:var(--aqt-fg-muted)]" : "text-[color:var(--aqt-fg)]"
            )}
            title={ua ?? undefined}
          >
            {device}
          </p>
          {session.is_current ? (
            <Badge tone="accent" shape="pill" className="shrink-0">
              {t("thisDevice")}
            </Badge>
          ) : null}
        </div>
        <p className="break-words text-caption text-[color:var(--aqt-fg-dim)]">
          {meta.map((item, index) => (
            <span key={item.text}>
              {index > 0 ? <span aria-hidden> · </span> : null}
              <span title={item.title}>{item.text}</span>
            </span>
          ))}
        </p>
      </div>

      {onRevoke ? (
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={pending}
          aria-label={t("signOutAria", { device })}
          onClick={() => onRevoke(session.session_id)}
        >
          {pending ? <Spinner /> : <LogOut aria-hidden />}
          {/* Icon-only on phones; the aria-label still names the device. */}
          <span className="sr-only sm:not-sr-only">{t("signOut")}</span>
        </Button>
      ) : null}
    </li>
  );
}

export default function AccountSessionsSection() {
  const t = useTranslations("accountSettings.sessions");
  // Frozen at mount: the tab unmounts when closed, so "5 minutes ago" never
  // drifts far enough to matter and no row needs its own ticking clock.
  const now = useNow();
  const { data, isLoading, isError, error, refetch } = useAccountSessions();
  const revoke = useRevokeAccountSession();

  if (isError) {
    return <PageStateCard state="error" title={t("loadFailed")} error={error} onAction={() => void refetch()} />;
  }

  const sessions = data ?? [];
  // Current first, then the other live sessions in the order the server sends.
  const active = sessions
    .filter((session) => session.status === "active")
    .sort((a, b) => Number(b.is_current) - Number(a.is_current));
  const hasOthers = active.some((session) => !session.is_current);
  const ended = sessions.filter((session) => session.status !== "active");

  // Revoke failures surface through the global MutationCache toast.
  const handleRevoke = (sessionId: string) => {
    revoke.mutate(sessionId, {
      onSuccess: () => notify.success(t("revokedToast"), { description: t("revokedToastDesc") })
    });
  };

  return (
    <SettingGroup id="security-sessions" level={4} title={t("activeTitle")} description={t("activeDesc")}>
      {isLoading ? (
        // Shaped like the device rows, so nothing moves when they land.
        ["a", "b"].map((key) => (
          <div key={key} aria-hidden className={ROW_CLASS}>
            <Skeleton className="size-9 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-56 max-w-full" />
            </div>
          </div>
        ))
      ) : (
        <>
          {active.length > 0 ? (
            <ul className="divide-y divide-border/60 py-3 first:pt-0 last:pb-0">
              {active.map((session) => (
                <SessionRow
                  key={session.session_id}
                  session={session}
                  now={now}
                  pending={revoke.isPending && revoke.variables === session.session_id}
                  onRevoke={session.is_current ? undefined : handleRevoke}
                />
              ))}
            </ul>
          ) : null}
          {hasOthers ? null : (
            <p className="py-3 text-caption text-[color:var(--aqt-fg-dim)] first:pt-0 last:pb-0">
              {t("noOtherActive")}
            </p>
          )}

          {/* Ended sessions only matter when auditing, so they start collapsed. */}
          {ended.length > 0 ? (
            <details className="group/disclosure py-3 first:pt-0 last:pb-0">
              <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                <span className="text-body font-medium text-[color:var(--aqt-fg)]">{t("historyTitle")}</span>
                <span className="aqt-tnum text-caption text-[color:var(--aqt-fg-dim)]">{ended.length}</span>
                <ChevronDown aria-hidden className={cn(disclosureChevronClass, "ms-auto")} />
              </summary>
              <ul className="mt-3 divide-y divide-border/60">
                {ended.map((session) => (
                  <SessionRow key={session.session_id} session={session} now={now} pending={false} />
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </SettingGroup>
  );
}
