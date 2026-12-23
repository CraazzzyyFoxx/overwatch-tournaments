"use client";

import { useTranslations } from "next-intl";

import { AnswerValue } from "@/components/forms/AnswerValue";
import type { LadderedOntology } from "@/lib/roster/ontology";
import type { DraftPlayer } from "@/types/draft.types";

const EYEBROW = "text-caption font-semibold text-[color:var(--aqt-fg-muted)]";

/** Public registration answers and the organizer's notes; nothing for a player who has neither. */
export function RegistrationSection({
  player,
  ontology
}: Readonly<{ player: DraftPlayer; ontology: LadderedOntology | null }>) {
  const t = useTranslations("draftRedesign");
  const notes = player.notes?.trim() ? player.notes : null;
  // Every public answer with the field's CURRENT label and kind — no form schema needed here.
  const customFields = player.custom_fields ?? [];
  if (!notes && customFields.length === 0) return null;

  return (
    <div className="space-y-3 px-4 py-3.5">
      {notes && (
        <section>
          <h3 className={EYEBROW}>{t("note")}</h3>
          <p className="mt-1 whitespace-pre-line text-sm text-[color:var(--aqt-fg)]">{notes}</p>
        </section>
      )}
      {customFields.length > 0 ? (
        <section>
          <h3 className={EYEBROW}>{t("profile.answersHeading")}</h3>
          <dl className="mt-2 grid gap-x-4 gap-y-2.5 text-body sm:grid-cols-2">
            {customFields.map((entry) => (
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
      ) : null}
    </div>
  );
}
