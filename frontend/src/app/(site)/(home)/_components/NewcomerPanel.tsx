"use client";

import { use } from "react";
import Link from "next/link";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff } from "lucide-react";
import { useTranslations } from "next-intl";

import { MoreLink } from "@/components/site/open-layout";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { byUrgency, isAbandoned, listsMixes, OPEN_MIXES, startText } from "@/lib/balancer/open-mixes";
import { useFormatter } from "@/lib/datetime/client";
import { notificationQueryKeys } from "@/lib/notifications/query-keys";
import { isSignUpOpen, nodesOfKind } from "@/lib/tournament/flow-nodes";
import { displayStatus } from "@/lib/tournament/status";
import { tournamentHref } from "@/lib/tournament/url";
import { customGameKeys, customGameService } from "@/services/custom-game.service";
import notificationService from "@/services/notification.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { Tournament } from "@/types/tournament.types";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

/** As many of each kind as the panel lists. */
const SHOWN = 2;

/** The mixes anybody may still join, of every community the mixes page lists. */
function useOpenMixes() {
  const now = useMinuteClock();
  const { user } = useAuthProfile();
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const loading = useWorkspaceStore((state) => state.isLoading);
  const fetchWorkspaces = useWorkspaceStore((state) => state.fetchWorkspaces);
  const memberOf = new Set(user?.workspaces.map((membership) => membership.workspace_id));
  const reads = useQueries({
    queries: workspaces
      .filter((workspace) => listsMixes(workspace, memberOf))
      .map((workspace) => ({
        queryKey: customGameKeys.list(workspace.id, null, OPEN_MIXES),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          customGameService.list(workspace.id, null, OPEN_MIXES, { signal }),
        staleTime: 60_000
      }))
  });
  const failed = reads.filter((read) => read.isError && !read.data);
  return {
    mixes: reads
      .flatMap((read) => read.data?.items ?? [])
      .filter((mix) => mix.self_signup !== "closed" && now !== null && !isAbandoned(mix, now))
      .sort(byUrgency),
    pending: loading || reads.some((read) => read.isPending),
    // The platform always has communities: an empty list is one that did not load.
    failed: failed.length > 0 || (!loading && workspaces.length === 0),
    errors: failed.map((read) => read.error),
    retry: () => {
      if (workspaces.length === 0) void fetchWorkspaces();
      for (const read of failed) void read.refetch();
    }
  };
}

/** Where somebody with no match yet can sign up now, and the switch that tells them of the next tournament. */
export function NewcomerPanel({
  tournaments,
  leadId
}: Readonly<{ tournaments: readonly Tournament[]; leadId: Promise<number | null> }>) {
  const t = useTranslations();
  const format = useFormatter();
  const now = useMinuteClock();
  const workspaces = useWorkspaceStore((state) => state.workspaces);
  const lead = use(leadId);
  const open = tournaments
    .filter((tournament) =>
      nodesOfKind(tournament, "registration").some((node) => isSignUpOpen(node, now ?? undefined))
    )
    .sort(
      (left, right) => new Date(left.start_date).getTime() - new Date(right.start_date).getTime()
    );
  // The feed already opens with this one and its apply button.
  const above = open.find(
    (tournament) => tournament.id === lead && displayStatus(tournament) === "registration"
  );
  const { mixes, pending, failed, errors, retry } = useOpenMixes();

  const rows = [
    ...open
      .filter((tournament) => tournament !== above)
      .slice(0, SHOWN)
      .map((tournament) => ({
        key: `tournament-${tournament.id}`,
        href: tournamentHref(tournament),
        name: tournament.name,
        workspaceId: tournament.workspace_id,
        kind: t("home.newcomer.tournament"),
        // A tournament day is a UTC day.
        when: format.dateTime(new Date(tournament.start_date), {
          day: "numeric",
          month: "short",
          timeZone: "UTC"
        }),
        action: t("workspace.apply")
      })),
    ...mixes.slice(0, SHOWN).map((mix) => ({
      key: `mix-${mix.id}`,
      href: `/balancer/mix/${mix.id}`,
      name: mix.name,
      workspaceId: mix.workspace_id,
      kind: t("home.newcomer.mix"),
      when: mix.starts_at ? startText(format, mix.starts_at) : null,
      action: t("home.newcomer.joinMix")
    }))
  ];
  const nothing = rows.length === 0 && !above && !pending && !failed;

  return (
    <div className="divide-y divide-[color:var(--aqt-border)] overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)]">
      {rows.length > 0 ? (
        <ul className="divide-y divide-[color:var(--aqt-border)]">
          {rows.map((row) => {
            const workspace = workspaces.find((item) => item.id === row.workspaceId);
            return (
              <li key={row.key}>
                <Link
                  href={row.href}
                  className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 outline-hidden transition-colors hover:bg-[color:var(--aqt-overlay-3)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:px-5"
                >
                  {workspace ? <WorkspaceAvatar workspace={workspace} size={32} /> : null}
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="block truncate text-ui font-semibold text-[color:var(--aqt-fg)]">
                      {row.name}
                    </span>
                    <span className="block truncate text-caption text-[color:var(--aqt-fg-dim)]">
                      {[row.kind, row.when, workspace?.name].filter(Boolean).join(", ")}
                    </span>
                  </span>
                  <span className="shrink-0 text-caption font-semibold text-[color:var(--aqt-teal)]">
                    {row.action}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : above || nothing ? (
        <p className="px-4 py-4 text-body text-[color:var(--aqt-fg-muted)] md:px-5">
          {above
            ? t("home.newcomer.leadOnly", { name: above.name })
            : t("home.newcomer.none")}
        </p>
      ) : null}
      {mixes.length > SHOWN ? (
        <div className="px-4 py-1.5 md:px-5">
          <MoreLink href="/balancer/mix">{t("home.newcomer.allMixes")}</MoreLink>
        </div>
      ) : null}
      {pending ? (
        <div className="px-4 py-3 md:px-5">
          <Skeleton className="h-8" />
        </div>
      ) : failed ? (
        <div className="px-4 py-3 md:px-5">
          <LoadErrorNote title={t("mixes.stage.errorTitle")} error={errors} onRetry={retry} />
        </div>
      ) : null}
      <TournamentNews main={nothing} />
    </div>
  );
}

/** "Tell me about tournaments": the account's `tournament_news`, and where the message will come. */
function TournamentNews({ main }: Readonly<{ main: boolean }>) {
  const t = useTranslations("home.newcomer");
  const queryClient = useQueryClient();
  const openSettings = useAccountSettingsModalStore((state) => state.open);
  const { data: preferences, error, refetch } = useQuery({
    queryKey: notificationQueryKeys.preferences(),
    queryFn: () => notificationService.preferences(),
    staleTime: 60_000
  });
  const save = useMutation({
    mutationFn: (tournament_news: boolean) =>
      notificationService.updatePreferences({ tournament_news }),
    // The answer first, so a failed re-read cannot leave the old state; then the re-read, because the settings panel
    // writes the same row and the later answer may be the older one.
    onSuccess: (saved) => {
      queryClient.setQueryData(notificationQueryKeys.preferences(), saved);
      return queryClient.invalidateQueries({ queryKey: notificationQueryKeys.preferences() });
    },
    meta: { errorTitle: t("saveFailed"), retrySafe: true }
  });

  if (!preferences)
    return (
      <div className="px-4 py-3.5 md:px-5">
        {error ? (
          <LoadErrorNote title={t("loadError")} error={error} onRetry={() => void refetch()} />
        ) : (
          <Skeleton className="h-9" />
        )}
      </div>
    );

  const on = preferences.tournament_news;
  // Switching it on turns these messages back on, so only a reader who has it on can have them off.
  const where = !preferences.discord_linked
    ? "site"
    : on && !preferences.discord_dm.invites
      ? "muted"
      : "discord";
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3.5 md:px-5">
      <div className="min-w-0 flex-1 basis-60 text-pretty text-caption text-[color:var(--aqt-fg-muted)]">
        <p role="status">
          {on ? <b className="font-semibold text-[color:var(--aqt-fg)]">{t("on")} </b> : null}
          {t(`where.${where}`)}
        </p>
        {where === "discord" ? null : (
          <Button
            variant="link"
            size="inline"
            onClick={() => openSettings(where === "site" ? "profile" : "notifications")}
          >
            {t(where === "site" ? "linkDiscord" : "openSettings")}
          </Button>
        )}
      </div>
      {/* Not `disabled` while saving: that would drop the keyboard focus. */}
      <Button
        variant={main && !on ? "default" : "outline"}
        aria-busy={save.isPending}
        onClick={() => {
          if (!save.isPending) save.mutate(!on);
        }}
      >
        {on ? <BellOff aria-hidden /> : <Bell aria-hidden />}
        {t(on ? "stop" : "tell")}
      </Button>
    </div>
  );
}
