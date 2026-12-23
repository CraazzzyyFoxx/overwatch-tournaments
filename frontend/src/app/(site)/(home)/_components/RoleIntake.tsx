"use client";

import { useTranslations } from "next-intl";

import { ROLE_ORDER } from "@/app/(site)/tournaments/[slug]/_views/tournamentInsights.model";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { roleColor } from "@/lib/roster/ontology";

/**
 * How a player pool fills, by role: the teams it already makes, each role's share of that (bars in teams, not heads,
 * so the bottleneck is the shortest one) and who the next team waits for.
 */
export function RoleIntake({
  workspaceId,
  discipline,
  slots,
  counts
}: Readonly<{
  workspaceId: number;
  discipline: string;
  slots: Partial<Record<string, number>>;
  counts: Record<string, number>;
}>) {
  const t = useTranslations("tournamentDetail");
  const ontology = useDisciplineMetadata(workspaceId, discipline).data ?? null;
  const rows = ROLE_ORDER.map((role) => ({
    role,
    slot: slots[role] ?? 0,
    count: counts[role] ?? 0
  })).filter((row) => row.slot > 0);
  if (rows.length === 0) return null;
  const teams = Math.min(...rows.map((row) => Math.floor(row.count / row.slot)));
  const widest = Math.max(1, ...rows.map((row) => row.count / row.slot));
  const short = rows
    .map((row) => ({ role: row.role, need: row.slot * (teams + 1) - row.count }))
    .filter((row) => row.need > 0);

  return (
    <section
      aria-label={t("overview.field.title")}
      className="rounded-xl border border-[color:var(--aqt-border-2)] bg-[color:color-mix(in_srgb,var(--aqt-bg)_84%,transparent)] p-4 backdrop-blur-md"
    >
      <p className="flex items-baseline justify-between gap-3">
        <span className="text-caption text-[color:var(--aqt-fg-muted)]">
          {t("overview.field.teams")}
        </span>
        <b className="font-display text-headline font-extrabold tabular-nums">{teams}</b>
      </p>
      <ul className="mt-3 grid gap-2.5">
        {rows.map((row) => (
          <li
            key={row.role}
            className="grid grid-cols-[1.25rem_minmax(0,1fr)_1.75rem] items-center gap-3"
          >
            <PlayerRoleIcon
              role={row.role}
              ontology={ontology}
              size={18}
              label={t(`roles.${row.role}`)}
            />
            <span
              aria-hidden
              className="h-1.5 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-3)]"
            >
              <span
                className="block h-full rounded-full"
                style={{
                  width: `${(row.count / row.slot / widest) * 100}%`,
                  backgroundColor: roleColor(ontology, row.role) ?? "var(--aqt-fg-muted)"
                }}
              />
            </span>
            <span className="text-right text-body font-semibold tabular-nums">{row.count}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-caption text-[color:var(--aqt-fg-muted)]">
        {t("overview.field.short", {
          team: teams + 1,
          list: short
            .map((row) =>
              t("overview.field.shortRole", { count: row.need, role: t(`roles.${row.role}`) })
            )
            .join(", ")
        })}
      </p>
    </section>
  );
}
