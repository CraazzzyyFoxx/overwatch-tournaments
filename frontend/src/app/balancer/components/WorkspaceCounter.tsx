import type { LucideIcon } from "lucide-react";

import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";

type WorkspaceCounterProps = {
  label: string;
  value: number;
  icon: LucideIcon;
};

export function WorkspaceCounter({ label, value, icon: Icon }: Readonly<WorkspaceCounterProps>) {
  return (
    <div
      title={`${label}: ${value}`}
      className="flex items-center gap-1.5 rounded-lg border border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-1)] px-2 py-1"
    >
      <Icon className="h-3.5 w-3.5 text-[color:var(--aqt-fg-dim)]" />
      <span className="text-sm font-semibold leading-none tabular-nums text-[color:var(--aqt-fg)]">
        {value}
      </span>
      <Eyebrow tone="dim" className="sr-only min-[2560px]:not-sr-only">
        {label}
      </Eyebrow>
    </div>
  );
}
