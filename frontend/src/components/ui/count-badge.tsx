/**
 * How many wait behind a control, on its corner; nothing at zero. The control
 * is `relative` and says the number in its own name: this is only the picture.
 */
export function CountBadge({ count }: Readonly<{ count: number }>) {
  if (count === 0) return null;
  return (
    <span
      aria-hidden
      className="absolute -right-1.5 -top-[7px] inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border-2 border-[color:var(--aqt-card)] bg-[color:var(--aqt-rose)] px-[5px] text-label font-bold leading-[14px] tabular-nums text-[color:var(--aqt-bg)]"
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
