import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import type { CastEntrant } from "@/hooks/cast/useCastData";
import { resolveCastColor } from "@/lib/cast/palette";
import { teamGrid } from "@/lib/cast/team-grid";
import type { CastTeamsLayer } from "@/types/cast.types";

import { FitText } from "./FitText";
import { LayerFrame } from "./LayerFrame";
import { FADE_IN, move, TICKER } from "./motion";
import { fontFamily, textStyle, useCastRender } from "./render-context";

/** Time to read a page of teams before the next one comes. */
const PAGE_MS = 10_000;
const NAME_FLOOR = 0.45;

/** Every team of the tournament with its players. */
export function TeamsLayer({ layer }: Readonly<{ layer: CastTeamsLayer }>) {
  const { data } = useCastRender();
  const teams = data?.teams ?? [];
  if (teams.length === 0) return null;
  if (layer.look === "ticker") return <Ticker layer={layer} teams={teams} />;
  // A tournament of single players: the team's name is the player's.
  const people = Math.max(...teams.map(({ players }) => players.length));
  return <Pages layer={layer} teams={teams} people={people > 1 ? people : 0} />;
}

interface CardProps {
  layer: CastTeamsLayer;
  team: CastEntrant;
  /** Players of the largest team; 0 when a team is one player. */
  people: number;
  w: number;
  h: number;
  /** Against the size the look was drawn for. */
  k: number;
  index: number;
}

/** The size one team was drawn for, and how small it may get before the teams are cut into pages. */
const LOOKS = {
  cards: {
    Card: NameAndRows,
    size: (people: number) => ({ w: 326, h: people > 0 ? 50 + people * 59 : 64 }),
    gapY: 1,
    least: 0.7,
    mostRows: Infinity
  },
  list: {
    Card: NameAndLine,
    size: (people: number) => ({ w: 860, h: people > 0 ? 178 : 140 }),
    gapY: 0,
    least: 0.72,
    mostRows: Infinity
  },
  flags: { Card: Flag, size: () => ({ w: 164, h: 1 }), gapY: 0, least: 0.66, mostRows: 1 }
} as const;

function Pages({ layer, teams, people }: Readonly<{ layer: CastTeamsLayer; teams: CastEntrant[]; people: number }>) {
  const { still, fades } = useCastRender();
  const { Card, size, gapY, least, mostRows } = LOOKS[layer.look as keyof typeof LOOKS];
  const card = size(people);
  const gap = { x: layer.gap, y: layer.gap * gapY };
  const { columns, rows, scale, perPage } = teamGrid(teams.length, layer, card, gap, least, mostRows);
  const pages = Math.ceil(teams.length / perPage);

  const [turns, setTurns] = useState(0);
  // Without motion too: the teams of the other pages are not there otherwise.
  useEffect(() => {
    if (still || pages < 2) return;
    const timer = setInterval(() => setTurns((turn) => turn + 1), PAGE_MS);
    return () => clearInterval(timer);
  }, [still, pages]);

  const page = turns % pages;
  const h = layer.look === "flags" ? layer.h : Math.min(card.h * scale, (layer.h - gap.y * (rows - 1)) / rows);
  // Cards take the whole width; a few flags hang in the middle.
  const across = (layer.w - gap.x * (columns - 1)) / columns;
  const w = layer.look === "flags" ? Math.min(across, card.w * scale) : across;
  const left = (layer.w - w * columns - gap.x * (columns - 1)) / 2;
  // A list reads down its columns, cards along their rows.
  const down = layer.look === "list";

  return (
    <LayerFrame layer={layer}>
      {teams.slice(page * perPage, (page + 1) * perPage).map((team, index) => {
        const column = down ? Math.floor(index / rows) : index % columns;
        const row = down ? index % rows : Math.floor(index / columns);
        return (
          <div
            key={`${turns}-${team.id}`}
            data-part="team"
            style={{
              position: "absolute",
              left: left + column * (w + gap.x),
              top: row * (h + gap.y),
              width: w,
              height: h,
              animation: turns > 0 && fades ? move(FADE_IN, 400, index * 35) : undefined
            }}
          >
            <Card layer={layer} team={team} people={people} w={w} h={h} k={scale} index={index} />
          </div>
        );
      })}
    </LayerFrame>
  );
}

/** The names of players are small: they are set in the site's own font, whatever the team's name wears. */
function usePlayerStyle(layer: CastTeamsLayer): CSSProperties {
  const { palette } = useCastRender();
  return { fontFamily: fontFamily("onest"), fontWeight: 600, color: resolveCastColor(layer.row_color, palette) };
}

/** A card: the team's name, and a strip for each player with the icon of his role. */
function NameAndRows({ layer, team, people, k }: Readonly<CardProps>) {
  const { palette } = useCastRender();
  const player = usePlayerStyle(layer);
  const strip = (key: number, text: string, icon: string | null): ReactNode => (
    <div
      key={key}
      style={{
        display: "flex",
        alignItems: "center",
        height: 54 * k,
        marginBottom: 5 * k,
        padding: `0 ${14 * k}px 0 ${16 * k}px`,
        boxSizing: "border-box",
        borderLeft: `${6 * k}px solid ${palette.event.fill}`,
        background: layer.row ? resolveCastColor(layer.row, palette) : undefined
      }}
    >
      <div style={{ flex: 1, minWidth: 0, height: "100%" }}>
        <FitText text={text} size={27 * k} style={player} floor={0.6} />
      </div>
      {icon ? (
        <div
          style={{
            flexShrink: 0,
            width: 26 * k,
            height: 26 * k,
            marginLeft: 10 * k,
            opacity: 0.6,
            background: player.color,
            WebkitMask: `url(${JSON.stringify(icon)}) center / contain no-repeat`
          }}
        />
      ) : null}
    </div>
  );
  if (people === 0) return strip(team.id, team.name, null);
  return (
    <>
      <div style={{ height: 50 * k, paddingBottom: 6 * k, boxSizing: "border-box" }}>
        <FitText
          text={team.name}
          size={layer.style.size * k}
          style={textStyle(layer.style, palette)}
          align={layer.style.align}
          floor={NAME_FLOOR}
        />
      </div>
      {team.players.map(({ id, name, roleIconUrl }) => strip(id, name, roleIconUrl))}
    </>
  );
}

/** A line of a poster: the team as large as it goes, its players in one line under it. */
function NameAndLine({ layer, team, people, h, k }: Readonly<CardProps>) {
  const { palette } = useCastRender();
  const player = usePlayerStyle(layer);
  const rule = layer.row ? 8 * k : 0;
  const line = people > 0 ? 38 * k : 0;
  return (
    <div
      style={{
        height: "100%",
        boxSizing: "border-box",
        borderTop: rule ? `${rule}px solid ${resolveCastColor(layer.row!, palette)}` : undefined
      }}
    >
      <div style={{ height: h - rule - line - 12 * k, paddingTop: 6 * k, boxSizing: "border-box" }}>
        <FitText
          text={team.name}
          size={layer.style.size * k}
          style={textStyle(layer.style, palette)}
          align={layer.style.align}
          floor={NAME_FLOOR}
        />
      </div>
      {line > 0 ? (
        <div style={{ height: line }}>
          <FitText
            text={team.players.map(({ name }) => name).join("   ")}
            size={25 * k}
            style={player}
            align={layer.style.align}
            floor={0.7}
          />
        </div>
      ) : null}
    </div>
  );
}

/** A flag from the ceiling: the team's name up along it, the players at its end. */
function Flag({ layer, team, people, w, h, k, index }: Readonly<CardProps>) {
  const { palette } = useCastRender();
  const player = usePlayerStyle(layer);
  // Every other one hangs a little higher, and behind.
  const back = index % 2 === 1;
  const height = back ? h * 0.95 : h;
  const cut = w * 0.38;
  const list = people * 34 * k;
  const length = height - cut - list - 58 * k;
  const fill = layer.row ? resolveCastColor(layer.row, palette) : "transparent";
  return (
    <div
      style={{
        position: "absolute",
        inset: `0 0 ${h - height}px 0`,
        clipPath: `polygon(0 0, 100% 0, 100% 100%, 50% calc(100% - ${cut}px), 0 100%)`
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: `linear-gradient(100deg, rgba(255, 255, 255, 0.14), transparent 22% 78%, rgba(0, 0, 0, 0.26)), linear-gradient(${palette.event.dark}, ${fill} 46%)`,
          filter: back ? "brightness(0.74)" : undefined
        }}
      />
      {/* Turned a quarter: its left end is the lower one. */}
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 24 * k + length,
          width: length,
          height: w,
          transform: "rotate(-90deg)",
          transformOrigin: "0 0"
        }}
      >
        <FitText
          text={team.name}
          size={layer.style.size * k}
          style={textStyle({ ...layer.style, align: "left" }, palette)}
          floor={0.3}
        />
      </div>
      <div style={{ position: "absolute", left: 0, right: 0, top: 44 * k + length }}>
        {team.players.length > 1
          ? team.players.map(({ id, name }) => (
              <div key={id} style={{ height: 34 * k, margin: `0 ${8 * k}px` }}>
                <FitText text={name} size={24 * k} style={player} align="center" floor={0.55} />
              </div>
            ))
          : null}
      </div>
    </div>
  );
}

/** How wide a letter of a heavy condensed font is, and the room between two names, against their size. */
const LETTER = 0.44;
const BETWEEN = 0.9;
const PIXELS_A_SECOND = 110;

/** The names alone, running through the layer for as long as the scene is on. */
function Ticker({ layer, teams }: Readonly<{ layer: CastTeamsLayer; teams: CastEntrant[] }>) {
  const { palette, fades } = useCastRender();
  const { size } = layer.style;
  const round = teams.reduce((sum, { name }) => sum + (name.length * LETTER + BETWEEN) * size, 0);
  // Two halves, each wider than the layer: when the first has run out the second stands where it began.
  // Half as much again: the width is a guess, and names of narrow letters are shorter than that.
  const times = Math.ceil((1.5 * layer.w) / round);
  const half = Array.from({ length: times }, () => teams).flat();
  return (
    <LayerFrame layer={{ ...layer, box: { ...layer.box, lean: "none" } }}>
      <div style={{ height: "100%", overflow: "hidden" }}>
        <div
          style={{
            ...textStyle({ ...layer.style, align: "left", lean: false }, palette),
            display: "flex",
            width: "max-content",
            height: "100%",
            alignItems: "center",
            fontSize: size,
            lineHeight: 1,
            whiteSpace: "pre",
            animation: fades ? `${TICKER} ${(round * times) / PIXELS_A_SECOND}s linear infinite` : undefined
          }}
        >
          {[...half, ...half].map((team, index) => (
            <span key={`${index}-${team.id}`} style={{ paddingRight: `${BETWEEN}em` }}>
              {team.name}
            </span>
          ))}
        </div>
      </div>
    </LayerFrame>
  );
}
