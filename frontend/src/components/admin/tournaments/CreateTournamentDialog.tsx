"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useErrorShown } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Combobox } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { PresetPicker, DEFAULT_PRESET_CHOICE, presetChoiceValid } from "@/components/admin/tournaments/PresetPicker";
import { TournamentOptions } from "@/components/admin/tournaments/TournamentOptions";
import { GameField } from "@/components/workspace/GameField";
import { draftFromRead, toChanges } from "@/lib/flow/flowDraft";
import { applyPreset } from "@/lib/flow/presets";
import { usePresetLabels } from "@/lib/flow/usePresetLabels";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { normalizeChallongeSlug } from "@/lib/tournament/challonge";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import adminService from "@/services/admin.service";
import flowService from "@/services/flow.service";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import type { FlowChanges } from "@/types/flow.types";
import type { Tournament } from "@/types/tournament.types";

type Source = "manual" | "past" | "challonge";

/** Each source as a choice card: what it is, and what it leaves for later. */
const SOURCES = [
  { value: "manual", title: "sourceManual", hint: "sourceManualHint" },
  { value: "past", title: "sourcePast", hint: "sourcePastHint" },
  { value: "challonge", title: "sourceChallonge", hint: "sourceChallongeHint" }
] as const satisfies readonly { value: Source; title: string; hint: string }[];

/** What a copy takes from the past tournament, and what it leaves there. */
const COPY_LISTS = [
  {
    id: "create-tournament-taken",
    title: "taken.title",
    items: ["taken.texts", "taken.teams", "taken.signUp", "taken.stages", "taken.matches", "taken.schedule"]
  },
  {
    id: "create-tournament-from-zero",
    title: "fromZero.title",
    items: ["fromZero.entries", "fromZero.images", "fromZero.prizes", "fromZero.links"]
  }
] as const;

/** "Funny Cup #13" → "Funny Cup #14". Empty when the name does not end in a number of a series (a year is not one). */
const nextName = (name: string) =>
  /(^|\D)\d{1,3}$/.test(name)
    ? name.replace(/\d+$/, (number) => String(Number(number) + 1).padStart(number.length, "0"))
    : "";

/** Visual required marker; `required` on the control carries the semantics. */
const requiredMark = (
  <span aria-hidden className="ml-0.5 text-danger">
    *
  </span>
);

/**
 * "Create tournament": only what a tournament cannot exist without — its game (spec §7.2), where its bracket comes
 * from, a name and dates — plus the preset its graph starts from, which decides the phases it has. A past tournament
 * as the source brings its whole setup instead. It is created Unpublished; the caller opens its Overview, whose
 * checklist walks the rest of the setup.
 */
export function CreateTournamentDialog({
  workspaceId,
  games,
  defaultGame,
  onClose,
  onCreated
}: Readonly<{
  workspaceId: number;
  /** The area's enabled games. */
  games: DisciplineDescriptor[];
  /** `defaultCreationGame` of the list's game filter. */
  defaultGame: string;
  onClose: () => void;
  onCreated: (tournament: Tournament) => void;
}>) {
  const t = useTranslations("adminTournaments.create");
  const describeError = useDescribeError();
  const queryClient = useQueryClient();
  const [game, setGame] = useState(defaultGame);
  const [chosenSource, setSource] = useState<Source>("manual");
  // `null` until typed: the name then follows the past tournament.
  const [typedName, setTypedName] = useState<string | null>(null);
  const [pickedPastId, setPickedPastId] = useState<number | null>(null);
  const [pastOpen, setPastOpen] = useState(false);
  const [challongeSlug, setChallongeSlug] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [preset, setPreset] = useState(DEFAULT_PRESET_CHOICE);
  const labels = usePresetLabels();
  const [submitted, setSubmitted] = useState(false);

  const pastQuery = useQuery({
    queryKey: [...tournamentQueryKeys.adminList(workspaceId, game), "copy-sources"],
    queryFn: ({ signal }) => adminService.getTournamentCopySources(workspaceId, game, signal)
  });
  useErrorShown(pastQuery.error);
  const pastTournaments = pastQuery.data ?? [];
  const noPast = pastQuery.isLoadingError || pastQuery.data?.length === 0;
  const source = chosenSource === "past" && noPast ? "manual" : chosenSource;
  const past = pastTournaments.find((tournament) => tournament.id === pickedPastId) ?? pastTournaments.at(0);
  const name = typedName ?? (source === "past" && past ? nextName(past.name) : "");

  const errors: Record<string, string> = {};
  if (source === "past" && !past) errors.past = t("validation.pastRequired");
  if (source !== "challonge" && !name.trim()) errors.name = t("validation.nameRequired");
  if (source === "challonge" && !challongeSlug.trim()) errors.challongeSlug = t("validation.challongeRequired");
  if (!startDate || !endDate) errors.dates = t("validation.datesRequired");
  if (source === "manual" && !presetChoiceValid(preset)) errors.preset = t("validation.presetInvalid");
  const shownErrors = submitted ? errors : {};

  const create = useMutation({
    // The dialog says it.
    meta: { suppressErrorToast: true },
    mutationFn: async (): Promise<Tournament> => {
      if (source !== "challonge") {
        const created = await adminService.createTournament({
          workspace_id: workspaceId,
          discipline: game,
          name: name.trim(),
          is_hidden: true,
          start_date: startDate,
          end_date: endDate,
          ...(source === "past" ? { copy_from_id: past?.id } : null)
        });
        if (source === "past") return created;
        // The tournament is created with its starter registration → formation pair; the preset grows the graph.
        // A failure here must not fail the mutation: a retry would create a second tournament.
        try {
          const read = await flowService.getAdmin(created.id);
          const draft = applyPreset(draftFromRead(read), preset.preset, { days: preset.days ?? 3, best: preset.best ?? 2 }, labels);
          await flowService.applyChanges(created.id, toChanges(draft) as FlowChanges);
        } catch {
          notify.warning(t("presetWarning"), { description: t("presetWarningDescription") });
        }
        return created;
      }
      const imported = await adminService.createTournamentWithGroups({
        workspace_id: workspaceId,
        discipline: game,
        challonge_slug: normalizeChallongeSlug(challongeSlug),
        start_date: startDate,
        end_date: endDate
      });
      // The import takes no visibility. A failure here must not fail the mutation: a retry would import the bracket a
      // second time.
      try {
        return await adminService.updateTournament(imported.id, { is_hidden: true });
      } catch {
        notify.warning(t("importHideWarning"), { description: t("importHideDescription") });
        return imported;
      }
    },
    onSuccess: (tournament) => {
      void queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.list() });
      notify.success(t("created"), {
        description: t(source === "past" ? "copiedDescription" : "createdDescription")
      });
      onCreated(tournament);
    }
  });

  return (
    <EntityFormDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("title")}
      description={t("description")}
      submitLabel={t("submit")}
      submittingLabel={t("submitting")}
      isSubmitting={create.isPending}
      isDirty={Boolean(typedName?.trim() || challongeSlug.trim() || startDate || endDate)}
      errorMessage={create.isError ? describeError(create.error).message : undefined}
      fieldErrors={shownErrors}
      onSubmit={() => {
        setSubmitted(true);
        if (Object.keys(errors).length === 0) create.mutate();
      }}
    >
      {/* The first choice: it decides which fields follow. The cards say what they choose, so the group's name
          is for assistive tech only. */}
      <RadioGroup
        aria-label={t("source")}
        value={source}
        onValueChange={(next) => {
          setSource(next as Source);
          if (!typedName?.trim()) setTypedName(null);
        }}
      >
        {SOURCES.map(({ value, title, hint }) => {
          const id = `create-tournament-source-${value}`;
          const disabled = value === "past" && pastTournaments.length === 0;
          const pastHint = pastQuery.isLoadingError ? "sourcePastError" : noPast ? "sourcePastEmpty" : hint;
          return (
            <FieldLabel key={value} htmlFor={id}>
              <Field orientation="horizontal" data-disabled={disabled}>
                {/* Named by the title alone; the hint describes it, rather than both reading as one long name. */}
                <RadioGroupItem
                  id={id}
                  value={value}
                  disabled={disabled}
                  aria-labelledby={`${id}-title`}
                  aria-describedby={`${id}-hint`}
                />
                <FieldContent>
                  <FieldTitle id={`${id}-title`}>{t(title)}</FieldTitle>
                  <FieldDescription id={`${id}-hint`} size="sm">
                    {t(value === "past" ? pastHint : hint)}
                  </FieldDescription>
                </FieldContent>
              </Field>
            </FieldLabel>
          );
        })}
      </RadioGroup>

      <GameField
        id="create-tournament-game"
        games={games}
        value={game}
        onChange={setGame}
        disabled={games.length < 2}
      />

      {source === "past" ? (
        <div className="space-y-1.5">
          <Label htmlFor="create-tournament-past">{t("basedOn")}</Label>
          <Combobox
            id="create-tournament-past"
            open={pastOpen}
            onOpenChange={setPastOpen}
            label={past?.name}
            disabled={!past}
            aria-invalid={shownErrors.past ? true : undefined}
            searchPlaceholder={t("basedOnSearch")}
            emptyMessage={t("basedOnNothing")}
          >
            <TournamentOptions
              tournaments={pastTournaments}
              value={past?.id}
              onSelect={(id) => {
                setPickedPastId(id);
                setPastOpen(false);
              }}
            />
          </Combobox>
        </div>
      ) : null}

      {source !== "challonge" ? (
        <div className="space-y-1.5">
          <Label htmlFor="create-tournament-name">
            {t("name")}
            {requiredMark}
          </Label>
          <Input
            id="create-tournament-name"
            value={name}
            onChange={(event) => setTypedName(event.target.value)}
            required
            aria-invalid={shownErrors.name ? true : undefined}
          />
        </div>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="create-tournament-challonge">
            {t("challongeSlug")}
            {requiredMark}
          </Label>
          <Input
            id="create-tournament-challonge"
            value={challongeSlug}
            onChange={(event) => setChallongeSlug(event.target.value)}
            placeholder={t("challongePlaceholder")}
            required
            aria-invalid={shownErrors.challongeSlug ? true : undefined}
          />
          <p className="text-xs text-muted-foreground">{t("challongeHelp")}</p>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="create-tournament-dates">
          {t("dateRange")}
          {requiredMark}
        </Label>
        <DateRangePicker
          id="create-tournament-dates"
          startDate={startDate}
          endDate={endDate}
          onChange={(start, end) => {
            setStartDate(start);
            setEndDate(end);
          }}
        />
      </div>

      {source === "past" ? (
        <div className="grid gap-4 text-caption sm:grid-cols-2">
          {COPY_LISTS.map(({ id, title, items }) => (
            <div key={id} className="space-y-1.5">
              <p id={id} className="font-medium">
                {t(title)}
              </p>
              <ul aria-labelledby={id} className="list-disc space-y-1 pl-5 text-muted-foreground">
                {items.map((item) => (
                  <li key={item}>{t(item)}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}

      {/* A copy and a Challonge import bring their own stages, so only a manual tournament starts from a preset. */}
      {source === "manual" ? (
        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 text-sm font-medium">{t("preset")}</legend>
          <PresetPicker value={preset} onChange={setPreset} />
          <p className="text-xs text-muted-foreground">{t("presetHelp")}</p>
          {shownErrors.preset ? <p className="text-xs text-danger">{shownErrors.preset}</p> : null}
        </fieldset>
      ) : null}
    </EntityFormDialog>
  );
}
