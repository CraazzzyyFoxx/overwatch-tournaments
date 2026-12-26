"use client";

import { useTranslations } from "next-intl";
import { CircleCheck, TriangleAlert } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import type { PlanScope } from "@/lib/tournament/pre-game-plan";
import type { PickBanProblem, PickBanRound } from "@/types/tournament.types";

/** Named before "and N more" takes over. */
const NAMED_ROUNDS = 3;

type RoundPlace = Pick<PickBanProblem, "stage_id" | "round" | "third_place">;

/** The same trouble in many rounds is one line, not one per round. */
function byTrouble(problems: readonly PickBanProblem[]) {
  const groups = new Map<
    string,
    { code: PickBanProblem["code"]; kind: PickBanProblem["kind"]; rounds: PickBanProblem[] }
  >();
  for (const problem of problems) {
    const key = `${problem.code}:${problem.kind}`;
    const group = groups.get(key) ?? { code: problem.code, kind: problem.kind, rounds: [] };
    const seen = group.rounds.some(
      (one) =>
        one.stage_id === problem.stage_id &&
        one.round === problem.round &&
        one.third_place === problem.third_place
    );
    if (!seen) group.rounds.push(problem);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Whether every round's room will open, and what to fix when it will not. */
export function ReadyLine({
  problems,
  outdated,
  rounds,
  playing,
  chosen,
  roundName,
  scopeName,
  onShow,
  onKeep
}: Readonly<{
  /** Undefined until the server has judged the rules. */
  problems: readonly PickBanProblem[] | undefined;
  /** Rounds whose rules were chosen for another format of their stage. */
  outdated: readonly PickBanRound[];
  rounds: readonly PickBanRound[];
  /** How many of the rounds have anything to pick or ban. */
  playing: number;
  /** Whether the tournament has rules at all. */
  chosen: boolean;
  roundName: (scope: PlanScope) => string;
  /** The round with its stage, when there are several. */
  scopeName: (scope: PlanScope) => string;
  onShow: (problem: PickBanProblem) => void;
  /** Says the rules of the `outdated` rounds fit as they are; null while a save of the edits will. */
  onKeep: (() => void) | null;
}>) {
  const t = useTranslations("pickBan.admin.ready");
  const named = (group: readonly RoundPlace[]) => {
    if (group.length > 1 && group.length === rounds.length) return t("everyRound");
    // The stage is named once for the rounds that follow it.
    const names = group.slice(0, NAMED_ROUNDS).map((problem, index) => {
      const scope = {
        stageId: problem.stage_id,
        round: problem.round,
        thirdPlace: problem.third_place
      };
      return problem.stage_id === group[index - 1]?.stage_id ? roundName(scope) : scopeName(scope);
    });
    return group.length > names.length
      ? t("andMore", { rounds: names.join(", "), count: group.length - names.length })
      : names.join(", ");
  };

  if (!chosen) return <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("start")}</p>;
  if (rounds.length === 0)
    return <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("noRounds")}</p>;
  if (problems == null)
    return <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("checking")}</p>;
  if (problems.length === 0 && outdated.length === 0) {
    return (
      <p className="flex items-center gap-2 text-body text-[color:var(--aqt-fg)]">
        <CircleCheck aria-hidden className="size-4 shrink-0 text-[color:var(--aqt-positive)]" />
        {playing === 0
          ? t("nothingToPlay")
          : t(playing === rounds.length ? "allReady" : "someReady", {
              count: playing,
              total: rounds.length
            })}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1.5">
      {byTrouble(problems).map(({ code, kind, rounds: where }) => (
        <li
          key={`${code}:${kind}`}
          className="flex items-start gap-2 text-body text-[color:var(--aqt-fg)]"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span className="min-w-0">
            {t(`problem.${code}`, { kind, rounds: named(where) })}{" "}
            <Button type="button" variant="link" size="inline" onClick={() => onShow(where[0])}>
              {t("show")}
            </Button>
          </span>
        </li>
      ))}
      {outdated.length > 0 ? (
        <li className="flex items-start gap-2 text-body text-[color:var(--aqt-fg)]">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span className="min-w-0">
            {t("outdated", { rounds: named(outdated) })}{" "}
            {onKeep ? (
              <Button type="button" variant="link" size="inline" onClick={onKeep}>
                {t("keep")}
              </Button>
            ) : null}
          </span>
        </li>
      ) : null}
    </ul>
  );
}
