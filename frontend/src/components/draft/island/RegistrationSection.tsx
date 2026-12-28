"use client";

import { useTranslations } from "next-intl";

import { AnswerValue } from "@/components/forms/AnswerValue";
import type { LadderedOntology } from "@/lib/roster/ontology";
import type { DraftPlayer } from "@/types/draft.types";

/** What the player wrote about themselves: the first thing read after their roles. */
export function PlayerNote({ player }: Readonly<{ player: DraftPlayer }>) {
  const t = useTranslations("draftRedesign");
  const note = player.notes?.trim();
  if (!note) return null;
  return (
    <section aria-label={t("note")} className="px-4 pb-3.5">
      <p className="max-w-[76ch] whitespace-pre-line text-ui leading-normal text-[color:var(--aqt-fg)]">{note}</p>
    </section>
  );
}

/** A role-rank answer without the roles nobody ranked: zeros say nothing. The rest as stored; `null` when nothing is left. */
function statedAnswer(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const ranked = Object.entries(value).filter(([, rank]) => rank !== "" && Number(rank) !== 0);
  return ranked.length > 0 ? Object.fromEntries(ranked) : null;
}

/** Public registration answers; nothing for a player who gave none. */
export function RegistrationAnswers({
  player,
  ontology
}: Readonly<{ player: DraftPlayer; ontology: LadderedOntology | null }>) {
  const t = useTranslations("draftRedesign");
  // Every public answer with the field's CURRENT label and kind — no form schema needed here.
  const answers = (player.custom_fields ?? []).flatMap((entry) => {
    const value = statedAnswer(entry.value);
    return value == null || value === "" ? [] : [{ ...entry, value }];
  });
  if (answers.length === 0) return null;

  return (
    <section className="px-4 py-3.5">
      <h3 className="text-caption font-medium text-[color:var(--aqt-fg-muted)]">{t("profile.answersHeading")}</h3>
      <dl className="mt-2 grid gap-x-4 gap-y-2.5 text-body sm:grid-cols-2">
        {answers.map((entry) => (
          <div key={entry.key} className="min-w-0">
            <dt className="text-caption text-[color:var(--aqt-fg-dim)]">{entry.label}</dt>
            <dd className="mt-0.5 break-words text-[color:var(--aqt-fg)]">
              <AnswerValue
                value={entry.value}
                kind={entry.type}
                labels={{ yes: t("customFieldYes"), no: t("customFieldNo") }}
                ontology={ontology}
              />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
