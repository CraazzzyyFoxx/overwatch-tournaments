import type { Schema } from "@/types/api";

/** Staff-only notes on a registration or a registration team (`rpc.tournament.regnote_*`). */

export type RegistrationNoteAttachment = Schema<"tournament.RegistrationNoteAttachmentRead">;

export type RegistrationNote = Schema<"tournament.RegistrationNoteRead">;

/** Exactly one of the two: whose notes. */
export type RegistrationNoteTarget = { registrationId: number } | { teamId: number };

/** Notes per target across one tournament; targets without notes are absent. JSON keys are the ids as strings. */
export type RegistrationNoteCounts = Schema<"tournament.RegistrationNoteCounts">;
