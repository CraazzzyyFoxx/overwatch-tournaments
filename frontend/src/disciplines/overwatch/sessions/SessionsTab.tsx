"use client";

import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useTimeZone, useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useQueryParams } from "@/hooks/useQueryParams";
import { ApiError } from "@/lib/api/error";
import { DEFAULT_WORKSPACE_TIMEZONE } from "@/lib/workspace/timezone";
import { useFormatter } from "@/lib/datetime/client";
import { userQueryKeys } from "@/lib/users/query-keys";
import userService from "@/services/user.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import type { PlayAccount, PlayDaysResponse } from "@/types/user.types";
import DayStrip from "./DayStrip";
import DayDetails from "./DayDetails";

function Loading() {
  return (
    <div aria-busy="true" className="space-y-6">
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-7 w-48" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[1, 2, 3, 4].map((n) => (
          <Skeleton key={n} className="h-16" />
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function DayContent({
  data,
  asked,
  seen,
  own
}: {
  data: PlayDaysResponse;
  asked: string | null;
  seen: boolean;
  own: boolean;
}) {
  const t = useTranslations("users.sessions");
  const fmt = useFormatter();
  const unavailable =
    data.accounts.length > 0 &&
    data.accounts.every((a) => a.is_public === false || a.status === "not_found");
  return (
    <>
      {unavailable && (
        <div className="space-y-2">
          {data.accounts.some((a) => a.status !== "not_found") && <p>{t("closed")}</p>}
          {data.accounts.some((a) => a.status === "not_found") && <p>{t("notFound")}</p>}
        </div>
      )}
      {data.selected ? (
        <DayDetails day={data.selected} multipleAccounts={data.accounts.length > 1} />
      ) : !data.accounts.length ? (
        // A visitor gets no account at all while every one is closed: not the same as none linked.
        <p>{t(own ? "unlinked" : "nothingPublic")}</p>
      ) : (
        !unavailable && (
          <section className="space-y-2">
            {asked && data.day && (
              <h2 className="font-display text-title font-semibold">
                {fmt.dateTime(new Date(data.day), {
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                  timeZone: "UTC"
                })}
              </h2>
            )}
            <p>{t(asked || seen ? "noDay" : "empty")}</p>
          </section>
        )
      )}
    </>
  );
}

export default function SessionsTab({ userId }: { userId: number }) {
  const { status, user } = useAuthProfile();
  if (status === "idle" || status === "loading") return <Loading />;
  const own = status === "authenticated" && user?.primaryLinkedPlayer?.playerId === userId;
  return <Sessions key={userId + ":" + own} userId={userId} own={own} />;
}

function Sessions({ userId, own }: { userId: number; own: boolean }) {
  const t = useTranslations("users.sessions");
  const tz = useTimeZone() ?? DEFAULT_WORKSPACE_TIMEZONE;
  const fmt = useFormatter();
  const openSettings = useAccountSettingsModalStore((s) => s.open);
  const { searchParams, setParams } = useQueryParams({ mode: "push", shallow: true });
  const day = searchParams?.get("day") || null;
  const [baseline, setBaseline] = useState<{ accounts: PlayAccount[]; enqueued: number } | null>(
    null
  );
  const requested = useRef(false);
  const { mutate, isPending: requesting } = useMutation({
    mutationFn: (_before: PlayAccount[]) => userService.refreshPlayDays(userId, "overwatch"),
    onSuccess: ({ enqueued }, accounts) => {
      if (enqueued > 0) setBaseline({ accounts, enqueued });
    }
  });
  const query = useQuery({
    queryKey: userQueryKeys.playDays(userId, "overwatch", tz, day, own),
    queryFn: ({ signal }) => userService.getPlayDays(userId, "overwatch", tz, day, signal),
    retry: false,
    placeholderData: keepPreviousData,
    meta: { suppressErrorToast: true },
    refetchInterval: baseline ? 3000 : false
  });
  const { data } = query;
  const accounts = data?.accounts;
  useEffect(() => {
    if (!own || !accounts || requested.current) return;
    requested.current = true;
    mutate(accounts);
  }, [own, accounts, mutate]);
  useEffect(() => {
    if (!baseline) return;
    const timer = window.setTimeout(() => setBaseline(null), 45000);
    return () => window.clearTimeout(timer);
  }, [baseline]);
  const updated =
    baseline &&
    accounts &&
    accounts.reduce((moved, account) => {
      const before = baseline.accounts.find(
        (a) => a.social_account_id === account.social_account_id
      );
      return before &&
        account.fetched_at &&
        (!before.fetched_at || Date.parse(account.fetched_at) > Date.parse(before.fetched_at))
        ? moved + 1
        : moved;
    }, 0) >= baseline.enqueued;
  if (updated) setBaseline(null);

  const denied =
    query.error instanceof ApiError &&
    query.error.status === 403 &&
    query.error.details.some(
      ({ code, msg }) => code === "sessions_private" || msg === "sessions_private"
    );
  if (denied) return <p>{t("private")}</p>;
  if (query.isError && !data)
    return (
      <div role="alert" className="space-y-3">
        <p>{t("failed")}</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  if (!data) return <Loading />;
  const newest = data.accounts
    .map((a) => a.fetched_at)
    .filter((at): at is string => !!at)
    .sort()
    .at(-1);
  const seen = data.days.length > 0 || data.earlier != null || data.later != null;
  return (
    <div className="aqt-player min-w-0 space-y-3 sm:space-y-6">
      {own && (
        <div className="flex flex-wrap items-baseline gap-x-2 text-caption text-muted-foreground">
          <span>{t(data.is_visible ? "everyone" : "ownOnly")}</span>
          <span role="status">{(requesting || (baseline && !updated)) && t("refreshing")}</span>
          {!data.is_visible && (
            <Button variant="link" size="sm" onClick={() => openSettings("privacy")}>
              {t("privacy")}
            </Button>
          )}
        </div>
      )}
      {seen && (
        <DayStrip data={data} chosen={day ?? data.day} choose={(day) => setParams({ day })} />
      )}
      <div
        aria-busy={query.isPlaceholderData}
        className={query.isPlaceholderData ? "opacity-60" : undefined}
      >
        <DayContent data={data} asked={day} seen={seen} own={own} />
      </div>
      <footer className="space-y-1 text-caption text-muted-foreground">
        {seen && <p>{t("foot")}</p>}
        {newest && (
          <p>
            {t("fresh", {
              date: fmt.dateTime(new Date(newest), {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit"
              })
            })}
          </p>
        )}
      </footer>
    </div>
  );
}
