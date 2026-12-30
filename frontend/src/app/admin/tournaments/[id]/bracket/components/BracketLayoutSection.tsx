"use client";

import { useEffect, useMemo, useReducer, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { BracketTemplateEditor } from "@/components/bracket/editor/BracketTemplateEditor";
import {
  draftFromTemplate,
  draftReducer,
  draftToTemplate,
  unusedSeeds,
  type Draft
} from "@/components/bracket/editor/templateDraft";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { ApiError, errorBodyFields } from "@/lib/api/error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { cn } from "@/lib/utils";
import adminService from "@/services/admin.service";
import type { TemplateProblem } from "@/types/admin.types";
import type { Stage } from "@/types/tournament.types";

const EMPTY_DRAFT: Draft = { upper_seeds: 0, lower_seeds: 0, matches: [] };

/**
 * The validator's complaints out of a refused PUT (422).
 *
 * The gateway relays the worker's structured entry — `{code, problems}` — and
 * the parser keeps it in `body.fields` while flattening `details` down to the
 * human text, so both places are read: whichever carries the array wins.
 */
function templateProblems(error: unknown): TemplateProblem[] {
  if (!(error instanceof ApiError)) return [];
  const entries: Record<string, unknown>[] = [
    ...(error.details as unknown as Record<string, unknown>[]),
    ...errorBodyFields(error.body)
  ];
  const entry = entries.find(
    (candidate) => candidate.code === "invalid_bracket_template" && Array.isArray(candidate.problems)
  );
  return (entry?.problems as TemplateProblem[]) ?? [];
}

/**
 * The stage's saved layout and the draft being drawn over it.
 *
 * Owned by the Bracket tab rather than the section, so the draft survives a
 * switch to the view mode and back; `dirty` is what that switch asks about.
 */
export function useBracketTemplateDraft(stage: Stage, enabled: boolean) {
  const templateQuery = useQuery({
    queryKey: adminQueryKeys.stageBracketTemplate(stage.id),
    queryFn: () => adminService.getStageBracketTemplate(stage.id),
    enabled
  });
  const [draft, dispatch] = useReducer(draftReducer, EMPTY_DRAFT);
  const template = templateQuery.data?.template ?? null;
  // The server's layout is the draft's origin: a fetch that brings a new one
  // (a save, a reset, a seed-count change) starts the draft over. A refetch
  // that brings the SAME one must not — the app refetches on window focus
  // (`providers.tsx`), and that would delete a layout drawn while the
  // organizer was elsewhere. React Query's structural sharing keeps the
  // identity of unchanged data, so the dependency below is already that test;
  // `bracketLayout.behavior.test.tsx` pins it.
  useEffect(() => {
    if (template) dispatch({ type: "reset", draft: draftFromTemplate(template) });
  }, [template]);
  const origin = useMemo(() => (template ? draftFromTemplate(template) : null), [template]);
  const dirty = origin !== null && JSON.stringify(origin) !== JSON.stringify(draft);

  return {
    templateQuery,
    template,
    draft,
    dispatch,
    dirty,
    discard: () => {
      if (origin) dispatch({ type: "reset", draft: origin });
    }
  };
}

export type BracketTemplateDraftState = ReturnType<typeof useBracketTemplateDraft>;

/**
 * The stage's bracket drawn as a wiring diagram the organizer can edit: every
 * slot is a seed placeholder (`U1`, `L3`) or the winner/loser of another match,
 * saved as the stage's `bracket_template` and used by every generation path.
 *
 * The seed counts in the header are the template's OWN (`upper_seeds`,
 * `lower_seeds`), not the stage's: a layout may be drawn before the groups that
 * fill it exist. When the two disagree the stage refuses to generate, so the
 * disagreement is spelled out rather than silently corrected.
 *
 * Mounted only while the stage has no matches — the same rule as regenerating;
 * the Bracket tab disables this mode otherwise.
 */
export function BracketLayoutSection({
  stage,
  state
}: Readonly<{ stage: Stage; state: BracketTemplateDraftState }>) {
  const t = useTranslations("adminBracket.layoutSection");
  const queryClient = useQueryClient();
  const { templateQuery, template, draft, dispatch } = state;
  const [highlightMatchId, setHighlightMatchId] = useState<number | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  const payload = useMemo(() => draftToTemplate(draft), [draft]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: adminQueryKeys.stageBracketTemplate(stage.id) });
    // Prefixes: both of these keys carry the whole `stage` object as their last
    // part, so only the prefix can match every cached variant.
    void queryClient.invalidateQueries({ queryKey: adminQueryKeys.stageBracketPreview(stage.id) });
    void queryClient.invalidateQueries({ queryKey: adminQueryKeys.stagePlannedRounds(stage.id) });
    void queryClient.invalidateQueries({ queryKey: adminQueryKeys.stages(stage.tournament_id) });
    void queryClient.invalidateQueries({ queryKey: adminQueryKeys.stageFeedSeats(stage.tournament_id, stage.id) });
  };

  const saveMutation = useMutation({
    // The validator's list above the canvas says it; any other failure has no place here and is toasted.
    meta: { suppressErrorToast: true, errorTitle: t("saveError") },
    mutationFn: (sent: Draft) => adminService.setStageBracketTemplate(stage.id, draftToTemplate(sent)!),
    onSuccess: () => {
      setHighlightMatchId(null);
      invalidate();
      notify.success(t("save"));
    },
    onError: (error) => {
      if (templateProblems(error).length === 0) notify.apiError(error, { title: t("saveError") });
    }
  });

  const resetMutation = useMutation({
    meta: { errorTitle: t("resetError") },
    mutationFn: () => adminService.clearStageBracketTemplate(stage.id),
    onSuccess: () => {
      saveMutation.reset();
      setResetOpen(false);
      invalidate();
      notify.success(t("reset"));
    }
  });

  // Worded from the layout that was refused: the draft may have been edited since.
  const refused = saveMutation.variables;
  const problemText = ({ code, match_id, slot }: TemplateProblem) => {
    const key = `problem.${code}` as "problem.seed_unused";
    const text = t(t.has(key) ? key : "problem.other", {
      slot: slot ?? 0,
      seed: refused?.matches.find((match) => match.id === match_id)?.slots[(slot ?? 0) - 1]?.seed ?? "",
      seeds: refused ? unusedSeeds(refused).join(", ") : ""
    });
    return match_id === null ? text : `M${match_id}: ${text}`;
  };
  // By text: the server names every unused seed on its own, the sentence names them all.
  const problems = new Map(
    templateProblems(saveMutation.error).map((problem) => [problemText(problem), problem])
  );

  const seeds = templateQuery.data?.seeds;
  // `draft.matches` is empty for the one render between the fetch landing and
  // the effect above seeding it; 0+0 seeds would flash the warning.
  const mismatch =
    seeds !== undefined &&
    draft.matches.length > 0 &&
    (seeds.upper !== draft.upper_seeds || seeds.lower !== draft.lower_seeds);

  return (
    <section aria-labelledby="bracket-layout-heading" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="bracket-layout-heading" className="text-sm font-semibold text-foreground">
          {t("title")}
        </h3>
        <p className={eyebrowClass("muted")}>
          {templateQuery.data?.custom ? t("custom") : t("generated")}
        </p>
      </div>

      {templateQuery.isPending ? (
        <Skeleton className="h-64 w-full rounded-xl" />
      ) : templateQuery.isLoadingError ? (
        <LoadErrorNote
          title={t("loadError")}
          error={templateQuery.error}
          onRetry={() => void templateQuery.refetch()}
        />
      ) : template === null ? (
        <p className="text-sm text-muted-foreground">
          {t("empty")}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-4">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              U
              <NumberInput
                integer
                min={2}
                max={512}
                aria-label={t("upper")}
                size="sm"
                className="w-20"
                value={draft.upper_seeds}
                onValueChange={(next) => {
                  if (next != null) dispatch({ type: "setSeeds", upper: next, lower: draft.lower_seeds });
                }}
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              L
              <NumberInput
                integer
                min={0}
                max={512}
                aria-label={t("lower")}
                size="sm"
                className="w-20"
                value={draft.lower_seeds}
                onValueChange={(next) => {
                  if (next != null) dispatch({ type: "setSeeds", upper: draft.upper_seeds, lower: next });
                }}
              />
            </label>
            {seeds ? (
              <p className="text-xs text-muted-foreground">
                {t("wired", { upper: seeds.upper, lower: seeds.lower })}
              </p>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              {templateQuery.data?.custom ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setResetOpen(true)}
                  disabled={resetMutation.isPending}
                >
                  {t("resetButton")}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                onClick={() => saveMutation.mutate(draft)}
                disabled={payload === null || saveMutation.isPending}
              >
                {t("saveButton")}
              </Button>
            </div>
          </div>

          {mismatch && seeds ? (
            <p className={cn("text-xs", TONE_TEXT.warning)}>
              {t("mismatch", { count: seeds.upper + seeds.lower })}
            </p>
          ) : null}

          {problems.size > 0 ? (
            <Alert tone="danger">
              <AlertTitle>{t("saveError")}</AlertTitle>
              <AlertDescription>
                <ul className="space-y-1 text-xs" aria-label={t("problems")}>
                  {[...problems].map(([text, problem]) => (
                    <li key={text}>
                      <Button
                        type="button"
                        variant="link"
                        size="inline"
                        className={cn("whitespace-normal text-left", TONE_TEXT.danger)}
                        onClick={() => setHighlightMatchId(problem.match_id)}
                      >
                        {text}
                      </Button>
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          <BracketTemplateEditor
            draft={draft}
            stageType={stage.stage_type}
            dispatch={dispatch}
            highlightMatchId={highlightMatchId}
          />
        </>
      )}

      <ConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        intent={{
          title: t("resetTitle"),
          description:
            t("resetDescription"),
          confirmLabel: t("resetConfirm"),
          tone: "warning"
        }}
        onConfirm={() => resetMutation.mutate()}
        pending={resetMutation.isPending}
      />
    </section>
  );
}
