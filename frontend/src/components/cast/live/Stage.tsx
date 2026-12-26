"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useQuery } from "@tanstack/react-query";

import type { CastSceneStyle } from "@/hooks/cast/useCastStyle";
import { useLessMotion } from "@/hooks/cast/useLessMotion";
import { enterScene } from "@/hooks/cast/useSceneEntrance";
import type { CastShades } from "@/lib/cast/palette";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { transitionTime, type SceneChange } from "@/lib/cast/scene-change";
import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import { DOORS_END, drawTransition, loadDoorPicture, stingerAsset, stingerMoments } from "@/lib/cast/stinger";

interface Run extends SceneChange {
  /** Milliseconds from its start: the scenes change places, the new one comes into sight, it is over. */
  change: number;
  reveal: number;
  end: number;
  /** The community's own transition; the platform draws one without it. */
  video: HTMLVideoElement | null;
}

type StageProps<Name extends string> = Readonly<{
  /** What the viewers see; `null` is nothing but the game. Another one comes in its place with the transition. */
  show: Name | null;
  style: CastSceneStyle;
  /** The event's, for the transition. */
  shades: CastShades;
  logoUrl: string | null;
  /** Draws a scene at its full size, and calls `there` once it has something to draw. */
  children: (name: Name, there: () => void) => ReactNode;
}>;

/**
 * One scene after another, as OBS shows them, in one page: the next scene gets
 * ready out of sight, the transition covers the one before it, stands shut
 * until the next can be seen, and opens. As wide as the box it is put in.
 */
export function Stage<Name extends string>({ show, style, shades, logoUrl, children }: StageProps<Name>) {
  const reduced = useLessMotion();
  const [on, setOn] = useState(show);
  /** Takes its place once the transition covers the screen; `undefined` while nothing does. */
  const [coming, setComing] = useState<Name | null | undefined>(undefined);
  /** The transition opens. What is asked for meanwhile waits for it to end. */
  const [opening, setOpening] = useState(false);
  if (!opening && show !== (coming === undefined ? on : coming)) setComing(show);

  const [scale, setScale] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const measure = () => setScale(box.current!.clientWidth / CAST_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const asset = stingerAsset(style);
  const picture = useQuery({
    queryKey: castQueryKeys.doorPicture(asset?.kind === "image" ? asset.url : null, logoUrl),
    queryFn: ({ signal }) => loadDoorPicture(asset?.kind === "image" ? asset : null, logoUrl, signal),
    enabled: asset?.kind !== "video",
    staleTime: Infinity,
    meta: { suppressErrorToast: true }
  }).data;

  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const run = useRef<Run | null>(null);
  /** When each scene on the stage could be seen. */
  const ready = useRef(new Map<Name, number>());

  const begin = useEffectEvent((): Run => {
    const film = video.current;
    // One that has not loaded is no transition, nor one that does not say when it ends: the platform's own comes instead.
    const plays =
      film !== null && film.readyState === HTMLMediaElement.HAVE_ENOUGH_DATA && Number.isFinite(film.duration);
    const { change, reveal } = stingerMoments(plays ? style : { ...style, assets: [] });
    return {
      startedAt: performance.now(),
      readyAt: null,
      change,
      reveal,
      // Never at the change itself: there the clock stands until the next scene is ready, and that is not the end.
      end: plays ? Math.max(film.duration * 1000, change + 1) : DOORS_END * 1000,
      video: plays ? film : null
    };
  });

  /** The transition `t` milliseconds in, or none of it. */
  const paint = useEffectEvent((t: number | null, { change, video: film }: Run) => {
    const context = canvas.current!.getContext("2d");
    canvas.current!.style.visibility = t === null || film ? "hidden" : "visible";
    if (film) {
      film.style.visibility = t === null ? "hidden" : "visible";
      // Stopped on the picture that covers the screen for as long as the clock stands.
      if (t === null || t === change) film.pause();
      else if (film.paused && !film.ended) film.play().catch(() => undefined);
      // Back at its first picture long before the next change, which has no time to wait for it.
      if (t === null) film.currentTime = 0;
    } else if (t !== null && context) {
      drawTransition(context, t / 1000, { theme: style.document.theme, shades, picture: picture ?? null });
    }
  });

  useEffect(() => {
    if (coming === undefined && !opening) return;
    const current = (run.current ??= begin());
    let request = 0;
    const tick = () => {
      cancelAnimationFrame(request);
      if (coming !== undefined) current.readyAt = coming === null ? current.startedAt : (ready.current.get(coming) ?? null);
      // Nobody watches a hidden page, and it draws no frames.
      const t = reduced || document.hidden ? Infinity : transitionTime(current, current.change, performance.now());
      if (coming !== undefined && t > current.change) {
        setOn(coming);
        setComing(undefined);
        setOpening(true);
      }
      if (t >= current.end) {
        paint(null, current);
        run.current = null;
        setOpening(false);
        return;
      }
      paint(t, current);
      request = requestAnimationFrame(tick);
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      cancelAnimationFrame(request);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [coming, opening, reduced]);

  const scene = useRef<HTMLDivElement>(null);
  const comeIn = useEffectEvent(() => {
    const current = run.current;
    if (current && scene.current && style.document.motion) enterScene(scene.current, current.reveal - current.change);
  });
  useLayoutEffect(() => {
    if (opening) comeIn();
  }, [opening]);

  const names = [...new Set([on, coming])].filter((name) => name !== null && name !== undefined);
  return (
    <div ref={box} style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <div
        style={{
          position: "absolute",
          width: CAST_WIDTH,
          height: CAST_HEIGHT,
          transform: `scale(${scale})`,
          transformOrigin: "0 0"
        }}
      >
        {names.map((name) => (
          <Place
            key={name}
            ref={name === on ? scene : null}
            hidden={name !== on}
            onReady={() => ready.current.set(name, performance.now())}
            onGone={() => ready.current.delete(name)}
          >
            {(there) => children(name, there)}
          </Place>
        ))}
        {asset?.kind === "video" ? (
          <video
            ref={video}
            src={asset.url}
            muted
            playsInline
            preload="auto"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", visibility: "hidden" }}
          />
        ) : null}
        <canvas
          ref={canvas}
          width={CAST_WIDTH}
          height={CAST_HEIGHT}
          style={{ position: "absolute", inset: 0, visibility: "hidden" }}
        />
      </div>
    </div>
  );
}

/** A scene's place on the stage: seen, or getting ready out of sight. */
function Place({
  ref,
  hidden,
  onReady,
  onGone,
  children
}: Readonly<{
  ref: Ref<HTMLDivElement>;
  hidden: boolean;
  onReady: () => void;
  onGone: () => void;
  children: (there: () => void) => ReactNode;
}>) {
  const [drawn, setDrawn] = useState(false);
  const tellReady = useEffectEvent(onReady);
  const tellGone = useEffectEvent(onGone);
  useEffect(() => {
    if (!drawn) return;
    let here = true;
    // Asked only after a layout: before it the browser does not know which fonts the scene needs.
    const timer = setTimeout(() => void document.fonts.ready.then(() => here && tellReady()), 50);
    return () => {
      here = false;
      clearTimeout(timer);
      tellGone();
    };
  }, [drawn]);
  return (
    <div ref={ref} style={{ position: "absolute", inset: 0, visibility: hidden ? "hidden" : undefined }}>
      {children(() => setDrawn(true))}
    </div>
  );
}
