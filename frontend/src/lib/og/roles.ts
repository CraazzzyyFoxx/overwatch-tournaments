import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { findRole, rolePresentation, type RoleOntology } from "@/lib/roster/ontology";
import type { RoleRef } from "@/lib/roster/role-ref";

import { icon } from "./art";

/**
 * A role's glyph as a data URI. Satori has no CSS masks, so the module's own white SVG is tinted here, in the card's
 * colour rather than the role's: a card has one palette.
 */
export async function roleIcon(ontology: RoleOntology | null, ref: RoleRef | null | undefined, color: string): Promise<string | null> {
  const role = ontology ? findRole(ontology, ref) : null;
  const path = role && ontology ? rolePresentation(ontology.roles, role.id).icon : null;
  if (!path || !ontology) return null;
  if (path.startsWith(`/disciplines/${ontology.discipline.code}/`) && path.endsWith(".svg") && !path.includes("..")) {
    try {
      const svg = (await readFile(join(process.cwd(), "public", path), "utf8")).replaceAll("#ffffff", color);
      return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
    } catch (error) {
      console.error(`share card: missing role icon ${path}:`, error);
      return null;
    }
  }
  return icon(path, 48, "contain");
}
