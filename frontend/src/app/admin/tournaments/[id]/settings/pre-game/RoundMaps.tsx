"use client";

import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";
import { ClipboardPaste, Sparkles } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { SettingGroup } from "@/components/kit/SettingRow";
import { PickBanItemThumb } from "@/components/pick-ban/PickBanItemThumb";
import { Textarea } from "@/components/ui/textarea";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import {
  MIN_CELL_MAPS,
  autofillCells,
  cellsOf,
  pasteMaps,
  roundScope,
  scopeKey,
  withCells,
  type PlanMap,
  type PlanScope,
  type PreGamePlan
} from "@/lib/tournament/pre-game-plan";
import { cn } from "@/lib/utils";
import type { PickBanRound } from "@/types/tournament.types";

import { ItemToggles, type CatalogueItem } from "./ItemToggles";
import type { StageRounds } from "./useTournamentRounds";

const keyOf = (round: PickBanRound) => scopeKey(roundScope(round));

/** The maps of a series stand side by side where their names fit: past three maps that takes a wide card. */
const SIDE_BY_SIDE = {
  short: {
    row: "@2xl:[grid-template-columns:repeat(var(--maps),minmax(0,1fr))] @2xl:divide-x @2xl:divide-y-0",
    cell: "@2xl:px-3",
    maps: "@2xl:flex-col @2xl:flex-nowrap"
  },
  long: {
    row: "@4xl:[grid-template-columns:repeat(var(--maps),minmax(0,1fr))] @4xl:divide-x @4xl:divide-y-0",
    cell: "@4xl:px-3",
    maps: "@4xl:flex-col @4xl:flex-nowrap"
  }
};

/** The rounds that play their own maps: a row per round, a cell per map of the series. */
export function RoundMaps({
  plan,
  stages,
  rounds,
  maps,
  catalogue,
  roundName,
  selected,
  onSelect,
  onChange
}: Readonly<{
  plan: PreGamePlan;
  stages: readonly StageRounds[];
  /** Only the rounds whose rules play by rounds. */
  rounds: readonly PickBanRound[];
  maps: readonly PlanMap[];
  catalogue: readonly CatalogueItem[];
  roundName: (scope: PlanScope) => string;
  /** The round the example shows. */
  selected: string | null;
  onSelect: (round: string) => void;
  onChange: (cells: PreGamePlan["cells"]) => void;
}>) {
  const t = useTranslations("pickBan.admin.rounds");
  const [open, setOpen] = useState<{ round: string; map: number } | null>(null);
  const [pasting, setPasting] = useState(false);

  const shown = stages
    .map(({ stage, rounds: own }) => ({
      stage,
      rounds: own.filter((round) => rounds.includes(round))
    }))
    .filter((one) => one.rounds.length > 0);
  const unfilled = rounds.some((round) =>
    cellsOf(plan, round).some((cell) => cell.maps.length < MIN_CELL_MAPS)
  );

  function setCell(round: PickBanRound, index: number, chosen: number[]) {
    const cells = cellsOf(plan, round);
    cells[index] = { ...cells[index], maps: chosen };
    onChange(withCells(plan, round, cells));
  }

  function openNext(round: PickBanRound, index: number) {
    const next = index + 1 < round.best_of ? round : rounds[rounds.indexOf(round) + 1];
    setOpen(next == null ? null : { round: keyOf(next), map: next === round ? index + 1 : 0 });
    if (next != null) onSelect(keyOf(next));
  }

  return (
    <SettingGroup
      id="rounds"
      title={t("title")}
      description={t("description")}
      flush
      actions={
        <>
          {unfilled ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onChange(autofillCells(plan, rounds, maps))}
            >
              <Sparkles aria-hidden />
              {t("autofill")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={() => setPasting(true)}>
            <ClipboardPaste aria-hidden />
            {t("paste")}
          </Button>
        </>
      }
    >
      {shown.map(({ stage, rounds: own }) => (
        <section
          key={stage.id}
          aria-label={stage.name}
          className="border-b border-border last:border-b-0"
        >
          {shown.length > 1 ? (
            <h3 className="border-b border-border/60 px-5 py-2 text-ui font-medium text-[color:var(--aqt-fg-muted)]">
              {stage.name}
            </h3>
          ) : null}
          <div className="divide-y divide-border/60">
            {own.map((round) => {
              const key = keyOf(round);
              const name = roundName(roundScope(round));
              const cells = cellsOf(plan, round);
              const opened = open?.round === key ? open.map : null;
              const across = SIDE_BY_SIDE[round.best_of > 3 ? "long" : "short"];
              return (
                <Fragment key={key}>
                  <div
                    id={`round-${key}`}
                    className="grid scroll-mt-16 @2xl:grid-cols-[10rem_minmax(0,1fr)]"
                  >
                    <RowButton
                      type="button"
                      aria-current={selected === key ? "true" : undefined}
                      onClick={() => onSelect(key)}
                      className="flex items-baseline gap-2 px-5 py-2.5 text-start @2xl:flex-col @2xl:gap-0.5"
                    >
                      <span className="text-body font-medium text-[color:var(--aqt-fg)]">
                        {name}
                      </span>
                      <span className="text-caption text-[color:var(--aqt-fg-dim)]">
                        {t("bestOf", { count: round.best_of })}
                      </span>
                    </RowButton>
                    <div
                      className={cn("grid min-w-0 divide-y divide-border/40", across.row)}
                      style={{ "--maps": round.best_of } as React.CSSProperties}
                    >
                      {cells.map((cell, index) => (
                        <RowButton
                          key={index}
                          type="button"
                          aria-expanded={opened === index}
                          aria-current={opened === index ? "true" : undefined}
                          onClick={() => {
                            onSelect(key);
                            setOpen(opened === index ? null : { round: key, map: index });
                          }}
                          className={cn(
                            "flex min-w-0 flex-col items-start gap-1.5 px-5 py-2.5 text-start",
                            across.cell
                          )}
                        >
                          <span className="text-caption text-[color:var(--aqt-fg-dim)]">
                            {t("map", { number: index + 1 })}
                          </span>
                          {cell.maps.length > 0 ? (
                            <span
                              className={cn(
                                "flex w-full min-w-0 flex-wrap gap-x-4 gap-y-1",
                                across.maps
                              )}
                            >
                              {cell.maps.map((id) => {
                                const map = catalogue.find((one) => one.id === id);
                                return (
                                  <span key={id} className="flex min-w-0 items-center gap-2">
                                    <PickBanItemThumb
                                      kind="map"
                                      item={map && { name: map.name, image_path: map.imageSrc }}
                                      name={map?.name ?? t("unknownMap", { id })}
                                      size={20}
                                    />
                                    <span className="min-w-0 text-body leading-tight text-[color:var(--aqt-fg)]">
                                      {map?.name ?? t("unknownMap", { id })}
                                    </span>
                                  </span>
                                );
                              })}
                            </span>
                          ) : null}
                          {cell.maps.length < MIN_CELL_MAPS ? (
                            <span className="text-body text-[color:var(--aqt-fg-muted)]">
                              {t(cell.maps.length === 0 ? "empty" : "oneMore")}
                            </span>
                          ) : null}
                        </RowButton>
                      ))}
                    </div>
                  </div>
                  {opened != null && opened < cells.length ? (
                    <div
                      role="group"
                      aria-label={t("cell", { round: name, number: opened + 1 })}
                      className="@container flex flex-col gap-4 bg-[color:var(--aqt-card-2)] px-5 py-4"
                    >
                      <ItemToggles
                        kind="map"
                        items={catalogue}
                        chosen={cells[opened].maps}
                        onChange={(chosen) => setCell(round, opened, chosen)}
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openNext(round, opened)}
                        >
                          {t("next")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setOpen(null)}
                        >
                          {t("done")}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </Fragment>
              );
            })}
          </div>
        </section>
      ))}
      <PasteMaps
        open={pasting}
        onOpenChange={setPasting}
        from={rounds.find((round) => keyOf(round) === selected) ?? rounds[0]}
        plan={plan}
        rounds={rounds}
        maps={maps}
        roundName={roundName}
        onPaste={onChange}
      />
    </SettingGroup>
  );
}

function PasteMaps({
  open,
  onOpenChange,
  from,
  plan,
  rounds,
  maps,
  roundName,
  onPaste
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  from: PickBanRound;
  plan: PreGamePlan;
  rounds: readonly PickBanRound[];
  maps: readonly PlanMap[];
  roundName: (scope: PlanScope) => string;
  onPaste: (cells: PreGamePlan["cells"]) => void;
}>) {
  const t = useTranslations("pickBan.admin.rounds.pasteDialog");
  const [text, setText] = useState("");
  const read = pasteMaps(text, plan, from, rounds, maps);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {t("description", { round: roundName(roundScope(from)) })}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          rows={10}
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label={t("title")}
          placeholder={t("placeholder")}
        />
        <div aria-live="polite" className="min-h-5 text-body text-[color:var(--aqt-fg-muted)]">
          {read.found > 0 ? (
            <p>
              {t("found", {
                count: read.found,
                rounds: read.rounds.map((round) => roundName(roundScope(round))).join(", ")
              })}
            </p>
          ) : text.trim() !== "" && read.unknown.length === 0 ? (
            <p>{t("nothing")}</p>
          ) : null}
          {read.unknown.length > 0 ? (
            <p>{t("unknown", { names: read.unknown.join(", ") })}</p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            disabled={read.found === 0}
            onClick={() => {
              onPaste(read.cells);
              setText("");
              onOpenChange(false);
              notify.success(t("pasted", { count: read.found }));
            }}
          >
            {t("apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
