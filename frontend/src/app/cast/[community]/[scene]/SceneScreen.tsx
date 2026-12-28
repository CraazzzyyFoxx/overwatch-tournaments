"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { CastSceneView } from "@/components/cast/CastSceneView";
import type { CastPlate } from "@/hooks/cast/useCastBanner";
import type { CastData } from "@/hooks/cast/useCastData";
import { useCastState, type ReceivedCastState } from "@/hooks/cast/useCastState";
import type { CastSceneStyle } from "@/hooks/cast/useCastStyle";
import { useSceneEntrance } from "@/hooks/cast/useSceneEntrance";
import { useScenePicture } from "@/hooks/cast/useScenePicture";
import { smallestBracketBox } from "@/lib/cast/bracket-window";
import { placeCastLayer, type CastPageQuery, type Size } from "@/lib/cast/layer-page";
import { reportObs, saveObsReplay, switchObsScene } from "@/lib/cast/obs";
import { CAST_WIDTH } from "@/lib/cast/scenes";
import castService from "@/services/cast.service";
import { realtimeClient } from "@/services/realtime.service";
import type { CastLayer, CastSceneKey } from "@/types/cast.types";

type SceneProps = Readonly<{ scene: CastSceneKey } & CastPageQuery>;

export function SceneScreen({ workspaceId, ...view }: Readonly<{ workspaceId: number }> & SceneProps) {
  // A layer by itself lies in somebody's own scene, or on another site: it neither speaks for OBS nor switches it.
  const isScene = view.layer === null;
  useEffect(() => {
    realtimeClient.keepAliveWhenHidden();
    return isScene && window.obsstudio
      ? reportObs(window.obsstudio, workspaceId, (report) => castService.reportObs(workspaceId, report))
      : undefined;
  }, [workspaceId, isScene]);

  const state = useCastState(workspaceId, {
    onCommand: ({ scene: wanted, scene_at }) => {
      if (isScene && window.obsstudio && wanted && scene_at) {
        void switchObsScene(window.obsstudio, workspaceId, wanted, Date.parse(scene_at));
      }
    },
    onReplay: () => {
      if (isScene && window.obsstudio) saveObsReplay(window.obsstudio);
    }
  });
  if (!state.data) return null;
  return <Picture state={state.data} {...view} />;
}

function Picture({ state, scene, ...query }: Readonly<{ state: ReceivedCastState }> & SceneProps) {
  const picture = useScenePicture(state, scene, query);
  if (!picture) return null;
  const { layer, style, data, plate } = picture;
  if (layer) {
    return <SingleLayer layer={layer} style={style} data={data} plate={plate} scrolls={query.tournamentId !== null} />;
  }
  return <WholeScene scene={picture.scene} document={style.document} assets={style.assets} data={data} plate={plate} />;
}

function WholeScene(props: Readonly<Omit<Parameters<typeof CastSceneView>[0], "size">>) {
  const scale = useWindowWidth() / CAST_WIDTH;
  const scene = useRef<HTMLDivElement>(null);
  useSceneEntrance(scene, props);
  return (
    <div
      ref={scene}
      style={{ position: "fixed", top: 0, left: 0, transform: `scale(${scale})`, transformOrigin: "0 0" }}
    >
      <CastSceneView {...props} />
    </div>
  );
}

/** `scrolls`: a picture on somebody's page may be larger than its frame; in OBS there is nobody to scroll it. */
function SingleLayer({
  layer,
  style,
  data,
  plate,
  scrolls
}: Readonly<{
  layer: CastLayer;
  style: CastSceneStyle;
  data: CastData;
  plate: CastPlate | null;
  scrolls: boolean;
}>) {
  const [frame, setFrame] = useState<Size>({ w: 0, h: 0 });
  // Without the scrollbars, which take their place only once the picture is there.
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const read = () => {
      const { clientWidth: w, clientHeight: h } = element;
      setFrame((known) => (known.w === w && known.h === h ? known : { w, h }));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { bracket } = data;
  const floor = useMemo(
    () => (scrolls && layer.type === "bracket" && bracket ? smallestBracketBox(bracket, layer) : null),
    [scrolls, layer, bracket]
  );
  const placed = useMemo(
    () => (frame.w > 0 && frame.h > 0 ? placeCastLayer(layer, frame, floor) : null),
    [layer, frame, floor]
  );
  return (
    <div
      ref={measure}
      style={{
        position: "fixed",
        inset: 0,
        overflowX: floor && floor.w > frame.w ? "auto" : "hidden",
        overflowY: floor && floor.h > frame.h ? "auto" : "hidden"
      }}
    >
      {placed ? (
        <div style={{ transform: `scale(${placed.scale})`, transformOrigin: "0 0" }}>
          <CastSceneView
            scene={{ background: null, backdrop: null, layers: [placed.layer] }}
            size={placed.canvas}
            document={style.document}
            assets={style.assets}
            data={data}
            plate={plate}
          />
        </div>
      ) : null}
    </div>
  );
}

function onResize(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}
const useWindowWidth = () =>
  useSyncExternalStore(
    onResize,
    () => window.innerWidth,
    () => CAST_WIDTH
  );
