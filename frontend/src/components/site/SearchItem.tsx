import { Fragment, type MouseEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Shield, Trophy, type LucideIcon } from "lucide-react";

import { PlayerAvatar } from "@/components/PlayerAvatar";
import Image from "@/components/ui/image";
import { WorkspaceAvatar } from "@/components/workspace/WorkspaceAvatar";
import { splitHandle } from "@/lib/player";
import { cn } from "@/lib/utils";
import { CommandItem } from "@craazzzyyfoxx/admin-kit/ui/command";

/** One destination of the search. A plain value: an opened one is kept in the browser and drawn again as it was. */
export interface SearchTarget {
  kind: "player" | "tournament" | "team" | "workspace" | "page";
  id: number | string;
  name: string;
  href: string;
  image?: string | null;
  /** What tells it from its namesakes: a tournament's community, a team's tournament. */
  detail?: string;
}

/** Text cut by the server into pieces, every second one of which is what the query found. */
export function Found({ parts }: Readonly<{ parts: readonly string[] }>) {
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <mark key={index} className="bg-transparent text-[color:var(--aqt-teal)]">
        {part}
      </mark>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    )
  );
}

/** A nickname whose `#1234` steps back. The query is found before the tag, so the tag ends the last piece. */
function Nick({ name, parts }: Readonly<{ name: string; parts: readonly string[] }>) {
  const { suffix } = splitHandle(name);
  const last = parts[parts.length - 1];
  return (
    <>
      <Found parts={[...parts.slice(0, -1), suffix ? last.slice(0, -suffix.length) : last]} />
      {suffix ? (
        <span className="font-normal text-[color:var(--aqt-fg-faint)]">{suffix}</span>
      ) : null}
    </>
  );
}

function Picture({
  target,
  icon: Icon = target.kind === "team" ? Shield : Trophy,
  size
}: Readonly<{ target: SearchTarget; icon?: LucideIcon; size: number }>) {
  const { kind, id, name, image = null } = target;
  if (kind === "player") return <PlayerAvatar user={{ name, avatar_url: image }} size={size} />;
  if (kind === "workspace")
    return <WorkspaceAvatar workspace={{ id: Number(id), name, icon_url: image }} size={size} />;
  const box = { width: size, height: size };
  return image ? (
    <Image
      src={image}
      alt=""
      {...box}
      style={box}
      className="shrink-0 rounded-lg border border-[color:var(--aqt-border)] object-cover"
    />
  ) : (
    <span
      aria-hidden
      style={box}
      className="grid shrink-0 place-items-center text-[color:var(--aqt-fg-dim)]"
    >
      <Icon className="size-[18px]" />
    </span>
  );
}

/** A middle click is no `click`; the right one opens nothing. */
const onAuxClick = (follow: (event: MouseEvent) => void) => (event: MouseEvent) => {
  if (event.button === 1) follow(event);
};

const ITEM_CLASS =
  "h-12 cursor-pointer gap-3 rounded-lg px-2.5 py-0 data-[selected=true]:bg-[color:var(--aqt-overlay-4)] " +
  // A phone has no pointer to show: a row answers the press instead.
  "max-md:h-[58px] max-md:data-[selected=true]:not-active:bg-transparent";

/**
 * A row of the site search: who it is, why it was found, and one fact to tell namesakes apart. One line on a desktop,
 * two on a phone. A link, so a modified or middle click opens a tab.
 */
export function SearchItem({
  value,
  target,
  icon,
  size,
  parts = [target.name],
  detail = target.detail,
  fact,
  status,
  onFollow
}: Readonly<{
  value: string;
  target: SearchTarget;
  /** The section's own icon, for a page. */
  icon?: LucideIcon;
  /** The picture's side, px. */
  size: number;
  parts?: readonly string[];
  detail?: ReactNode;
  fact?: string | null;
  /** The status pill of a running tournament. */
  status?: ReactNode;
  onFollow: (event: MouseEvent) => void;
}>) {
  return (
    <CommandItem asChild value={value} className={ITEM_CLASS}>
      <Link
        href={target.href}
        prefetch={false}
        tabIndex={-1}
        onClick={onFollow}
        onAuxClick={onAuxClick(onFollow)}
      >
        <Picture target={target} icon={icon} size={size} />
        <span className="flex min-w-0 flex-1 flex-col md:contents">
          <span className="truncate text-ui font-medium text-[color:var(--aqt-fg)]">
            {target.kind === "player" ? (
              <Nick name={target.name} parts={parts} />
            ) : (
              <Found parts={parts} />
            )}
          </span>
          <span className="flex min-w-0 text-caption text-[color:var(--aqt-fg-dim)] md:contents">
            <span className="truncate md:order-1 md:min-w-0 md:flex-1">{detail}</span>
            {detail && fact ? (
              <span aria-hidden className="mx-1.5 md:hidden">
                ·
              </span>
            ) : null}
            {fact ? <span className="aqt-tnum shrink-0 md:order-3">{fact}</span> : null}
          </span>
        </span>
        {status ? <span className="shrink-0 md:order-2">{status}</span> : null}
      </Link>
    </CommandItem>
  );
}

/** "All 26 players": the way from the closest few to the page that lists them all. */
export function AllFoundItem({
  value,
  href,
  label,
  onFollow
}: Readonly<{
  value: string;
  href: string;
  label: string;
  onFollow: (event: MouseEvent) => void;
}>) {
  return (
    <CommandItem asChild value={value} className={cn(ITEM_CLASS, "h-10 max-md:h-12")}>
      <Link
        href={href}
        prefetch={false}
        tabIndex={-1}
        onClick={onFollow}
        onAuxClick={onAuxClick(onFollow)}
      >
        <span aria-hidden className="grid w-8 place-items-center max-md:w-10">
          <ArrowRight className="size-[18px]" />
        </span>
        <span className="text-body text-[color:var(--aqt-fg-muted)]">{label}</span>
      </Link>
    </CommandItem>
  );
}
