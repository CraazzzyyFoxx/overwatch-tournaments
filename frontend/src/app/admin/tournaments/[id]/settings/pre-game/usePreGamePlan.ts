"use client";

import { useMemo, useState } from "react";

import {
  planConfigs,
  readPlan,
  type PlanContext,
  type PreGamePlan
} from "@/lib/tournament/pre-game-plan";
import type { PickBanConfigUpsertInput, PickBanRulesDocument } from "@/types/tournament.types";

interface Edited {
  plan: PreGamePlan;
  /** The saved plan the edit started from, and its revision: what a save is checked against. */
  from: PreGamePlan;
  revision: string;
}

export interface PreGameDraft {
  plan: PreGamePlan;
  edit: (change: (plan: PreGamePlan) => PreGamePlan) => void;
  /** Every row the plan means, as a save and the preview send it. */
  configs: PickBanConfigUpsertInput[];
  revision: string;
  dirty: boolean;
  discard: () => void;
}

/** An own order starts as the very rules it was opened from: only its format tells the two plans apart. */
const formats = ({ scopes }: PreGamePlan) =>
  JSON.stringify(scopes.map(({ map, hero }) => [map?.format, hero?.format]));

/**
 * The plan under edit. Nothing is held until the organizer changes something, so the page follows whatever is saved
 * (their own save, a colleague's) on its own. An edit in progress outlives a refetch; if the rules were saved by
 * somebody else meanwhile, its revision no longer matches and the server refuses the save.
 */
export function usePreGamePlan(document: PickBanRulesDocument, context: PlanContext): PreGameDraft {
  const saved = useMemo(() => readPlan(document.configs, context), [document, context]);
  const [edited, setEdited] = useState<Edited | null>(null);
  const plan = edited?.plan ?? saved;
  const configs = useMemo(() => planConfigs(plan, context), [plan, context]);
  const isSaved = (rows: PickBanConfigUpsertInput[], from: PreGamePlan) =>
    JSON.stringify(rows) === JSON.stringify(planConfigs(from, context));

  return {
    plan,
    configs,
    revision: edited?.revision ?? document.revision,
    dirty: edited != null && !isSaved(configs, edited.from),
    edit: (change) =>
      setEdited((current) => {
        const { from, revision } = current ?? { from: saved, revision: document.revision };
        const next = change(current?.plan ?? saved);
        // Back to what is saved. An exception just added has nothing to save yet either, but must stay on screen.
        if (formats(next) === formats(from) && isSaved(planConfigs(next, context), from))
          return null;
        return { plan: next, from, revision };
      }),
    discard: () => setEdited(null)
  };
}
