"use client";

import { Ban, Shield } from "lucide-react";

import CatalogEntityImage from "@/components/catalog/CatalogEntityImage";
import { cn } from "@/lib/utils";
import type { PickBanKind } from "@/types/tournament.types";

import { CHARACTER_PICK_BAN_KIND } from "./pick-ban-model";
import type { PickBanItemLike } from "./PickBanGrid";

const MARK = {
  ban: { icon: Ban, ring: "ring-[color:var(--aqt-rose)]", badge: "bg-[color:var(--aqt-rose)]" },
  protect: { icon: Shield, ring: "ring-[color:var(--aqt-amber)]", badge: "bg-[color:var(--aqt-amber)]" }
} as const;

interface PickBanItemThumbProps {
  kind: PickBanKind;
  /** Undefined while the catalog is still loading — falls back to initials. */
  item: PickBanItemLike | undefined;
  /** Name to render/announce; the room resolves the `#id` fallback. */
  name: string;
  /** Edge in px: a hero's circle, a map's height (the still is 4:3). */
  size?: number;
  /** Greys the art out — a round that has not opened. */
  muted?: boolean;
  /** What was done to it: a ring and a corner badge. The art keeps its colour, so it stays recognisable. */
  mark?: keyof typeof MARK;
}

/**
 * One pool item at a glance: a character portrait or a map still, wherever the room
 * would otherwise print the item's name as bare text (step timeline, play
 * order, the command bar's confirmation).
 */
export function PickBanItemThumb({
  kind,
  item,
  name,
  size = 28,
  muted,
  mark
}: Readonly<PickBanItemThumbProps>) {
  const thumb = (
    <CatalogEntityImage
      entity={{ name, image_path: item?.image_path ?? null }}
      size={size}
      shape={kind === "hero" ? "square" : "wide"}
      title={name}
      className={cn("shrink-0", muted ? "opacity-45 grayscale" : null)}
    />
  );
  if (!mark) return thumb;
  const { icon: Icon, ring, badge } = MARK[mark];
  return (
    <span className={cn("relative flex shrink-0 ring-2", kind === CHARACTER_PICK_BAN_KIND ? "rounded-full" : "rounded-md", ring)}>
      {thumb}
      <span
        aria-hidden
        className={cn(
          "absolute -bottom-1 -end-1 grid size-4 place-items-center rounded-full text-[color:var(--aqt-card)]",
          badge
        )}
      >
        <Icon className="size-2.5" strokeWidth={3} />
      </span>
    </span>
  );
}
