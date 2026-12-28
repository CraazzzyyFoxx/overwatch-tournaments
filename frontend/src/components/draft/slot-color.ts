import { roleTint, type RoleOntology } from "@/lib/roster/ontology";
import { OPEN_SLOT_CODE, type SlotCode } from "@/lib/roster/shape";

/** The colour a slot is drawn in: its role's presentation colour, or the open slot's own. */
export const slotColor = (ontology: RoleOntology | null, code: SlotCode) =>
  code === OPEN_SLOT_CODE ? "var(--aqt-flex)" : roleTint(ontology, code);
