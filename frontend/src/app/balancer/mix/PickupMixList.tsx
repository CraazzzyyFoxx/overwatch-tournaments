"use client";

import { Fragment, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { SectionHead, Section } from "@/components/site/open-layout";
import Image from "@/components/ui/image";
import { PageStateCard } from "@/components/ui/page-state-card";
import { GameLabel } from "@/components/workspace/GameLabel";
import { WorkspaceAvatar, type WorkspaceAvatarSource } from "@/components/workspace/WorkspaceAvatar";
import { useFormatter } from "@/lib/datetime/client";
import { cn } from "@/lib/utils";
import type { CustomGameListItem } from "@/services/custom-game.service";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { hostName, mixDay } from "./mix-activity";
import type { MixMarks } from "./MixStage";
import { PICKUP_TERMINAL_STATUSES } from "./pickup-lineup";

/**
 * One `text-caption` meta line, facts joined by a dim middle dot (DESIGN §4). `narrowLead` is a fact the row shows in
 * its own column from `lg` up, so below that it opens the line instead.
 */
function MetaLine({ parts, narrowLead }: Readonly<{ parts: ReactNode[]; narrowLead?: ReactNode }>) {
  const shown = parts.filter((part) => part != null && part !== false && part !== "");
  const dot = <span className="text-[color:var(--aqt-fg-dim)]"> · </span>;
  return (
    <span className="mt-0.5 block min-w-0 text-caption wrap-anywhere text-[color:var(--aqt-fg-muted)]">
      {narrowLead ? (
        <span className="lg:hidden">
          {narrowLead}
          {dot}
        </span>
      ) : null}
      {shown.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? dot : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

type MixHistoryProps = {
  /** By the day each was played, newest first: the finished mixes and the open ones their hosts never closed. */
  items: CustomGameListItem[];
  loading: boolean;
  /** The rows on screen still answer the previous search. */
  updating: boolean;
  /** Why the list could not be read; `null` when it was. */
  error: Error[] | null;
  onRetry: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  /** The search the rows answer (debounced, trimmed). */
  query: string;
  /** Nothing open and nothing finished: the whole directory is empty. */
  nothingYet: boolean;
  canEdit: boolean;
  onCreateGame: () => void;
  /** Whether the reader may close this open mix. */
  canClose: (game: CustomGameListItem) => boolean;
  closing: boolean;
  onClose: (game: CustomGameListItem) => void;
} & MixMarks;

/** Every mix that is over, by the month it was played in. */
export function MixHistory({
  items,
  loading,
  updating,
  error,
  onRetry,
  hasMore,
  loadingMore,
  onLoadMore,
  search,
  onSearchChange,
  query,
  nothingYet,
  canEdit,
  onCreateGame,
  canClose,
  closing,
  onClose,
  communities,
  gameMarks
}: Readonly<MixHistoryProps>) {
  const t = useTranslations("mixes.history");
  const common = useTranslations("common");
  const mixes = useTranslations("mixes");
  const format = useFormatter();
  const id = useId();
  const [closeOpen, setCloseOpen] = useState(false);
  // Stays named while the dialog fades out.
  const [toClose, setToClose] = useState<CustomGameListItem | null>(null);

  // Consecutive rows of one calendar month share a heading; the rows arrive newest first.
  const groups: { label: string; items: CustomGameListItem[] }[] = [];
  for (const item of items) {
    const day = mixDay(item, format);
    const month = day ? format.dateTime(day, { month: "long", year: "numeric" }) : "";
    const label = month.charAt(0).toUpperCase() + month.slice(1);
    const last = groups.at(-1);
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }

  const searching = query !== "" || search !== "";
  let body: ReactNode;
  if (error && items.length === 0) {
    body = (
      <PageStateCard
        state="error"
        title={mixes("list.errorTitle")}
        error={error}
        actionLabel={common("retry")}
        onAction={onRetry}
        className="w-full min-w-0 px-4"
      />
    );
  } else if (loading) {
    body = (
      <Card role="status" className="w-full min-w-0 divide-y divide-[color:var(--aqt-border)]">
        <span className="sr-only">{mixes("loading")}</span>
        {[0, 1, 2, 3].map((row) => (
          <div key={row} aria-hidden="true" className="flex items-center gap-4 px-4 py-3">
            <Skeleton className="size-[38px] shrink-0 motion-reduce:animate-none" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-1/2 motion-reduce:animate-none" />
              <Skeleton className="h-3 w-1/3 motion-reduce:animate-none" />
            </div>
            <Skeleton className="h-8 w-14 shrink-0 motion-reduce:animate-none" />
          </div>
        ))}
      </Card>
    );
  } else if (items.length === 0) {
    body = searching ? (
      <PageStateCard
        state="filtered-empty"
        title={t("noResultsTitle")}
        description={t("noResultsDescription", { q: query || search.trim() })}
        actionLabel={t("clearSearch")}
        onAction={() => onSearchChange("")}
        className="w-full min-w-0 px-4"
      />
    ) : (
      <PageStateCard
        state="empty"
        title={t(nothingYet ? "emptyTitle" : "noneFinishedTitle")}
        description={t(nothingYet ? (canEdit ? "emptyHost" : "emptyViewer") : "noneFinishedDescription")}
        actionLabel={mixes("createAction")}
        onAction={nothingYet && canEdit ? onCreateGame : undefined}
        className="w-full min-w-0 px-4"
      />
    );
  } else {
    body = (
      <div
        aria-busy={updating || undefined}
        className={cn("flex min-w-0 flex-col gap-5 transition-opacity", updating && "opacity-60")}
      >
        {groups.map((group) => (
          <section key={`${group.label}-${group.items[0].id}`} aria-label={group.label || undefined} className="min-w-0">
            {group.label ? (
              <h3 className="mb-2 text-caption font-semibold text-[color:var(--aqt-fg-muted)]">{group.label}</h3>
            ) : null}
            <Card asChild>
              <ul className="flex min-w-0 flex-col divide-y divide-[color:var(--aqt-border)]">
                {group.items.map((game) => (
                  <HistoryRow
                    key={game.id}
                    game={game}
                    community={communities?.get(game.workspace_id)}
                    gameMarks={gameMarks}
                    closing={closing}
                    onClose={
                      canClose(game)
                        ? () => {
                            setToClose(game);
                            setCloseOpen(true);
                          }
                        : undefined
                    }
                  />
                ))}
              </ul>
            </Card>
          </section>
        ))}
        {error ? (
          <p role="alert" className="flex flex-wrap items-center justify-center gap-3 text-caption text-[color:var(--aqt-fg-muted)]">
            {t("moreError")}
            <Button variant="outline" size="sm" onClick={onRetry}>
              {common("retry")}
            </Button>
          </p>
        ) : hasMore || loadingMore ? (
          <Button variant="outline" className="self-center" onClick={onLoadMore} disabled={loadingMore}>
            {t("showMore")}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <Section labelledBy={id} className="min-w-0">
      <SectionHead
        title={t("title")}
        titleId={id}
        aside={
          // A search with nothing to search is not a choice.
          items.length > 0 || searching ? (
            <SearchField
              label={t("search")}
              placeholder={t("searchPlaceholder")}
              value={search}
              onValueChange={onSearchChange}
              containerClassName="w-full sm:w-64"
            />
          ) : null
        }
      />
      {body}
      <ConfirmDialog
        open={closeOpen}
        onOpenChange={setCloseOpen}
        intent={{
          title: t("closeTitle", { name: toClose?.name ?? "" }),
          description: mixes("teams.closeDescription"),
          confirmLabel: t("closeConfirm"),
          tone: "danger"
        }}
        pending={closing}
        onConfirm={() => {
          setCloseOpen(false);
          if (toClose) onClose(toClose);
        }}
      />
    </Section>
  );
}

function HistoryRow({
  game,
  community,
  gameMarks,
  closing,
  onClose
}: Readonly<{
  game: CustomGameListItem;
  community?: WorkspaceAvatarSource;
  gameMarks?: Map<string, DisciplineDescriptor>;
  closing: boolean;
  onClose?: () => void;
}>) {
  const t = useTranslations("mixes.history");
  const lobbies = useTranslations("mixes.lobbies");
  const format = useFormatter();
  const day = mixDay(game, format);
  const played = game.matches_count > 0;
  // Still open here, so its host never closed it.
  const leftOpen = !PICKUP_TERMINAL_STATUSES[game.status];
  const exact = (date: string) => format.dateTime(new Date(date), { dateStyle: "medium", timeStyle: "short" });

  return (
    <li className="relative flex min-w-0 items-center gap-3 px-3 py-3 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-[color:var(--aqt-overlay-2)] sm:gap-4 sm:px-4 lg:gap-5">
      <span
        title={
          game.last_match_at
            ? t("lastMatch", { date: exact(game.last_match_at) })
            : game.created_at
              ? t("created", { date: exact(game.created_at) })
              : undefined
        }
        className="flex w-8 shrink-0 flex-col items-center text-[color:var(--aqt-fg-dim)]"
      >
        {day ? (
          <>
            <span className="sr-only">{format.dateTime(day, { dateStyle: "long" })}</span>
            <span
              aria-hidden
              className={cn(
                "font-display text-title font-bold leading-none tabular-nums",
                played && "text-[color:var(--aqt-fg)]"
              )}
            >
              {format.dateTime(day, { day: "numeric" })}
            </span>
            <span aria-hidden className="mt-1 text-label">
              {format.dateTime(day, { weekday: "short" })}
            </span>
          </>
        ) : null}
      </span>

      {community ? <WorkspaceAvatar workspace={community} size={38} className={played ? undefined : "opacity-60"} /> : null}

      <span className="min-w-0 flex-1">
        <Link
          href={`/balancer/mix/${game.id}`}
          className={cn(
            "line-clamp-2 font-display text-ui font-semibold wrap-anywhere after:absolute after:inset-0 after:rounded-xl focus-visible:outline-hidden focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[color:var(--aqt-teal)] sm:line-clamp-1",
            played ? "text-[color:var(--aqt-fg)]" : "text-[color:var(--aqt-fg-muted)]"
          )}
        >
          {game.name}
        </Link>
        <MetaLine
          parts={[
            community?.name,
            t("host", { name: hostName(game) }),
            game.lobby_count > 1 ? lobbies("count", { count: game.lobby_count }) : null,
            game.status === "cancelled" && played ? t("cancelled") : null,
            leftOpen ? (
              <span key="open" className="text-[color:var(--aqt-amber)]">
                {t("notClosed")}
              </span>
            ) : null
          ]}
          narrowLead={gameMarks ? <GameLabel code={game.discipline} games={gameMarks} /> : null}
        />
      </span>

      <MapStrip game={game} />
      {gameMarks ? (
        <GameLabel
          code={game.discipline}
          games={gameMarks}
          className="hidden w-32 shrink-0 text-caption text-[color:var(--aqt-fg-muted)] lg:inline-flex"
        />
      ) : null}

      <span className="flex shrink-0 items-center justify-end gap-4 lg:w-32">
        {onClose ? (
          <Button variant="outline" size="sm" className="relative z-10" disabled={closing} onClick={onClose}>
            {t("close")}
          </Button>
        ) : played ? (
          <>
            <Count value={game.players_count} label={t("players", { count: game.players_count })} className="max-lg:hidden" />
            <Count value={game.matches_count} label={t("matches", { count: game.matches_count })} />
          </>
        ) : leftOpen ? null : (
          <span className="text-caption text-[color:var(--aqt-fg-dim)]">{t("notHeld")}</span>
        )}
      </span>
    </li>
  );
}

function Count({ value, label, className }: Readonly<{ value: number; label: string; className?: string }>) {
  const format = useFormatter();
  return (
    <span className={cn("w-14 text-end", className)}>
      <span className="block font-display text-heading font-bold leading-tight tabular-nums text-[color:var(--aqt-fg)]">
        {format.number(value)}
      </span>
      <span className="block text-label text-[color:var(--aqt-fg-faint)]">{label}</span>
    </span>
  );
}

/** The maps a mix played, as pictures. One map says nothing: in some games every mix is played on the same one. */
function MapStrip({ game }: Readonly<{ game: CustomGameListItem }>) {
  const t = useTranslations("mixes.history");
  const format = useFormatter();
  if (game.maps_count < 2) return null;
  const names = game.maps.map((map) => map.name).join(", ");
  const extra = game.maps_count - game.maps.length;

  return (
    <span title={names} className="hidden shrink-0 items-center gap-1 lg:flex">
      <span className="sr-only">{t("maps", { names })}</span>
      {game.maps.map((map) =>
        map.image_path ? (
          <span key={map.name} className="relative h-10 w-[72px] overflow-hidden rounded-md bg-[color:var(--aqt-overlay-3)]">
            <Image src={map.image_path} alt="" fill sizes="72px" className="object-cover" />
          </span>
        ) : null
      )}
      {extra > 0 ? (
        <span aria-hidden className="ms-1 text-caption tabular-nums text-[color:var(--aqt-fg-faint)]">
          +{format.number(extra)}
        </span>
      ) : null}
    </span>
  );
}
