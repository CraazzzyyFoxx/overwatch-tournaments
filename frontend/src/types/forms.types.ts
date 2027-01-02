import type { Schema, Written } from "@/types/api";

/**
 * The registration form schema, mirroring `backend/shared/domain/forms/schema.py`.
 *
 * One field model for builtins and custom questions alike: a builtin is a field
 * whose `kind` is `"builtin"` and whose `key` names a server-known behaviour
 * (`identity_battlenet`, `roles`, `identity_discord`, …); everything else is a generic
 * question rendered from `kind`. Answers are a flat `{key: value}` map, so a
 * consumer never needs to know which of the two a key came from.
 */

export type FieldKind = Schema<"tournament.FormField">["kind"];

/** `organizers` fields are stripped from every public read and never drafted. */
export type Visibility = Schema<"tournament.FormField">["visibility"];

/** `visible_when`: show this field only while the condition holds. Evaluated
 *  against the RAW answers, client- and server-side, with identical semantics
 *  (`lib/forms/visible-when.ts` mirrors `validate.py::evaluate_condition`). */
export type Condition = Written<Schema<"tournament.Condition">, "field" | "op">;

export type FormField = Written<
  Omit<Schema<"tournament.FormField">, "validation" | "visible_when">,
  "key" | "kind" | "required" | "visibility" | "params"
> & {
  validation?: Partial<Schema<"tournament.FieldValidation">> | null;
  visible_when?: Condition | null;
};

export type FormSection = Written<Omit<Schema<"tournament.FormSection">, "fields">, "key"> & { fields: FormField[] };

export type FormSchema = Omit<Schema<"tournament.FormSchema">, "sections"> & { sections: FormSection[] };

/** `params` of the `roles` builtin. Field names mirror
 *  `shared.domain.forms.builtins.RolesParams` verbatim. */
export interface RolesParams {
  primary_required: boolean;
  additional_required: boolean;
  /** False ⇒ an all-primary (full-flex) submission is refused. */
  flex_allowed: boolean;
  flex_mode: "optional" | "all_roles" | "forced";
  /** Role code → allowed sub-role slugs; `{}` means every catalog slug. */
  subroles: Record<string, string[]>;
  /** Hard cap on how many roles one answer names (`1` = a single role); `null` = no cap. */
  max_roles: number | null;
  top_heroes: { enabled: boolean; required: boolean; max: number };
}

/** A submission's answers, keyed by field key. Values are whatever the field's
 *  kind stores — string, number, boolean, string[], or a role array. */
export type Answers = Record<string, unknown>;

/** One saved schema, owned by one game, reusable across that game's tournaments of a workspace. */
export type RegistrationFormTemplate = Schema<"tournament.RegistrationFormTemplateRead">;
