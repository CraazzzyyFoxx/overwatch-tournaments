"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle, Info } from "lucide-react";

import type { PickBanRulesIssue } from "@/types/tournament.types";

export function IssueList({ issues, id }: Readonly<{ issues: PickBanRulesIssue[]; id?: string }>) {
  const t = useTranslations("pickBan.rules");

  if (issues.length === 0) return null;


  return (
    <ul id={id} className="mt-1.5 flex flex-col gap-1">
      {issues.map((issue, index) => {
        const key = `issue.${issue.code}` as "issue.unknown_leaf";
        const translated = t.has(key);
        const error = issue.severity === "error";
        const match = /^phases\[(\d+)\](?:\.steps\[(\d+)\])?/.exec(issue.path);
        return (
          <li
            key={`${index}-${issue.path}-${issue.code}`}
            className={`flex items-start gap-1.5 text-caption ${error ? "text-destructive" : "text-muted-foreground"}`}
          >
            {error ? (
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            )}
            <span>
              {match && `${match[2] == null ? t("issueLane", { lane: Number(match[1]) + 1 })
                : t("issueAt", { lane: Number(match[1]) + 1, move: Number(match[2]) + 1 })}: `}
              {translated ? t(key) : issue.message}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
