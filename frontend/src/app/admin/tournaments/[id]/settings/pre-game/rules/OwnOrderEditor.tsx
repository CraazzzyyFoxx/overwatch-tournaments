"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates
} from "@dnd-kit/sortable";
import { ArrowLeft, ArrowRight, Ellipsis, Plus, TriangleAlert } from "lucide-react";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@craazzzyyfoxx/admin-kit/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { SortableGrip, useSortableRow } from "@/components/kit/SortableRows";
import { SIDE_TEXT } from "@/components/match/EncounterAtoms";
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import { useSideLabel } from "@/components/pick-ban/useSideLabel";
import { cn } from "@/lib/utils";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import {
  actorsMessageKey,
  appendMove,
  duplicatePhase,
  movePhase,
  newPhase,
  parseRulesetJson,
  relocateMove,
  removePhase,
  removeStep,
  updatePhase,
  updateStep
} from "@/lib/tournament/pick-ban-config";
import type {
  MapVetoMode,
  PickBanCondition,
  PickBanKind,
  PickBanRulesCatalog,
  PickBanRuleset,
  PickBanRulesetPhase,
  PickBanRulesetStep,
  PickBanRulesIssue
} from "@/types/tournament.types";
import type { CatalogueItem } from "../ItemToggles";
import { ItemsDialog } from "../ItemsDialog";
import { ConditionField } from "./ConditionField";
import { describeCondition } from "./describeCondition";
import { IssueList } from "./IssueList";
import { StepInspector } from "./StepInspector";
import { useRulesCatalog } from "./useRulesCatalog";

interface EditorProps {
  kind: PickBanKind;
  mode: MapVetoMode;
  discipline: string;
  ruleset: PickBanRuleset;
  onChange: (next: PickBanRuleset) => void;
  issues: PickBanRulesIssue[];
  catalogue: CatalogueItem[];
  disabled?: boolean;
}

const firstMap = { type: "map_index", params: { op: "==", value: 1 } };
const laterMaps = { type: "map_index", params: { op: ">=", value: 2 } };
function matchesMap(test: PickBanCondition, expected: typeof firstMap) {
  return (
    "type" in test &&
    test.type === expected.type &&
    Object.keys(test).length === 2 &&
    test.params?.op === expected.params.op &&
    test.params.value === expected.params.value &&
    Object.keys(test.params).length === 2
  );
}

export function OwnOrderEditor(props: Readonly<EditorProps>) {
  const { kind, mode, ruleset, onChange, disabled, issues } = props;
  const t = useTranslations("pickBan.rules");
  const id = useId();
  const catalog = useRulesCatalog(props.discipline);
  const [selected, select] = useState<string | null>(null);
  const [json, setJson] = useState<"paste" | "copy" | null>(null);
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (pendingFocus.current == null) return;
    document.getElementById(pendingFocus.current)?.focus();
    pendingFocus.current = null;
  }, [ruleset]);
  const lanes = ruleset.phases;
  // One pass over a shared map list settles the whole series: no later map to give its own order.
  const split =
    lanes.length === 1 &&
    !Object.keys(lanes[0].when).length &&
    !(kind === "map" && mode === "pool");
  const merge =
    lanes.length === 2 &&
    matchesMap(lanes[0].when, firstMap) &&
    matchesMap(lanes[1].when, laterMaps);

  function changeLayout() {
    if (split) {
      const [first, second] = duplicatePhase(ruleset, lanes[0].id).phases;
      onChange({
        ...ruleset,
        phases: [
          { ...first, when: firstMap },
          { ...second, when: laterMaps }
        ]
      });
    } else if (merge) onChange({ ...ruleset, phases: [{ ...lanes[0], name: null, when: {} }] });
  }
  async function copy() {
    const value = JSON.stringify(ruleset, null, 2);
    try {
      await navigator.clipboard.writeText(value);
      notify.success(t("json.copied"));
    } catch {
      setText(value);
      setJson("copy");
    }
  }
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {(split || merge) && (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={changeLayout}>
            {t(split ? "lane.split" : "lane.merge")}
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="ms-auto"
              aria-label={t("lane.editorMenu")}
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void copy()}>{t("json.export")}</DropdownMenuItem>
            <DropdownMenuItem
              disabled={disabled}
              onSelect={() => {
                setText("");
                setInvalid(false);
                setJson("paste");
              }}
            >
              {t("json.import")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={disabled}
              onSelect={() => {
                const lane = newPhase(ruleset);
                // A shared list is settled in one go, so only the length of the match can tell its orders apart.
                if (lanes.length) {
                  lane.when =
                    props.kind === "map" && props.mode === "pool"
                      ? { type: "best_of", params: { op: "==", value: 5 } }
                      : { type: "is_last_map", params: {} };
                }
                const fallback = lanes.findIndex((other) => !Object.keys(other.when).length);
                // The first match wins: after "map 2 and on" the new order would never play.
                const at = fallback < 0 ? Math.max(0, lanes.length - 1) : fallback;
                onChange({ ...ruleset, phases: lanes.toSpliced(at, 0, lane) });
              }}
            >
              {t("lane.add")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <DndContext
        id={id}
        sensors={sensors}
        collisionDetection={(args) => {
          if (!args.pointerCoordinates) return closestCenter(args);
          const hits = pointerWithin(args);
          const move = hits.find((hit) => !String(hit.id).startsWith("lane:"));
          return move ? [move] : hits;
        }}
        onDragEnd={({ active, over }) => {
          if (!over || disabled || active.id === over.id) return;
          const target = String(over.id);
          const lane = lanes.find(
            (row) => `lane:${row.id}` === target || row.steps.some((step) => step.id === target)
          );
          if (!lane) return;
          const at = lane.steps.findIndex((step) => step.id === target);
          onChange(
            relocateMove(ruleset, String(active.id), lane.id, at < 0 ? lane.steps.length : at)
          );
          select(String(active.id));
        }}
      >
        <div className="divide-y divide-border">
          {lanes.map((lane, index) => (
            <Lane
              key={lane.id}
              {...props}
              editorId={id}
              catalog={catalog.data}
              lane={lane}
              index={index}
              selected={selected}
              select={select}
              focusNext={(target) => {
                pendingFocus.current = target;
              }}
            />
          ))}
        </div>
      </DndContext>
      <IssueList issues={issues} id={`${id}-issues`} />
      <Dialog
        open={json !== null}
        onOpenChange={(open) => {
          if (!open) setJson(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(json === "copy" ? "json.export" : "json.importTitle")}</DialogTitle>
            <DialogDescription>
              {t(json === "copy" ? "json.copyManual" : "json.importHint")}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={text}
            readOnly={json === "copy"}
            rows={10}
            aria-label={t(json === "copy" ? "json.export" : "json.importTitle")}
            aria-invalid={invalid && json === "paste"}
            onChange={(event) => {
              setText(event.target.value);
              setInvalid(false);
            }}
          />
          {invalid && json === "paste" && (
            <p role="alert" className="text-body text-destructive">
              {t("json.importFailed")}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setJson(null)}>
              {t("json.cancel")}
            </Button>
            {json === "paste" && (
              <Button
                disabled={disabled}
                onClick={() => {
                  const next = parseRulesetJson(text);
                  if (!next) return setInvalid(true);
                  select(null);
                  onChange(next);
                  setJson(null);
                }}
              >
                {t("json.apply")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Lane({
  lane,
  index,
  selected,
  select,
  focusNext,
  ruleset,
  issues,
  disabled,
  onChange,
  kind,
  catalogue,
  discipline,
  catalog,
  editorId
}: Readonly<
  EditorProps & {
    catalog: PickBanRulesCatalog | undefined;
    editorId: string;
    /** The element that takes focus once the changed order is on screen. */
    focusNext: (elementId: string) => void;
    lane: PickBanRulesetPhase;
    index: number;
    selected: string | null;
    select: (id: string | null) => void;
  }
>) {
  const t = useTranslations("pickBan.rules");
  const [editing, setEditing] = useState<"when" | "pool_filter" | "playable" | null>(null);
  const { setNodeRef, isOver } = useDroppable({
    id: `lane:${lane.id}`,
    disabled: disabled || !!lane.generator
  });
  const title = describeCondition(lane.when, t);
  const path = `phases[${index}]`;
  const marked = issues.some((issue) => issue.path === path || issue.path.startsWith(`${path}.`));
  const position = lane.steps.findIndex((step) => step.id === selected);
  const step = lane.steps[position];
  const previous = ruleset.phases.slice(0, index).findLast((other) => !other.generator);
  const next = ruleset.phases.slice(index + 1).find((other) => !other.generator);
  function shift(delta: number) {
    const at = position + delta;
    const target = at < 0 ? previous : at >= lane.steps.length ? next : lane;
    if (!target) return;
    focusNext(`${editorId}-move-${step.id}`);
    onChange(
      relocateMove(
        ruleset,
        step.id,
        target.id,
        target === lane ? at : delta < 0 ? target.steps.length : 0
      )
    );
  }
  function remove() {
    const neighbour = lane.steps[position + 1] ?? lane.steps[position - 1];
    focusNext(neighbour ? `${editorId}-move-${neighbour.id}` : `${editorId}-add-${lane.id}`);
    select(null);
    onChange(removeStep(ruleset, lane.id, step.id));
  }
  return (
    <section
      ref={setNodeRef}
      aria-label={title}
      aria-describedby={marked ? `${editorId}-issues` : undefined}
      className={cn("min-w-0 space-y-2 py-3", isOver && "bg-muted")}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="break-words text-body font-medium">
            {marked && (
              <TriangleAlert className="me-1 inline size-4 text-destructive" aria-hidden />
            )}
            {title}
          </h4>
          {!!Object.keys(lane.pool_filter).length && (
            <p className="break-words text-caption text-muted-foreground">
              {describeCondition(lane.pool_filter, t, "pool", kind, catalogue)}
            </p>
          )}
          {lane.playable != null && (
            <p className="break-words text-caption text-muted-foreground">
              {t("lane.playableOnly", {
                heroes: lane.playable
                  .map((id) => catalogue.find((item) => item.id === id)?.name ?? `#${id}`)
                  .join(", ")
              })}
            </p>
          )}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={t("lane.menu", { title })}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={disabled} onSelect={() => setEditing("when")}>
              {t("lane.when")}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={disabled} onSelect={() => setEditing("pool_filter")}>
              {t(`lane.pool.${kind}`)}
            </DropdownMenuItem>
            {kind === CHARACTER_PICK_BAN_KIND && (
              <DropdownMenuItem disabled={disabled} onSelect={() => setEditing("playable")}>
                {t("lane.playable")}
              </DropdownMenuItem>
            )}
            {lane.playable != null && (
              <DropdownMenuItem
                disabled={disabled}
                onSelect={() => onChange(updatePhase(ruleset, lane.id, { playable: undefined }))}
              >
                {t("lane.playableAll")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              disabled={disabled || index === 0}
              onSelect={() => onChange(movePhase(ruleset, lane.id, -1))}
            >
              {t("lane.up")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={disabled || index === ruleset.phases.length - 1}
              onSelect={() => onChange(movePhase(ruleset, lane.id, 1))}
            >
              {t("lane.down")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={disabled}
              onSelect={() => onChange(duplicatePhase(ruleset, lane.id))}
            >
              {t("lane.duplicate")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={disabled || ruleset.phases.length === 1}
              onSelect={() => onChange(removePhase(ruleset, lane.id))}
            >
              {t("lane.remove")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {editing === "playable" && (
        <ItemsDialog
          kind={kind}
          items={catalogue}
          chosen={lane.playable ?? []}
          title={t("lane.playable")}
          description={t("lane.playableHint")}
          onApply={(playable) => onChange(updatePhase(ruleset, lane.id, { playable }))}
          onClose={() => setEditing(null)}
        />
      )}
      {editing && editing !== "playable" && (
        <ConditionField
          label={t(editing === "when" ? "lane.when" : `lane.pool.${kind}`)}
          description={t(editing === "when" ? "lane.whenHint" : `lane.poolHint.${kind}`)}
          kind={kind}
          catalogue={catalogue}
          catalog={catalog}
          context={editing === "when" ? "round" : "pool"}
          value={lane[editing]}
          disabled={disabled}
          onClose={() => setEditing(null)}
          onChange={(value) => onChange(updatePhase(ruleset, lane.id, { [editing]: value }))}
        />
      )}
      {lane.generator && <p className="text-body">{t(`lane.generator.${lane.generator}`)}</p>}
      {(!lane.generator || lane.steps.length > 0) && (
        <SortableContext items={lane.steps.map((item) => item.id)} strategy={rectSortingStrategy}>
          <div className="flex flex-wrap items-center gap-2">
            {lane.steps.map((item, i) => (
              <Move
                key={item.id}
                buttonId={`${editorId}-move-${item.id}`}
                step={item}
                discipline={discipline}
                index={i}
                selected={selected === item.id}
                marked={issues.some(
                  ({ path: p }) =>
                    p === `${path}.steps[${i}]` || p.startsWith(`${path}.steps[${i}].`)
                )}
                disabled={disabled}
                onClick={() => select(selected === item.id ? null : item.id)}
              />
            ))}
            {!lane.generator && (
              <Button
                id={`${editorId}-add-${lane.id}`}
                variant="dashed"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  const updated = appendMove(ruleset, lane, discipline);
                  onChange(updated);
                  select(
                    updated.phases[index].steps.find((item) => !lane.steps.includes(item))!.id
                  );
                }}
              >
                <Plus />
                {t("step.add")}
              </Button>
            )}
          </div>
        </SortableContext>
      )}
      {step && (
        <div className="space-y-3 border-t border-border pt-3">
          <StepInspector
            key={step.id}
            step={step}
            kind={kind}
            discipline={discipline}
            catalog={catalog}
            catalogue={catalogue}
            sidesAssigned={lane.steps
              .slice(0, position)
              .some((item) => item.action === "side_pick")}
            disabled={disabled}
            onChange={(patch) => onChange(updateStep(ruleset, lane.id, step.id, patch))}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || (position === 0 && !previous)}
              onClick={() => shift(-1)}
            >
              <ArrowLeft />
              {t("step.left")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || (position === lane.steps.length - 1 && !next)}
              onClick={() => shift(1)}
            >
              {t("step.right")}
              <ArrowRight />
            </Button>
            <Button size="sm" variant="ghost" disabled={disabled} onClick={remove}>
              {t("step.remove")}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function Move({
  buttonId,
  step,
  index,
  discipline,
  selected,
  marked,
  disabled,
  onClick
}: Readonly<{
  buttonId: string;
  step: PickBanRulesetStep;
  index: number;
  discipline: string;
  selected: boolean;
  marked: boolean;
  disabled?: boolean;
  onClick: () => void;
}>) {
  const t = useTranslations("pickBan.rules");
  const sideLabel = useSideLabel();
  const detailsId = useId();
  const { ref, style, handleProps } = useSortableRow(step.id, disabled);
  const actor = actorsMessageKey(step.actors);
  const who = step.actors.startsWith("side:")
    ? sideLabel(discipline, step.actors.slice(5))
    : actor === "other"
      ? step.actors
      : t(`actors.${actor}`);
  const color = ["first", "slot_1"].includes(actor)
    ? SIDE_TEXT[1]
    : ["second", "slot_2"].includes(actor)
      ? SIDE_TEXT[2]
      : undefined;
  const tags = [
    step.count !== 1 && `×${step.count}`,
    step.blind && t("summary.blind"),
    step.target && t("summary.perTarget"),
    step.action === "ban" &&
      step.lifetime !== 1 &&
      (step.lifetime == null
        ? t("summary.lifetimeSeries")
        : t("summary.lifetimeMaps", { count: step.lifetime }))
  ].filter(Boolean);
  return (
    <div ref={ref} style={style} className="flex max-w-full items-center">
      {!disabled && (
        <SortableGrip
          handleProps={handleProps}
          label={t("step.reorder", { n: index + 1 })}
          className="touch-none"
        />
      )}
      <div className="min-w-0">
        <Button
          id={buttonId}
          size="sm"
          variant={selected ? "secondary" : "outline"}
          className="max-w-full"
          aria-expanded={selected}
          aria-describedby={tags.length ? detailsId : undefined}
          aria-invalid={marked || undefined}
          onClick={onClick}
        >
          {marked && <TriangleAlert className="size-4 text-destructive" aria-hidden />}
          <span className="truncate">
            <span className={color}>{who}</span>: {t(`action.${step.action}`).toLowerCase()}
          </span>
        </Button>
        {tags.length > 0 && (
          <p id={detailsId} className="mt-1 max-w-48 text-label text-muted-foreground">
            {tags.join(" · ")}
          </p>
        )}
      </div>
    </div>
  );
}
