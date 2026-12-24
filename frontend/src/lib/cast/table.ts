import type { CastTableGroup, CastTableRow } from "@/hooks/cast/useCastData";
import type { CastSide } from "@/types/cast.types";

/** Canvas pixels between two tables side by side, and between two rows of tables. */
const COLUMN_GAP = 48;
const BLOCK_GAP = 28;
/** Captions over the rows, in rows. */
export const TABLE_HEAD = 0.85;
/** A row itself, in pitches: the rest is the gap to the next one. */
export const TABLE_ROW = 0.89;
/** The size of a name against the height of its row, for a layer's text of `BASE_SIZE`. */
const NAME_SHARE = 0.5;
const BASE_SIZE = 19;
/** A name smaller than this is not readable off a stream. */
export const MIN_NAME = 14;
/** Rows as large as this are read at a glance: a table is not split, and further groups join it, only above that. */
const EASY_PITCH = 48;
const MAX_PITCH = 64;
/** Narrower than this many rows' height, a name, a record and points do not fit into one line. */
const COLUMN_PITCHES = 13;
/** A single short table does not stretch across the whole screen. */
const LONE_WIDTH = 1100;

type Sides = Record<CastSide, number | null>;
interface Box {
  w: number;
  h: number;
}

export interface TableColumn {
  x: number;
  y: number;
  w: number;
  /** `null` over the second half of a group that takes two columns. */
  name: string | null;
  groupId: number;
  rows: CastTableRow[];
}

export interface TableView {
  /** From one row to the next. */
  pitch: number;
  nameSize: number;
  columns: TableColumn[];
}

/** The size of the text is a setting, the height of a row is not: beyond this a name overflows its row. */
const MAX_NAME_SHARE = TABLE_ROW / 1.3;

const nameSizeAt = (pitch: number, size: number) => pitch * Math.min(MAX_NAME_SHARE, (NAME_SHARE * size) / BASE_SIZE);
const minPitch = (size: number) => Math.min(EASY_PITCH, MIN_NAME / nameSizeAt(1, size));
const isOnAir = (row: CastTableRow, sides: Sides) => row.teamId === sides.a || row.teamId === sides.b;

/** The group of the match on air and the one beside it: A with B, C with D. */
export function shownGroups(groups: readonly CastTableGroup[], sides: Sides): CastTableGroup[] {
  const own = Math.max(0, groups.findIndex((group) => group.rows.some((row) => isOnAir(row, sides))));
  const first = Math.max(0, Math.min(own - (own % 2), groups.length - 2));
  return groups.slice(first, first + 2);
}

/** `count` rows of a list with the match on air among them: both its teams if they stand close enough, else the upper. */
function around(rows: CastTableRow[], count: number, sides: Sides): CastTableRow[] {
  const upper = rows.findIndex((row) => isOnAir(row, sides));
  const lower = rows.findLastIndex((row) => isOnAir(row, sides));
  const middle = lower - upper < count ? (upper + lower) / 2 : upper;
  const first = Math.max(0, Math.min(rows.length - count, Math.floor(middle - (count - 1) / 2)));
  return rows.slice(first, first + count);
}

interface Block {
  columns: Pick<TableColumn, "name" | "groupId" | "rows">[];
}

const rowsOf = (block: Block) => Math.max(...block.columns.map((column) => column.rows.length)) + TABLE_HEAD;
const whole = ({ id, name, rows }: CastTableGroup) => ({ groupId: id, name, rows });

/** Blocks of tables one under another, each block one or two tables wide. */
function blocksOf(groups: readonly CastTableGroup[], across: number): Block[] {
  const blocks: Block[] = [];
  for (let at = 0; at < groups.length; at += across) {
    blocks.push({ columns: groups.slice(at, at + across).map(whole) });
  }
  return blocks;
}

function pitchFor(blocks: readonly Block[], height: number): number {
  const rows = blocks.reduce((sum, block) => sum + rowsOf(block), 0);
  return (height - (blocks.length - 1) * BLOCK_GAP) / rows;
}

/**
 * Where the tables of a stage stand in a box: two groups side by side, every
 * group when all of them are easy to read at once, one long group in two
 * columns. What does not fit even at the smallest readable size is cut to the
 * places around the match on air. `null` without a single row.
 */
export function tableView(
  allGroups: readonly CastTableGroup[],
  sides: Sides,
  box: Box,
  size: number
): TableView | null {
  const groups = allGroups.filter((group) => group.rows.length > 0);
  if (groups.length === 0) return null;
  const smallest = minPitch(size);
  const across = box.w >= 2 * COLUMN_PITCHES * smallest + COLUMN_GAP ? 2 : 1;

  let blocks = blocksOf(groups, across);
  if (blocks.length > 1 && pitchFor(blocks, box.h) < EASY_PITCH) {
    const pair = shownGroups(groups, sides);
    blocks = blocksOf(
      across === 2 ? pair : [pair.find((group) => group.rows.some((row) => isOnAir(row, sides))) ?? pair[0]],
      across
    );
  }

  const [only] = groups;
  if (groups.length === 1 && across === 2 && pitchFor(blocks, box.h) < EASY_PITCH) {
    const room = Math.max(1, Math.floor(box.h / smallest - TABLE_HEAD));
    const rows = around(only.rows, 2 * room, sides);
    const half = Math.ceil(rows.length / 2);
    blocks = [
      {
        columns: [
          { groupId: only.id, name: only.name, rows: rows.slice(0, half) },
          { groupId: only.id, name: null, rows: rows.slice(half) }
        ]
      }
    ];
  }

  const pitch = Math.min(MAX_PITCH, Math.max(smallest, pitchFor(blocks, box.h)));
  const lone = blocks.length === 1 && blocks[0].columns.length === 1;
  const width = lone ? Math.min(box.w, LONE_WIDTH) : (box.w - (across - 1) * COLUMN_GAP) / across;
  const room = Math.max(1, Math.floor(box.h / pitch - TABLE_HEAD + 0.001));

  let y = 0;
  const columns: TableColumn[] = [];
  for (const block of blocks) {
    block.columns.forEach((column, index) =>
      columns.push({
        ...column,
        rows: blocks.length === 1 ? around(column.rows, room, sides) : column.rows,
        x: lone ? (box.w - width) / 2 : index * (width + COLUMN_GAP),
        y,
        w: width
      })
    );
    y += rowsOf(block) * pitch + BLOCK_GAP;
  }
  return { pitch, nameSize: nameSizeAt(pitch, size), columns };
}

/** The smallest box in which `tableView` still draws every row of every group. */
export function smallestTableBox(allGroups: readonly CastTableGroup[], size: number): Box {
  const groups = allGroups.filter((group) => group.rows.length > 0);
  if (groups.length === 0) return { w: 1, h: 1 };
  const column = COLUMN_PITCHES * minPitch(size);
  const across = groups.length > 1 ? 2 : 1;
  const blocks = blocksOf(groups, across);
  const pitch = blocks.length > 1 ? EASY_PITCH : minPitch(size);
  const rows = blocks.reduce((sum, block) => sum + rowsOf(block), 0);
  return {
    w: Math.ceil(across * column + (across - 1) * COLUMN_GAP),
    h: Math.ceil(rows * pitch + (blocks.length - 1) * BLOCK_GAP)
  };
}
