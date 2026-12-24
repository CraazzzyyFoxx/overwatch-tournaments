import { useMemo, type CSSProperties } from "react";
import { useTranslations } from "next-intl";

import type { CastBracketData, CastTableRow } from "@/hooks/cast/useCastData";
import { tableView, TABLE_HEAD, TABLE_ROW, type TableColumn } from "@/lib/cast/table";
import { useFormatter } from "@/lib/datetime/client";
import type { CastBracketLayer, CastSide } from "@/types/cast.types";

import { bracketLook, type BracketLook } from "./bracket-look";
import { FitText } from "./FitText";
import { Picture } from "./Picture";
import { textStyle, useCastRender } from "./render-context";

/** Shares of a row's pitch. */
const PLACE = 0.95;
const RECORD = 1.75;
const POINTS = 1.35;

/** The tables of a stage without a bracket. A row wears what a match card would. */
export function StandingsTable({
  layer,
  bracket: { groups, teams }
}: Readonly<{ layer: CastBracketLayer; bracket: CastBracketData }>) {
  const { palette, assets } = useCastRender();
  const view = useMemo(
    () => tableView(groups, teams, { w: layer.w, h: layer.h }, layer.style.size),
    [groups, teams, layer.w, layer.h, layer.style.size]
  );
  const look = useMemo(() => bracketLook(layer, palette, assets), [layer, palette, assets]);
  const text = useMemo(() => textStyle({ ...layer.style, align: "left" }, palette), [layer.style, palette]);
  if (!view) return null;
  const { pitch, nameSize } = view;

  return view.columns.map((column) => (
    <div
      key={`${column.groupId}-${column.x}`}
      style={{ position: "absolute", left: column.x, top: column.y, width: column.w }}
    >
      <Captions column={column} pitch={pitch} size={nameSize} text={{ ...text, color: look.roundsInk }} rounds={look.rounds} />
      {column.rows.map((row, index) => (
        <Row
          key={row.teamId}
          row={row}
          side={row.teamId === teams.a ? "a" : row.teamId === teams.b ? "b" : null}
          top={(TABLE_HEAD + index) * pitch}
          pitch={pitch}
          size={nameSize}
          look={look}
          text={text}
        />
      ))}
    </div>
  ));
}

function Captions({
  column,
  pitch,
  size,
  text,
  rounds
}: Readonly<{ column: TableColumn; pitch: number; size: number; text: CSSProperties; rounds: string | null }>) {
  const t = useTranslations("cast.render.table");
  const caption = { ...text, fontWeight: 600, opacity: 0.6 };
  const chip = rounds !== null && rounds !== "transparent";
  return (
    <div style={{ display: "flex", height: TABLE_HEAD * pitch, paddingRight: 0.3 * pitch }}>
      <div style={{ flex: 1, minWidth: 0, padding: `${0.12 * pitch}px 0` }}>
        {column.name && rounds !== null ? (
          <div
            data-part="round"
            style={{
              height: "100%",
              ...(chip
                ? { width: "fit-content", maxWidth: "100%", padding: `0 ${0.3 * pitch}px`, borderRadius: pitch, background: rounds }
                : null)
            }}
          >
            <FitText text={column.name} size={size * 0.86} style={{ ...text, fontWeight: 700 }} />
          </div>
        ) : null}
      </div>
      <div style={{ width: RECORD * pitch }}>
        <FitText text={t("record")} size={size * 0.76} style={caption} align="right" />
      </div>
      <div style={{ width: POINTS * pitch }}>
        <FitText text={t("points")} size={size * 0.76} style={caption} align="right" />
      </div>
    </div>
  );
}

function Row({
  row,
  side,
  top,
  pitch,
  size,
  look,
  text
}: Readonly<{
  row: CastTableRow;
  side: CastSide | null;
  top: number;
  pitch: number;
  size: number;
  look: BracketLook;
  text: CSSProperties;
}>) {
  const format = useFormatter();
  const height = TABLE_ROW * pitch;
  const live =
    side &&
    (look.liveImage
      ? { background: `${look.liveImage} center / cover, ${look.card}`, ink: look.liveInk }
      : { background: look.sides[side].fill, ink: look.sides[side].ink });
  // A row has no frame of its own, so it stands out from a dark scene by being a little lighter than a match card.
  const lift = look.card === "transparent" ? "" : "linear-gradient(rgb(255 255 255 / 0.04) 0 0), ";
  const base: CSSProperties = { ...text, color: live?.ink ?? look.ink, fontVariantNumeric: "tabular-nums" };
  const strong: CSSProperties = { ...base, fontWeight: 800 };
  return (
    <div
      data-part="row"
      data-side={side ?? undefined}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top,
        height,
        display: "flex",
        overflow: "hidden",
        borderRadius: 0.09 * height,
        background: live?.background ?? `${lift}${look.cardImage} center / cover, ${look.card}`
      }}
    >
      <div style={{ flexShrink: 0, width: PLACE * pitch, padding: "0 4px" }}>
        <FitText
          text={String(row.position)}
          size={size}
          style={live ? strong : { ...base, fontWeight: 700, opacity: 0.55 }}
          align="center"
        />
      </div>
      <div style={{ position: "relative", flexShrink: 0, width: height, height }}>
        <Picture src={row.pictureUrl} position="50% 15%" />
      </div>
      <div data-part="name" style={{ flex: 1, minWidth: 0, margin: `0 ${0.25 * pitch}px` }}>
        <FitText text={row.name} size={size} style={live ? { ...base, fontWeight: 700 } : base} floor={0.6} />
      </div>
      <div style={{ flexShrink: 0, width: RECORD * pitch }}>
        <FitText
          text={row.record}
          size={size * 0.86}
          style={live ? base : { ...base, opacity: 0.7 }}
          align="right"
        />
      </div>
      <div
        data-part="score"
        style={{
          flexShrink: 0,
          width: (POINTS + 0.3) * pitch,
          padding: `0 ${0.3 * pitch}px`,
          background: live ? undefined : look.score.fill
        }}
      >
        <FitText text={format.number(row.points)} size={size * 1.05} style={live ? strong : { ...strong, color: look.score.ink }} align="right" />
      </div>
    </div>
  );
}
