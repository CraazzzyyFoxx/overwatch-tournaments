"use client";

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode
} from "react";
import { useTranslations } from "next-intl";

import { CastSceneView } from "@/components/cast/CastSceneView";
import Image from "@/components/ui/image";
import type { CastPlate } from "@/hooks/cast/useCastBanner";
import type { CastData } from "@/hooks/cast/useCastData";
import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import { cn } from "@/lib/utils";
import type { CastAsset, CastSceneKey, CastStyleDocument } from "@/types/cast.types";
import {
  HANDLES,
  contains,
  hitTest,
  moveRect,
  resizeRect,
  snapLines,
  type Guide,
  type Handle,
  type Rect
} from "./geometry";
import { ADDRESS_PX } from "./LayerAddress";

/** How near an edge has to come to stick, in pixels of the screen. */
const SNAP_PX = 6;
const GAP_PX = 12;
/** What stands under the canvas: a line of notes and the layer's address, each after a gap. */
const BELOW_PX = GAP_PX + 20 + GAP_PX + ADDRESS_PX;
/** Less than this is a click with an unsteady hand. */
const DRAG_PX = 3;

/** Where Overwatch draws the player cards and the score of a map, in canvas pixels. */
const GAME_HUD: Rect[] = [
  ...[44, 1316].flatMap((left) =>
    [0, 1, 2, 3, 4].map((card) => ({ x: left + card * 113, y: 128, w: 107, h: 76 }))
  ),
  { x: 744, y: 128, w: 150, h: 60 },
  { x: 900, y: 128, w: 120, h: 60 },
  { x: 1026, y: 128, w: 150, h: 60 }
];

const HANDLE_PLACE: Record<Handle, string> = {
  nw: "left-0 top-0 cursor-nwse-resize",
  n: "left-1/2 top-0 cursor-ns-resize",
  ne: "left-full top-0 cursor-nesw-resize",
  e: "left-full top-1/2 cursor-ew-resize",
  se: "left-full top-full cursor-nwse-resize",
  s: "left-1/2 top-full cursor-ns-resize",
  sw: "left-0 top-full cursor-nesw-resize",
  w: "left-0 top-1/2 cursor-ew-resize"
};

interface Drag {
  /** The finger or mouse that holds the layer; the others are ignored meanwhile. */
  pointerId: number;
  id: string;
  handle: Handle | null;
  start: Rect;
  from: { x: number; y: number };
  moved: boolean;
  /** What a click without a drag selects. */
  clicked: string | null;
  lines: ReturnType<typeof snapLines>;
}

/**
 * The real scene, scaled to fit, under a layer that takes the mouse. The parent
 * owns the document; this only turns gestures into new places.
 */
export function EditorCanvas({
  document,
  scene: sceneKey,
  assets,
  data,
  mapUrl,
  showHud,
  selectedId,
  onSelect,
  onPlace,
  onDragEnd,
  note,
  children
}: Readonly<{
  document: CastStyleDocument;
  scene: CastSceneKey;
  assets: CastAsset[];
  data: CastData;
  /** Lies under a see-through scene, where the game would be. */
  mapUrl: string | null;
  showHud: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onPlace: (id: string, rect: Rect) => void;
  onDragEnd: () => void;
  /** Said under the canvas instead of what the grey blocks are. */
  note?: ReactNode;
  /** Stands under the canvas, as wide as it is and `ADDRESS_PX` high. */
  children?: ReactNode;
}>) {
  const t = useTranslations("cast.editor");
  const frameRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [scale, setScale] = useState(0);
  const [guides, setGuides] = useState<Guide[]>([]);

  const scene = document.scenes[sceneKey];
  const selected = scene.layers.find((layer) => layer.id === selectedId);
  const showPlate = selected?.type === "banner";
  const team = data.match?.teams.a;
  // On air the plate is there for a few seconds; here for as long as somebody works on it.
  const plate = useMemo(
    (): CastPlate | null =>
      showPlate
        ? {
            id: 0,
            title: t("plate.title", { team: team?.name ?? t("plate.team") }),
            detail: t("plate.detail"),
            teamId: team?.teamId ?? null,
            heroUrl: team?.captainHeroUrl ?? null,
            until: Infinity
          }
        : null,
    [showPlate, team, t]
  );

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setScale(Math.max(0, Math.min(width / CAST_WIDTH, (height - BELOW_PX) / CAST_HEIGHT)));
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const point = (event: PointerEvent) => {
    const box = stageRef.current!.getBoundingClientRect();
    return { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale };
  };

  const begin = (event: PointerEvent, handle: Handle | null) => {
    if (event.button !== 0 || dragRef.current) return;
    const from = point(event);
    // An empty plate lies unseen over other layers: it is picked in the list, not hit by accident.
    const seen = scene.layers.filter((layer) => layer.type !== "banner" || layer === selected);
    const top = hitTest(seen, from.x, from.y);
    // A layer picked in the list is dragged even from under another one; a plain click still takes the top one.
    const held =
      selected && !selected.locked && (handle || contains(selected, from.x, from.y))
        ? selected
        : top;
    if (!held) {
      onSelect(null);
      return;
    }
    if (held !== selected) onSelect(held.id);
    dragRef.current = {
      pointerId: event.pointerId,
      id: held.id,
      handle,
      start: { x: held.x, y: held.y, w: held.w, h: held.h },
      from,
      moved: false,
      clicked: handle ? held.id : (top?.id ?? held.id),
      lines: snapLines(scene.layers.filter((layer) => layer.id !== held.id && !layer.hidden))
    };
    stageRef.current!.setPointerCapture(event.pointerId);
  };

  const move = (event: PointerEvent) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    const to = point(event);
    const dx = to.x - drag.from.x;
    const dy = to.y - drag.from.y;
    if (!drag.moved && Math.hypot(dx, dy) * scale < DRAG_PX) return;
    drag.moved = true;
    const snap = event.altKey ? undefined : { lines: drag.lines, within: SNAP_PX / scale };
    const next = drag.handle
      ? resizeRect(drag.start, drag.handle, dx, dy, { keepRatio: event.shiftKey, snap })
      : moveRect(drag.start, dx, dy, snap);
    setGuides(next.guides);
    onPlace(drag.id, next.rect);
  };

  const end = (event: PointerEvent) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setGuides([]);
    if (drag.moved) onDragEnd();
    else if (drag.clicked !== selectedId) onSelect(drag.clicked);
  };

  return (
    // A layer may reach far past the canvas; its frame is cut there, but handles on the very edge stay whole.
    <div ref={frameRef} className="min-h-0 flex-1 overflow-clip [overflow-clip-margin:0.75rem]">
      <div className="mx-auto flex flex-col gap-3" style={{ width: CAST_WIDTH * scale }}>
        <div
          ref={stageRef}
          // The keyboard's place on the canvas: arrows move the selected layer from here.
          tabIndex={0}
          role="application"
          aria-label={t("canvas.label")}
          data-cast-keys
          className="relative shrink-0 touch-none select-none rounded-sm bg-[color:var(--aqt-card-2)] ring-1 ring-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          style={{ width: CAST_WIDTH * scale, height: CAST_HEIGHT * scale }}
          onPointerDown={(event) => begin(event, null)}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
        >
          <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-sm">
            {mapUrl && scene.background === null ? (
              <Image src={mapUrl} alt="" fill sizes="70vw" className="object-cover" />
            ) : null}
            <div
              className="absolute left-0 top-0 origin-top-left"
              style={{ width: CAST_WIDTH, height: CAST_HEIGHT, transform: `scale(${scale})` }}
            >
              {showHud
                ? GAME_HUD.map((box) => (
                    <div
                      key={box.x}
                      className="absolute bg-background/50 after:absolute after:inset-x-2 after:bottom-2 after:h-1.5 after:bg-foreground/40"
                      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
                    />
                  ))
                : null}
              <CastSceneView
                scene={scene}
                document={document}
                assets={assets}
                data={data}
                plate={plate}
                still
              />
            </div>
          </div>
          {guides.map(({ axis, at }) => (
            <div
              key={`${axis}${at}`}
              className={cn(
                "pointer-events-none absolute bg-[color:var(--aqt-rose)]",
                axis === "x" ? "inset-y-0 w-px" : "inset-x-0 h-px"
              )}
              style={axis === "x" ? { left: at * scale } : { top: at * scale }}
            />
          ))}
          {selected ? (
            <div
              data-cast-selection
              className={cn(
                "pointer-events-none absolute outline-2 outline-foreground ring-4 ring-background/45",
                selected.hidden || selected.locked ? "outline-dashed" : "outline-solid"
              )}
              style={{
                left: selected.x * scale,
                top: selected.y * scale,
                width: selected.w * scale,
                height: selected.h * scale
              }}
            >
              {selected.locked
                ? null
                : HANDLES.map((handle) => (
                    <div
                      key={handle}
                      data-handle={handle}
                      className={cn(
                        "pointer-events-auto absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-xs border-2 border-primary bg-foreground",
                        // The mark is small, the place to grab it is not.
                        "after:absolute after:-inset-1.5",
                        HANDLE_PLACE[handle]
                      )}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        begin(event, handle);
                      }}
                    />
                  ))}
            </div>
          ) : null}
        </div>
        <div className="flex justify-between gap-4 text-caption text-[color:var(--aqt-fg-muted)]">
          <div>{note ?? (showPlate ? t("plate.note") : showHud ? t("canvas.hudNote") : null)}</div>
          <p className="aqt-tnum shrink-0">
            {t("canvas.size", {
              width: String(CAST_WIDTH),
              height: String(CAST_HEIGHT),
              scale: Math.round(scale * 100)
            })}
          </p>
        </div>
        {children}
      </div>
    </div>
  );
}
