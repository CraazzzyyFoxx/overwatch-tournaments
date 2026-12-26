"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useRef,
  useState
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Redo2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { ConfirmDialog, type ConfirmIntent } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { useUnsavedGuard } from "@craazzzyyfoxx/admin-kit/kit/useUnsavedGuard";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Combobox, ComboboxCheck, ComboboxMeta } from "@craazzzyyfoxx/admin-kit/ui/combobox";
import { CommandGroup, CommandItem } from "@craazzzyyfoxx/admin-kit/ui/command";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { PageStateCard } from "@/components/ui/page-state-card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useCastState } from "@/hooks/cast/useCastState";
import { useLayerTitle } from "@/hooks/cast/useLayerTitle";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { castPalette } from "@/lib/cast/palette";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { CAST_HEIGHT, CAST_SCENE_KEYS, CAST_WIDTH } from "@/lib/cast/scenes";
import { shownCastGame } from "@/lib/cast/series";
import { createLayer } from "@/lib/cast/layer-factory";
import { isNotFoundError } from "@/lib/api/error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import castService from "@/services/cast.service";
import type {
  CastAsset,
  CastLayer,
  CastSceneKey,
  CastStyle,
  CastStyleDocument,
  CastTransition
} from "@/types/cast.types";
import type { Workspace } from "@/types/workspace.types";
import { AddPanel } from "./AddPanel";
import { readMediaSize } from "./AssetPreview";
import { dropDraft, dropDraftOf, keepDraft, readDraft, settleDraft, styleSaveKey } from "./drafts";
import {
  MAX_LAYERS,
  changeLayer,
  duplicateLayer,
  editorReducer,
  initEditor,
  removeLayer,
  reorderLayers
} from "./editor-state";
import { EditorCanvas } from "./EditorCanvas";
import { EditorDetour, STYLES_HREF } from "./EditorDetour";
import { SwitchField } from "./fields";
import { moveRect } from "./geometry";
import { createDataLayer, createMediaLayer } from "./layer-catalogue";
import { newLayerId } from "./layer-ids";
import { LayerAddress } from "./LayerAddress";
import { LayerList } from "./LayerList";
import { LayerProperties, type LayerPatch } from "./LayerProperties";
import {
  PREVIEW_PHASES,
  isPhasedScene,
  useSceneData,
  type PhasedScene,
  type PreviewPhase
} from "./preview-data";
import { RecoveryDialog, type Recovery } from "./RecoveryDialog";
import { SceneProperties } from "./SceneProperties";
import { shortcutOf } from "./shortcuts";
import { TransitionProperties } from "./TransitionProperties";
import { hasErrorCode, useStyleAssets } from "./useCastAssets";
import { SAMPLE, usePreview } from "./usePreview";

/** Three columns and a canvas worth drawing on do not fit below this. */
const WIDE = "(min-width: 1100px)";

/** Sends a field to the document only when it says something new, so leaving a field is not an edit. */
const patched = (layer: CastLayer, patch: Partial<CastLayer>): CastLayer =>
  Object.entries(patch).every(
    ([key, value]) => JSON.stringify(layer[key as keyof CastLayer]) === JSON.stringify(value)
  )
    ? layer
    : ({ ...layer, ...patch } as CastLayer);

/**
 * The scene editor of one style. It holds the document from the moment it opens;
 * loading the stored one again means mounting a new editor (`onReload`). Edits
 * left unsaved in this page's life are taken up again (`drafts.ts`).
 */
export function StyleEditor({
  workspaceId,
  workspace,
  style,
  deleted = false,
  onReload
}: Readonly<{
  workspaceId: number;
  workspace: Workspace | undefined;
  style: CastStyle;
  /** Opened from a draft alone: the stored style is gone. */
  deleted?: boolean;
  /** Reads the stored style again and opens a new editor on it. Rejects when it could not be read. */
  onReload: () => Promise<void>;
}>) {
  const t = useTranslations("cast.editor");
  const tScenes = useTranslations("cast.scenes");
  const router = useRouter();
  const queryClient = useQueryClient();
  const wide = useMediaQuery(WIDE, true);

  const [draft] = useState(() => readDraft(workspaceId, style.id));
  const [state, dispatch] = useReducer(
    editorReducer,
    null,
    () => draft?.state ?? initEditor(style.document)
  );
  const [revision, setRevision] = useState(draft?.revision ?? style.revision);
  const [longNames, setLongNames] = useState(false);
  const [showHud, setShowHud] = useState(true);
  const [phases, setPhases] = useState<Record<PhasedScene, PreviewPhase>>({
    bracket: "onAir",
    result: "map",
    draft: "pick"
  });
  const [confirming, setConfirming] = useState<Recovery | "onAir" | { leaveTo: string } | null>(
    deleted ? "deleted" : draft && draft.revision !== style.revision ? "conflict" : null
  );

  const { document, selectedId } = state;
  const scene = document.scenes[state.scene];
  const selected = scene.layers.find((layer) => layer.id === selectedId);
  const dirty = document !== state.saved;
  const full = scene.layers.length >= MAX_LAYERS;

  const assets = useStyleAssets(workspaceId, style.assets);
  const titleOf = useLayerTitle(assets);
  const phased = isPhasedScene(state.scene) ? state.scene : null;
  const preview = usePreview(workspaceId, workspace, longNames, phased ? phases[phased] : "onAir");
  const data = useSceneData(scene, preview.data);
  const cast = useCastState(workspaceId).data;
  const onAir = cast?.style_id === style.id;
  // Until the broadcast is known this style may be the one viewers see.
  const mayBeOnAir = cast === undefined || onAir;
  const palette = useMemo(
    () =>
      castPalette(
        document.colors,
        {
          a: data?.match?.teams.a.captainHeroColor ?? null,
          b: data?.match?.teams.b.captainHeroColor ?? null,
          event: data?.workspace.color ?? null
        },
        // As `CastSceneView` finds it.
        data?.result?.winner ?? data?.draft?.made.at(0)?.teamColor ?? null,
        document.theme
      ),
    [document.colors, document.theme, data]
  );

  useEffect(() => {
    if (dirty) keepDraft(workspaceId, { style, state, revision });
    else dropDraft(workspaceId, style.id);
  }, [dirty, workspaceId, style, state, revision]);

  const save = useMutation({
    mutationKey: styleSaveKey(workspaceId, style.id),
    mutationFn: (sent: CastStyleDocument) =>
      castService.updateStyle(workspaceId, style.id, { revision, document: sent }),
    meta: { suppressErrorToast: true },
    onSuccess: async (stored, sent) => {
      settleDraft(workspaceId, sent, stored);
      setRevision(stored.revision);
      setConfirming(null);
      dispatch({ type: "saved", document: sent });
      notify.success(t("saved"));
      void queryClient.invalidateQueries({
        queryKey: castQueryKeys.styles(workspaceId),
        exact: true
      });
      // The list's thumbnail and the next opening read this entry; an older read must not land on it.
      const own = { queryKey: castQueryKeys.style(workspaceId, style.id), exact: true };
      await queryClient.cancelQueries(own);
      queryClient.setQueryData(own.queryKey, stored);
    },
    onError: (error) => {
      if (hasErrorCode(error, "cast_style_changed")) setConfirming("conflict");
      else if (isNotFoundError(error)) setConfirming("deleted");
      else {
        setConfirming(null);
        notify.apiError(error, { title: t("saveFailed") });
      }
    }
  });
  const submit = () => {
    // What is drawn from here on is a step of its own: undo must be able to stop at what was saved.
    dispatch({ type: "seal" });
    save.mutate(document);
  };
  const saveAsNew = useMutation({
    mutationFn: (copy: { name: string; document: CastStyleDocument }) =>
      castService.createStyle(workspaceId, copy),
    meta: { suppressErrorToast: true },
    onSuccess: (_, sent) => {
      dropDraftOf(workspaceId, style.id, sent.document);
      dispatch({ type: "saved", document: sent.document });
      void queryClient.invalidateQueries({
        queryKey: castQueryKeys.styles(workspaceId),
        exact: true
      });
    },
    onError: (error) => notify.apiError(error, { title: t("saveFailed") })
  });
  const load = useMutation({
    mutationFn: onReload,
    meta: { suppressErrorToast: true },
    onError: (error) => {
      if (isNotFoundError(error)) setConfirming("deleted");
      else notify.apiError(error, { title: t("recovery.loadFailed") });
    }
  });

  useUnsavedGuard({
    dirty,
    onNavigationBlocked: useCallback((href: string) => setConfirming({ leaveTo: href }), [])
  });

  const seal = () => dispatch({ type: "seal" });
  // Bound to the scene that is open now: an upload may end after another one was opened.
  const sceneKey = state.scene;
  const add = (layer: CastLayer) => dispatch({ type: "add", scene: sceneKey, layer });
  const change = (id: string, patch: LayerPatch, group?: string) =>
    dispatch({
      type: "edit",
      scene: sceneKey,
      edit: changeLayer(id, (layer) =>
        patched(layer, typeof patch === "function" ? patch(layer) : patch)
      ),
      group
    });
  // Who changed a field last. An upload counts from its start, not from its end.
  const latest = useRef(new Map<string, symbol>());
  const claim = (field: string) => {
    const mine = Symbol(field);
    latest.current.set(field, mine);
    return () => latest.current.get(field) === mine;
  };
  const changeTransition = (transition: Partial<CastTransition>) => {
    // Only another file: a new moment does not take back the video that is still on its way.
    if ("asset_id" in transition) claim("transition");
    dispatch({ type: "transition", transition });
  };
  const changeTransitionLater = () => {
    const isLast = claim("transition");
    return ({ id }: CastAsset) => {
      if (isLast()) dispatch({ type: "transition", transition: { asset_id: id } });
    };
  };
  const changeField = (id: string, patch: LayerPatch, field: string) => {
    claim(`${sceneKey}:${id}:${field}`);
    change(id, patch, `${id}:${field}`);
  };
  const changeLater = (id: string, field: string) => {
    const isLast = claim(`${sceneKey}:${id}:${field}`);
    return (patch: LayerPatch) => {
      if (isLast()) change(id, patch, `${id}:${field}`);
    };
  };
  const remove = (id: string) => dispatch({ type: "edit", edit: removeLayer(id), select: null });
  const duplicate = (layer: CastLayer) => {
    if (full) return;
    const copyId = newLayerId(layer.type);
    dispatch({ type: "edit", edit: duplicateLayer(layer.id, copyId), select: copyId });
  };
  const addFile = async (asset: CastAsset) => {
    const size = await readMediaSize(asset);
    add(createMediaLayer(asset, size, { w: CAST_WIDTH, h: CAST_HEIGHT }));
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    // Nothing may change on a canvas nobody sees.
    if (!wide) return;
    const shortcut = shortcutOf(event);
    if (!shortcut) return;
    if (shortcut.type === "undo" || shortcut.type === "redo") dispatch(shortcut);
    else if (!selected) return;
    else if (shortcut.type === "deselect") dispatch({ type: "select", id: null });
    else if (shortcut.type === "duplicate") duplicate(selected);
    else if (selected.locked) return;
    else if (shortcut.type === "delete") remove(selected.id);
    else {
      const { x, y } = moveRect(selected, shortcut.dx, shortcut.dy).rect;
      change(selected.id, { x, y }, `nudge:${selected.id}`);
    }
    event.preventDefault();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  const game = data?.match ? shownCastGame(data.match.games) : null;
  const pickedLabel =
    preview.options.find((option) => String(option.id) === preview.value)?.label ??
    (preview.value === SAMPLE ? t("preview.sample") : undefined);
  const saved = state.saved.scenes[state.scene].layers.find((layer) => layer.id === selectedId);
  // The first two outweigh unsaved edits: saving would not simply bring them to the address.
  const addressDiffers =
    cast !== undefined && !onAir
      ? "style"
      : // An older revision is only news on its way: a save answers before the broadcast hears of it.
        (cast?.style_revision ?? 0) > revision
        ? "newer"
        : saved !== selected ||
            state.saved.colors !== document.colors ||
            state.saved.motion !== document.motion
          ? "unsaved"
          : null;
  const previewNote = preview.failed ? (
    <p role="status" className="text-caption text-warning">
      {t("preview.failed")}{" "}
      <Button variant="link" size="inline" onClick={preview.retry}>
        {t("preview.retry")}
      </Button>
    </p>
  ) : preview.lacking && selected?.type !== "banner" ? (
    <p role="status">{t("preview.lacking")}</p>
  ) : undefined;
  const intent: ConfirmIntent =
    confirming !== null && typeof confirming === "object"
      ? {
          title: t("leave.title"),
          description: t("leave.description"),
          confirmLabel: t("leave.confirm"),
          tone: "warning"
        }
      : {
          title: t(onAir ? "onAir.title" : "onAir.unknownTitle"),
          description: t(onAir ? "onAir.description" : "onAir.unknownDescription"),
          confirmLabel: t(onAir ? "onAir.confirm" : "save"),
          tone: "warning"
        };

  const leaving = confirming !== null && typeof confirming === "object" ? confirming : null;
  const recovery = confirming === "conflict" || confirming === "deleted" ? confirming : null;
  const dialogs = (
    <>
      <ConfirmDialog
        open={confirming === "onAir" || leaving !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        intent={intent}
        pending={save.isPending}
        onConfirm={() => {
          if (!leaving) return submit();
          dropDraft(workspaceId, style.id);
          router.push(leaving.leaveTo);
        }}
      />
      <RecoveryDialog
        recovery={recovery}
        name={style.name}
        loading={load.isPending}
        saving={saveAsNew.isPending}
        onClose={() => setConfirming(null)}
        onLoad={() => load.mutate()}
        onSaveAsNew={(name) =>
          saveAsNew.mutate(
            { name, document },
            // Only while the editor is open: nobody is pulled into a style after leaving.
            { onSuccess: (created) => router.push(`${STYLES_HREF}/${created.id}`) }
          )
        }
      />
    </>
  );

  // The edits live on in `state`: a window made wide again shows them as they were left.
  if (!wide) {
    return (
      <EditorDetour>
        <PageStateCard
          state="empty"
          headingLevel={1}
          title={style.name}
          description={t("needsComputer")}
        />
        {dialogs}
      </EditorDetour>
    );
  }

  return (
    // The whole window (`AdminLayoutClient` steps aside): the canvas takes what the columns leave.
    <div className="flex h-dvh flex-col">
      <header className="flex h-15 shrink-0 items-center gap-3 border-b border-border px-4">
        <Button asChild variant="ghost" size="icon">
          <Link href={STYLES_HREF} aria-label={t("back")} title={t("back")}>
            <ArrowLeft aria-hidden />
          </Link>
        </Button>
        <h1
          className="min-w-24 max-w-64 shrink-99 truncate font-display text-heading font-bold"
          title={style.name}
        >
          {style.name}
        </h1>
        {/* Ten scenes do not fit into 1100 pixels: the style's name gives way first, then they scroll. */}
        <div className="scroll-more min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <ToggleGroup
            value={state.scene}
            onValueChange={(next) => dispatch({ type: "scene", scene: next as CastSceneKey })}
            aria-label={t("scenes")}
            className="w-max whitespace-nowrap"
          >
            {CAST_SCENE_KEYS.map((key) => (
              <ToggleGroupItem key={key} value={key}>
                {tScenes(key)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <p role="status" className="whitespace-nowrap text-body text-[color:var(--aqt-fg-muted)]">
            {dirty ? t("dirty") : null}
          </p>
          <Button
            variant="outline"
            size="icon"
            aria-label={t("undo")}
            title={t("undo")}
            disabled={state.past.length === 0}
            onClick={() => dispatch({ type: "undo" })}
          >
            <Undo2 aria-hidden />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label={t("redo")}
            title={t("redo")}
            disabled={state.future.length === 0}
            onClick={() => dispatch({ type: "redo" })}
          >
            <Redo2 aria-hidden />
          </Button>
          <Button
            disabled={!dirty}
            loading={save.isPending}
            onClick={() => (mayBeOnAir ? setConfirming("onAir") : submit())}
          >
            {t("save")}
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside
          className="flex w-68 shrink-0 flex-col gap-5 border-r border-border p-4"
          data-cast-keys
        >
          <AddPanel
            workspaceId={workspaceId}
            assets={assets}
            full={full}
            onAddFile={(asset) => void addFile(asset)}
            onAddText={() =>
              add(createLayer("text", { id: newLayerId("text"), text: t("add.newText") }))
            }
            onAddData={(key) => add(createDataLayer(key, state.scene))}
          />
          <LayerList
            layers={scene.layers}
            assets={assets}
            selectedId={selectedId}
            palette={palette}
            titleOf={titleOf}
            onSelect={(id) => dispatch({ type: "select", id })}
            onReorder={(ids) => dispatch({ type: "edit", edit: reorderLayers(ids) })}
            onChange={(id, patch) => change(id, patch)}
          />
        </aside>

        <section
          className="flex min-w-0 flex-1 flex-col gap-3 p-4"
          aria-label={tScenes(state.scene)}
        >
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="w-72">
              <Combobox
                triggerAriaLabel={t("preview.title")}
                placeholder={t("preview.title")}
                label={pickedLabel ? t("preview.picked", { match: pickedLabel }) : undefined}
                searchPlaceholder={t("preview.search")}
                emptyMessage={t("preview.nothing")}
              >
                <CommandGroup>
                  {preview.options.map((option) => (
                    <CommandItem
                      key={option.id}
                      value={`${option.label} ${option.tournament} ${option.id}`}
                      onSelect={() => preview.pick(String(option.id))}
                    >
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      <ComboboxMeta className="max-w-32 truncate">
                        {option.id === preview.onAirId ? t("preview.onAirMeta") : option.tournament}
                      </ComboboxMeta>
                      <ComboboxCheck selected={String(option.id) === preview.value} />
                    </CommandItem>
                  ))}
                  <CommandItem value={t("preview.sample")} onSelect={() => preview.pick(SAMPLE)}>
                    <span className="min-w-0 flex-1 truncate">{t("preview.sample")}</span>
                    <ComboboxCheck selected={preview.value === SAMPLE} />
                  </CommandItem>
                </CommandGroup>
              </Combobox>
            </div>
            <SwitchField
              label={t("preview.longNames")}
              checked={longNames}
              onChange={setLongNames}
            />
            {state.scene === "match" ? (
              <SwitchField label={t("preview.hud")} checked={showHud} onChange={setShowHud} />
            ) : null}
            {phased ? (
              <ToggleGroup
                size="sm"
                value={phases[phased]}
                onValueChange={(next) =>
                  setPhases((current) => ({ ...current, [phased]: next as PreviewPhase }))
                }
                aria-label={t(`preview.phaseTitle.${phased}`)}
                className="whitespace-nowrap"
              >
                {PREVIEW_PHASES[phased].map((key) => (
                  <ToggleGroupItem key={key} value={key}>
                    {t(`preview.phase.${key}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            ) : null}
          </div>
          {data ? (
            <EditorCanvas
              document={document}
              scene={state.scene}
              assets={assets}
              data={data}
              mapUrl={game?.mapUrl ?? null}
              showHud={showHud && state.scene === "match"}
              selectedId={selectedId}
              onSelect={(id) => dispatch({ type: "select", id })}
              onPlace={(id, rect) => change(id, rect, `drag:${id}`)}
              onDragEnd={seal}
              note={previewNote}
            >
              <LayerAddress
                workspaceId={workspaceId}
                scene={state.scene}
                layer={selected}
                differs={addressDiffers}
              />
            </EditorCanvas>
          ) : (
            <>
              <Skeleton className="aspect-video w-full rounded-sm" />
              {previewNote}
            </>
          )}
        </section>

        <aside
          className="flex w-74 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border p-4"
          aria-label={t("props.title")}
          // Leaving a field or letting a swatch go ends the undo step, in the floating panels too.
          onBlur={seal}
          onPointerUp={seal}
        >
          {selected ? (
            <LayerProperties
              workspaceId={workspaceId}
              layer={selected}
              title={titleOf({ ...selected, name: null })}
              assets={assets}
              palette={palette}
              onChange={(patch, field) => changeField(selected.id, patch, field)}
              onLater={(field) => changeLater(selected.id, field)}
              onDuplicate={() => duplicate(selected)}
              onDelete={() => remove(selected.id)}
            />
          ) : (
            <>
              <SceneProperties
                title={tScenes(state.scene)}
                background={scene.background}
                backdrop={scene.backdrop}
                colors={document.colors}
                motion={document.motion}
                palette={palette}
                onBackground={(background) =>
                  dispatch({
                    type: "edit",
                    edit: (current) => ({ ...current, background }),
                    group: "background"
                  })
                }
                onBackdrop={(backdrop) =>
                  dispatch({ type: "edit", edit: (current) => ({ ...current, backdrop }), group: "backdrop" })
                }
                onColors={(colors, field) =>
                  dispatch({ type: "colors", colors, group: `colors:${field}` })
                }
                onMotion={(motion) => dispatch({ type: "motion", motion })}
              />
              <TransitionProperties
                workspaceId={workspaceId}
                logoUrl={workspace?.icon_url ?? null}
                document={document}
                assets={assets}
                shades={palette.event}
                onChange={changeTransition}
                onUpload={changeTransitionLater}
              />
            </>
          )}
        </aside>
      </div>

      {dialogs}
    </div>
  );
}
