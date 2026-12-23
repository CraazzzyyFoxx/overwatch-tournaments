import { cn } from "@/lib/utils";

/** What one pick brought: "+5" in teal, a miss as a muted 0. */
export function PickPoints({
  points,
  className
}: Readonly<{ points: number; className?: string }>) {
  return (
    <span
      className={cn(
        "aqt-tnum font-semibold",
        points > 0 ? "text-[color:var(--aqt-teal)]" : "text-[color:var(--aqt-fg-dim)]",
        className
      )}
    >
      {points > 0 ? `+${points}` : points}
    </span>
  );
}
