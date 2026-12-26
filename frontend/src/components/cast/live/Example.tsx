"use client";

import { useEffect, useEffectEvent, useMemo, useState } from "react";

import { CastSceneView } from "@/components/cast/CastSceneView";
import { useSampleCastData } from "@/hooks/cast/useCastData";
import type { CastSceneStyle } from "@/hooks/cast/useCastStyle";
import { castPalette } from "@/lib/cast/palette";
import { shownCastGame } from "@/lib/cast/series";
import { themeDocument } from "@/lib/cast/template";
import type { CastSceneKey, CastThemeKey } from "@/types/cast.types";
import type { Workspace } from "@/types/workspace.types";

import { Stage } from "./Stage";

/** The scenes in the order a broadcast shows them; the draft is an evening of its own. */
const ORDER = ["soon", "casters", "teams", "rosters", "match", "bans", "result", "bracket"] as const;
const SCENE_MS = 6000;
/** Long enough to be noticed in OBS, and then the layer is out of the way. */
const ROUNDS = 2;

/** The scene an example is at while it runs; `null` once it is over. */
export function useExampleScene(running: boolean, forever = false): CastSceneKey | null {
  const [step, setStep] = useState(0);
  const plays = running && (forever || step < ORDER.length * ROUNDS);
  useEffect(() => {
    if (!plays) return;
    const timer = setInterval(() => setStep((current) => current + 1), SCENE_MS);
    return () => clearInterval(timer);
  }, [plays]);
  return plays ? ORDER[step % ORDER.length] : null;
}

/** One scene of the example: made-up teams, the community's own colour and logo. */
export function ExampleScene({
  workspace,
  style: { document, assets },
  scene,
  game = false,
  onThere
}: Readonly<{
  workspace: Workspace | null;
  style: CastSceneStyle;
  scene: CastSceneKey;
  /** A map stands in for the game where there is none behind the page. */
  game?: boolean;
  onThere: () => void;
}>) {
  const { data } = useSampleCastData(workspace);
  const loaded = data !== null;
  const tell = useEffectEvent(onThere);
  useEffect(() => {
    if (loaded) tell();
  }, [loaded]);
  if (!data) return null;
  const layout = document.scenes[scene];
  const map = game && layout.background === null && data.match ? shownCastGame(data.match.games)?.mapUrl : null;
  return (
    <>
      {map ? (
        <div
          style={{ position: "absolute", inset: 0, background: `center / cover no-repeat url(${JSON.stringify(map)})` }}
        />
      ) : null}
      <CastSceneView scene={layout} document={document} assets={assets} data={data} />
    </>
  );
}

/** A broadcast in this theme, scene after scene with its transitions, in a box of any width. Decorative. */
export function ThemeExample({
  workspace,
  color,
  theme
}: Readonly<{ workspace: Workspace; color: string | null; theme: CastThemeKey | null }>) {
  const style = useMemo((): CastSceneStyle => ({ document: themeDocument(theme), assets: [] }), [theme]);
  const shades = useMemo(
    () => castPalette(style.document.colors, { a: null, b: null, event: color }).event,
    [style, color]
  );
  const show = useExampleScene(true, true);
  return (
    <div aria-hidden inert className="absolute inset-0">
      <Stage show={show} style={style} shades={shades} logoUrl={workspace.icon_url}>
        {(scene, there) => <ExampleScene workspace={workspace} style={style} scene={scene} game onThere={there} />}
      </Stage>
    </div>
  );
}
