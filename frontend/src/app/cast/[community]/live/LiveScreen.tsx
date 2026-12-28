"use client";

import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { CastSceneView } from "@/components/cast/CastSceneView";
import { ExampleScene, useExampleScene } from "@/components/cast/live/Example";
import { Stage } from "@/components/cast/live/Stage";
import { workspaceQuery } from "@/hooks/cast/reads";
import { useCastState, type ReceivedCastState } from "@/hooks/cast/useCastState";
import { useCastStyle } from "@/hooks/cast/useCastStyle";
import { useCommunityColor } from "@/hooks/cast/useCommunityColor";
import { useScenePicture } from "@/hooks/cast/useScenePicture";
import { isObsOutputOn, OBS_OUTPUT_STARTS, reportObs, saveObsReplay } from "@/lib/cast/obs";
import { castPalette } from "@/lib/cast/palette";
import { isOldScene } from "@/lib/cast/scene-change";
import castService from "@/services/cast.service";
import { realtimeClient } from "@/services/realtime.service";
import type { CastSceneKey } from "@/types/cast.types";

export function LiveScreen({ workspaceId }: Readonly<{ workspaceId: number }>) {
  useEffect(() => {
    realtimeClient.keepAliveWhenHidden();
    return window.obsstudio
      ? reportObs(window.obsstudio, workspaceId, (report) => castService.reportObs(workspaceId, report), true)
      : undefined;
  }, [workspaceId]);
  const state = useCastState(workspaceId, {
    onReplay: () => {
      if (window.obsstudio) saveObsReplay(window.obsstudio);
    }
  });
  if (!state.data) return null;
  return <Broadcast state={state.data} />;
}

function Broadcast({ state }: Readonly<{ state: ReceivedCastState }>) {
  const workspace = useQuery(workspaceQuery(state.workspace_id)).data;
  const { color } = useCommunityColor(
    workspace?.branding_enabled ? workspace.brand_primary : null,
    workspace?.icon_url ?? null
  );
  const style = useCastStyle(state);
  const shades = useMemo(
    () => style && castPalette(style.document.colors, { a: null, b: null, event: color }).event,
    [style, color]
  );

  // What the last broadcast ended with is not what this one starts with.
  const [past] = useState(() => (isOldScene(state) ? state.scene_command : null));
  const scene = state.scene_command === past ? null : state.scene;
  const isFirst = useFirstTime(state.workspace_id, scene === null);
  const example = useExampleScene(isFirst);

  if (!style || !shades) return null;
  const look = { style, shades, logoUrl: workspace?.icon_url ?? null };
  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <Stage show={scene} {...look}>
        {(shown, there) => <OnAirScene state={state} scene={shown} onThere={there} />}
      </Stage>
      {/* On a stage of its own, which goes with it at once: a transition would keep it for the first viewers. */}
      {isFirst ? (
        <Stage show={example} {...look}>
          {(shown, there) => (
            <ExampleScene workspace={workspace ?? null} style={style} scene={shown} onThere={there} />
          )}
        </Stage>
      ) : null}
    </div>
  );
}

function OnAirScene({
  state,
  scene,
  onThere
}: Readonly<{ state: ReceivedCastState; scene: CastSceneKey; onThere: () => void }>) {
  // On its way off the screen it stays as it was: the match the next scene is about must not flash in it.
  const [own, setOwn] = useState(state);
  if (state.scene === scene && state !== own) setOwn(state);
  const picture = useScenePicture(own, scene);
  const known = picture !== undefined;
  const tell = useEffectEvent(onThere);
  useEffect(() => {
    if (known) tell();
  }, [known]);
  if (!picture) return null;
  const { document, assets } = picture.style;
  return (
    <CastSceneView scene={picture.scene} document={document} assets={assets} data={picture.data} plate={picture.plate} />
  );
}

/**
 * Whether this OBS sees the layer for the first time: then it shows an example,
 * and whoever put it there sees that it works. Until there is a scene to show,
 * and never while OBS streams or records.
 */
function useFirstTime(workspaceId: number, idle: boolean): boolean {
  const [isFirst, setIsFirst] = useState(false);
  if (isFirst && !idle) setIsFirst(false);
  useEffect(() => {
    const seen = `owt-cast-seen-${workspaceId}`;
    if (!window.obsstudio || localStorage.getItem(seen) !== null) return;
    let over = false;
    const end = () => {
      over = true;
      setIsFirst(false);
    };
    void isObsOutputOn(window.obsstudio).then((on) => {
      if (on || over) return;
      localStorage.setItem(seen, "1");
      setIsFirst(true);
    });
    for (const event of OBS_OUTPUT_STARTS) window.addEventListener(event, end);
    return () => {
      end();
      for (const event of OBS_OUTPUT_STARTS) window.removeEventListener(event, end);
    };
  }, [workspaceId]);
  return isFirst;
}
