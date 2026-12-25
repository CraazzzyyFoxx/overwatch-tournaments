import type { CastHero } from "@/lib/cast/series";

import { DROP, move, useEntrance, WIPE } from "./motion";
import { Picture } from "./Picture";
import { LEAN, leanPath } from "./render-context";

/** A portrait wider than this against its height shows more shoulders than face. */
const TILE_RATIO = 1.23;

interface Grid {
  columns: number;
  tileWidth: number;
  tileHeight: number;
  /** How far a tile reaches under the slope of the next one; negative is a gap. */
  overlap: number;
  /** What a row may take: several rows in a leaning box each lose a part to its slope. */
  rowWidth: number;
}

/** Rows and columns that leave the most of each face visible: a third ban in a narrow box starts a second row. */
function banGrid(count: number, box: { width: number; height: number; gap: number; lean: boolean }): Grid {
  let best: Grid | null = null;
  for (let rows = 1; rows <= count; rows += 1) {
    const columns = Math.ceil(count / rows);
    const tileHeight = (box.height - (rows - 1) * Math.max(0, box.gap)) / rows;
    const overlap = (box.lean ? tileHeight * LEAN : 0) - box.gap;
    const rowWidth = box.width - (box.lean ? (box.height - tileHeight) * LEAN : 0);
    const tileWidth = Math.min(tileHeight * TILE_RATIO, (rowWidth + (columns - 1) * overlap) / columns);
    const visible = (grid: Grid) => grid.tileWidth - Math.max(0, grid.overlap);
    const grid = { columns, tileWidth, tileHeight, overlap, rowWidth };
    if (best === null || visible(grid) > visible(best)) best = grid;
  }
  return best!;
}

/** A new ban drops into its place, and then its strike is drawn. */
function BanTile({
  hero,
  color,
  style
}: Readonly<{ hero: CastHero; color: string; style: { left: number; top: number; width: number; height: number; clipPath?: string } }>) {
  const entering = useEntrance();
  return (
    <div
      style={{
        position: "absolute",
        ...style,
        background: "#15171e",
        animation: entering ? move(DROP, 280) : undefined
      }}
    >
      <Picture src={hero.imageUrl} position="50% 18%" filter="grayscale(1) contrast(1.05) brightness(0.78)" />
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: `linear-gradient(to bottom right, transparent 46.5%, ${color} 46.5%, ${color} 53.5%, transparent 53.5%)`,
          animation: entering ? move(WIPE, 280, 280) : undefined
        }}
      />
    </div>
  );
}

/** Banned heroes, struck through, as large as the box allows. */
export function BanTiles({
  heroes,
  width,
  height,
  gap,
  lean,
  color,
  align = "left",
  open = false
}: Readonly<{
  heroes: readonly CastHero[];
  width: number;
  height: number;
  gap: number;
  lean: boolean;
  /** The strike, already as CSS. */
  color: string;
  align?: "left" | "right";
  /** Ends in an empty frame: this side is choosing its ban right now. */
  open?: boolean;
}>) {
  const count = heroes.length + Number(open);
  if (count === 0) return null;
  const { columns, tileWidth, tileHeight, overlap, rowWidth } = banGrid(count, { width, height, gap, lean });
  const start = align === "right" ? rowWidth - (columns * tileWidth - (columns - 1) * overlap) : 0;
  const shift = lean ? tileHeight * LEAN : 0;
  const place = (index: number) => {
    const top = Math.floor(index / columns) * (tileHeight + Math.max(0, gap));
    const slope = lean ? (height - tileHeight - top) * LEAN : 0;
    return { left: start + slope + (index % columns) * (tileWidth - overlap), top };
  };
  return (
    <>
      {heroes.map((hero, index) => (
        <BanTile
          key={`${hero.id}-${index}`}
          hero={hero}
          color={color}
          style={{
            ...place(index),
            width: tileWidth,
            height: tileHeight,
            clipPath: leanPath(tileWidth, tileHeight, lean ? "both" : "none")
          }}
        />
      ))}
      {open ? (
        <svg
          width={tileWidth}
          height={tileHeight}
          style={{ position: "absolute", ...place(heroes.length), overflow: "visible" }}
        >
          <polygon
            points={`${shift + 2},2 ${tileWidth - 2},2 ${tileWidth - shift - 2},${tileHeight - 2} 2,${tileHeight - 2}`}
            fill="none"
            stroke={color}
            strokeWidth={4}
          />
        </svg>
      ) : null}
    </>
  );
}
