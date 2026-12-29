"use client";

import { ArrowDown, ArrowUp } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { cn } from "@/lib/utils";

/** A column's name that sorts by it. The arrow stands only at the column the list is sorted by. */
export function SortHead({
  label,
  title,
  active,
  ascending = false,
  onPress,
  className
}: Readonly<{
  label: string;
  /** What it sorts by, when the column's name alone does not say. */
  title?: string;
  active: boolean;
  ascending?: boolean;
  onPress: () => void;
  className?: string;
}>) {
  const Arrow = ascending ? ArrowUp : ArrowDown;
  return (
    <Button
      type="button"
      variant="link"
      size="inline"
      aria-pressed={active}
      aria-label={title}
      title={title}
      onClick={onPress}
      className={cn(
        "gap-1 whitespace-nowrap font-medium max-sm:min-h-9",
        active ? "text-[color:var(--aqt-fg)]" : "text-[color:var(--aqt-fg-dim)]",
        className
      )}
    >
      {label}
      {active ? <Arrow aria-hidden className="size-3.5" /> : null}
    </Button>
  );
}
