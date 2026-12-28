"use client";

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check, Save, SlidersHorizontal, Trash2 } from "lucide-react";

import { GameFilterHint } from "@/components/workspace/GameFilterHint";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { ApiError } from "@/lib/api/error";
import { useFormatter } from "@/lib/datetime/client";
import { formatPercent } from "@/lib/format";
import type { EncounterOverview, EncounterSavedView } from "@/types/encounter.types";
import type { LookupItem } from "@/types/pagination.types";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@craazzzyyfoxx/admin-kit/ui/select";

import { CLOSENESS_STEPS, QUICK_FILTERS, sameFilters, savedViewState } from "./encounters.helpers";
import { useEncounterSavedViews } from "./useEncounterSavedViews";
import type { EncountersFilterControls } from "./useEncountersFilters";

const BEST_OF = [3, 5, 7];

/** «Напряжённость от 60 %» or, for a histogram bucket, «Напряжённость 40–50 %»: the select and its chip agree. */
export function useClosenessLabel() {
  const t = useTranslations();
  const format = useFormatter();
  return (min: number | null, max: number | null) =>
    max == null
      ? t("encounters.toolbar.closenessMin", { pct: formatPercent(format, min ?? 0) })
      : t("encounters.toolbar.closenessRange", {
          from: formatPercent(format, min ?? 0),
          to: formatPercent(format, max)
        });
}

function refusal(error: unknown, code: string): boolean {
  return error instanceof ApiError && error.details.some((detail) => detail.code === code);
}

/**
 * «Фильтры»: everything that narrows the list besides its status and the search. The selects, the quick filters
 * (each narrows what is set already, with its count under it), then the viewer's saved views: applying one replaces
 * the whole filter state, and the one matching it exactly is ticked. The tournament picker is one game's, so under
 * every game its place says to pick one. «Моя команда» needs an account, so a guest is not offered it.
 */
export function EncountersFilters({
  controls,
  counts,
  tournaments,
  gameBound,
  triggerClassName
}: Readonly<{
  controls: EncountersFilterControls;
  counts: EncounterOverview["counts"] | undefined;
  tournaments: LookupItem[];
  /** The page reads one game: its tournaments are offered. */
  gameBound: boolean;
  triggerClassName?: string;
}>) {
  const t = useTranslations();
  const format = useFormatter();
  const closenessLabel = useClosenessLabel();
  const { user } = useAuthProfile();
  const [open, setOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [viewToDelete, setViewToDelete] = useState<EncounterSavedView | null>(null);
  const saved = useEncounterSavedViews({
    onSaved: () => setSaveOpen(false),
    onDeleted: () => setViewToDelete(null)
  });
  // What the reads use: a saved view is compared with, and saved as, the filters in effect.
  const filters = controls.effectiveFilters;
  const quickFilters = QUICK_FILTERS.filter((quick) => quick.id !== "my_team" || user);
  const activeCount = [
    filters.tournament_id != null,
    filters.stage_id != null || filters.stage_item_id != null,
    filters.best_of != null,
    filters.closeness_min != null || filters.closeness_max != null,
    ...quickFilters.map((quick) => quick.isOn(filters))
  ].filter(Boolean).length;
  // A select value is "min:max", either side empty when unbounded.
  const closenessValue =
    filters.closeness_min == null && filters.closeness_max == null
      ? "all"
      : `${filters.closeness_min ?? ""}:${filters.closeness_max ?? ""}`;
  // A bound the select does not offer (a histogram bucket, an old link) is still shown as what it is.
  const closenessItems: string[] = CLOSENESS_STEPS.map((step) => `${step}:`);
  if (closenessValue !== "all" && !closenessItems.includes(closenessValue)) closenessItems.push(closenessValue);
  const bestOfItems =
    filters.best_of != null && !BEST_OF.includes(filters.best_of) ? [...BEST_OF, filters.best_of] : BEST_OF;
  const saveError = saved.saveError
    ? refusal(saved.saveError, "saved_view_exists")
      ? t("encounters.savedViews.exists")
      : refusal(saved.saveError, "saved_view_limit")
        ? t("encounters.savedViews.limit")
        : t("encounters.savedViews.failed")
    : null;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className={triggerClassName}>
            <SlidersHorizontal aria-hidden className="opacity-70" />
            {t("encounters.toolbar.filters")}
            {activeCount ? (
              <span className="tabular-nums text-[color:var(--aqt-teal)]">{format.number(activeCount)}</span>
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          collisionPadding={16}
          aria-label={t("encounters.toolbar.label")}
          className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-2rem)] space-y-4 overflow-y-auto"
        >
          <div className="space-y-3">
            <Field label={t("common.tournament")}>
              {(id) =>
                gameBound ? (
                  <FilterSelect
                    id={id}
                    value={filters.tournament_id == null ? "all" : String(filters.tournament_id)}
                    onValueChange={(value) =>
                      controls.patchFilters({ tournament_id: value === "all" ? null : Number(value) })
                    }
                    items={[
                      ["all", t("encounters.toolbar.tournamentAny")],
                      ...tournaments.map((item): [string, string] => [String(item.id), item.name])
                    ]}
                  />
                ) : (
                  <GameFilterHint className="w-full">{t("encounters.toolbar.tournamentNeedsGame")}</GameFilterHint>
                )
              }
            </Field>
            <Field label={t("encounters.toolbar.format")}>
              {(id) => (
                <FilterSelect
                  id={id}
                  value={filters.best_of == null ? "all" : String(filters.best_of)}
                  onValueChange={(value) => controls.patchFilters({ best_of: value === "all" ? null : Number(value) })}
                  items={[
                    ["all", t("encounters.toolbar.formatAny")],
                    ...bestOfItems.map((count): [string, string] => [
                      String(count),
                      t("encounters.toolbar.formatValue", { count })
                    ])
                  ]}
                />
              )}
            </Field>
            <Field label={t("encounters.toolbar.closeness")}>
              {(id) => (
                <FilterSelect
                  id={id}
                  value={closenessValue}
                  onValueChange={(value) => {
                    const [min, max] = value === "all" ? ["", ""] : value.split(":");
                    controls.patchFilters({
                      closeness_min: min ? Number(min) : null,
                      closeness_max: max ? Number(max) : null
                    });
                  }}
                  items={[
                    ["all", t("encounters.toolbar.closenessAny")],
                    ...closenessItems.map((key): [string, string] => {
                      const [min, max] = key.split(":");
                      return [key, closenessLabel(min ? Number(min) : null, max ? Number(max) : null)];
                    })
                  ]}
                />
              )}
            </Field>
          </div>

          <div role="group" aria-label={t("encounters.presets.quick")}>
            {quickFilters.map((quick) => (
              <Label
                key={quick.id}
                className="flex min-h-8 cursor-pointer items-center gap-2.5 text-caption font-normal max-md:min-h-11"
              >
                <Checkbox
                  checked={quick.isOn(filters)}
                  onCheckedChange={(on) => controls.patchFilters(quick.patch(on === true))}
                />
                {t(quick.label)}
                {counts ? (
                  <span className="ml-auto tabular-nums text-[color:var(--aqt-fg-dim)]">
                    {format.number(counts[quick.id])}
                  </span>
                ) : null}
              </Label>
            ))}
          </div>

          <div className="space-y-1">
            {saved.views?.length ? (
              <>
                <Eyebrow as="p">{t("encounters.presets.saved")}</Eyebrow>
                {saved.views.map((view) => {
                  const state = savedViewState(view.filters);
                  const applied = sameFilters(state, filters);
                  return (
                    <div key={view.id} className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-pressed={applied}
                        className="min-w-0 flex-1 justify-start"
                        onClick={() => {
                          controls.applyFilters(state);
                          setOpen(false);
                        }}
                      >
                        <span className="truncate">{view.name}</span>
                        {applied ? <Check aria-hidden className="ml-auto text-[color:var(--aqt-teal)]" /> : null}
                      </Button>
                      <Button
                        variant="ghost-destructive"
                        size="icon-sm"
                        aria-label={t("encounters.savedViews.deleteAria", { name: view.name })}
                        disabled={saved.deletePending}
                        onClick={() => {
                          setOpen(false);
                          setViewToDelete(view);
                        }}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                  );
                })}
              </>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              disabled={saved.savePending}
              onClick={() => {
                if (!saved.requireAuth()) return;
                saved.clearSaveError();
                setSaveName(t("encounters.savedViews.defaultName"));
                setOpen(false);
                setSaveOpen(true);
              }}
            >
              <Save aria-hidden />
              {t("encounters.presets.save")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      <ConfirmDialog
        open={viewToDelete != null}
        onOpenChange={(next) => {
          if (!next) setViewToDelete(null);
        }}
        intent={{
          title: t("encounters.savedViews.deleteTitle"),
          description: t("encounters.savedViews.deleteBody", { name: viewToDelete?.name ?? "" }),
          confirmLabel: t("common.delete"),
          tone: "danger"
        }}
        pending={saved.deletePending}
        onConfirm={() => {
          if (viewToDelete) saved.remove(viewToDelete.id);
        }}
      />

      <Dialog open={saveOpen} onOpenChange={(open) => setSaveOpen(open || saved.savePending)}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{t("encounters.presets.save")}</DialogTitle>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              const name = saveName.trim();
              if (name) saved.save(name, filters);
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="saved-view-name">{t("encounters.savedViews.nameLabel")}</Label>
              <Input
                id="saved-view-name"
                value={saveName}
                aria-invalid={saveError ? true : undefined}
                aria-describedby={saveError ? "saved-view-error" : undefined}
                onChange={(event) => {
                  setSaveName(event.target.value);
                  if (saveError) saved.clearSaveError();
                }}
                autoFocus
              />
              {saveError ? (
                <p id="saved-view-error" role="alert" className="text-caption text-[color:var(--aqt-rose)]">
                  {saveError}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saved.savePending} onClick={() => setSaveOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={!saveName.trim() || saved.savePending}>
                {t("common.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Field({ label, children }: Readonly<{ label: string; children: (id: string) => ReactNode }>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-caption font-normal text-[color:var(--aqt-fg-muted)]">
        {label}
      </Label>
      {children(id)}
    </div>
  );
}

function FilterSelect({
  id,
  value,
  onValueChange,
  items
}: Readonly<{ id: string; value: string; onValueChange: (value: string) => void; items: [string, string][] }>) {
  return (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger id={id} size="sm" className="w-full max-md:h-10">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map(([itemValue, itemLabel]) => (
          <SelectItem key={itemValue} value={itemValue}>
            {itemLabel}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
