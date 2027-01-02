/**
 * Client-side answer validation: the GENERIC rules only.
 *
 * A thin mirror of step 2 of `shared/domain/forms/validate.py::normalize_answers`
 * — required, format, options, number/date shape. Deliberately NOT mirrored:
 * builtin behaviour (verified accounts, the identity catalog) and role
 * composition. Those need server state, the server rejects them with the same
 * codes this module speaks, and a second copy of a rule is a rule that drifts.
 *
 * Returning `null` therefore means "nothing the client can see is wrong", never
 * "the server will accept this".
 */

import { declaredRoles } from "@/lib/forms/answers";
import { identityMaxCount, identityProvider } from "@/lib/forms/builtin-keys";
import type { Translate } from "@/lib/forms/form-errors";
import { displaySocialHandle, normalizeSocialHandle } from "@/lib/social/providers";
import type { Answers, FormField } from "@/types/forms.types";

/**
 * Patterns applied when a field declares no `validation.regex` — and, for an
 * `identity_*` field, next to the one it declares — mirroring
 * `shared.domain.forms.builtins.DEFAULT_PATTERNS`. Keyed by field key first,
 * then by kind — exactly like `default_pattern`.
 */
const DEFAULT_PATTERNS: Record<string, string> = {
  identity_battlenet: String.raw`([^#]{2,12}#[0-9]{4,})`,
  identity_discord: String.raw`^[a-z0-9_.]{2,32}$`,
  identity_twitch: String.raw`^[a-zA-Z0-9_]{4,25}$`,
  identity_boosty: String.raw`^[^#]{2,50}$`,
  identity_riot: String.raw`^[^#]{3,16}#[0-9a-z]{3,5}$`,
  // A Steam account id, 1..2^32-1 (`shared.core.social`'s handle pattern): any other spelling is normalized to it first.
  identity_steam: String.raw`^(?:[1-9]\d{0,8}|[1-3]\d{9}|4[01]\d{8}|42[0-8]\d{7}|429[0-3]\d{6}|4294[0-8]\d{5}|42949[0-5]\d{4}|429496[0-6]\d{3}|4294967[01]\d{2}|42949672[0-8]\d|429496729[0-5])$`,
  // A Marvel Rivals UID: shared.core.social's handle pattern, digits only. Change both together.
  identity_marvel_rivals: String.raw`^[0-9]{1,20}$`,
  url: String.raw`^https?://.+$`
};

/** A number as typed by a human: `1,5` is the Russian decimal separator. */
const NUMBER = /^-?\d+(?:[.,]\d+)?$/;
/** A rank is a whole number on the division grid — `_coerce_role_ranks` agrees. */
const INTEGER = /^-?\d+$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The canonical form of a text answer — what the SERVER STORES for this field.
 *
 * This is the one the inputs commit into `answers`, so the value the user sees
 * is the value the server keeps. Mirrors `_coerce`'s text path EXACTLY: an
 * `identity_*` handle is stored in DISPLAY form (`display_social_handle` —
 * trimmed, casing kept, a BattleTag's `#` spacing collapsed), and everything
 * else is only trimmed. `Player # 1234` is therefore stored as `Player#1234`
 * and `CoolGuy` stays `CoolGuy`; the matching form below exists solely to run a
 * pattern against.
 */
export function normalizeAnswerText(field: FormField, value: string): string {
  const provider = identityProvider(field.key);
  return provider ? displaySocialHandle(provider, value) : value.trim();
}

/**
 * The canonical form the answer is MATCHED in — never the raw input, and never
 * what gets stored.
 *
 * `shared/core/social.py` owns this rule and states the invariant: a grammar is
 * written once against the normalized handle, which is why `identity_discord`
 * may say `[a-z0-9_.]` without refusing `CoolGuy`, and why `Player # 1234`
 * matches the same BattleTag grammar as `player#1234` while still being STORED
 * as `Player#1234`. Mirrors `_pattern_targets`.
 *
 * Everything else — `url`, custom text, an organizer's own regex — is matched
 * case-SENSITIVELY, because the server only trims those.
 */
function patternCandidate(field: FormField, raw: string): string {
  const provider = identityProvider(field.key);
  return provider ? normalizeSocialHandle(provider, raw) : raw.trim();
}

/** The strings a pattern actually runs on: an identity answer is matched handle
 *  by handle, and the single-value form is what a live control checks while one
 *  handle is being typed. */
function patternTargets(field: FormField, value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => patternCandidate(field, item));
  }
  return typeof value === "string" ? [patternCandidate(field, value)] : [];
}

/**
 * A pattern as a FULL-match regex.
 *
 * Python matches with `fullmatch`; JS has no such mode, so the pattern is
 * wrapped. The group is non-capturing so a top-level alternation still anchors
 * as a whole, and stored `^…$` anchors survive the wrapping unchanged.
 */
function compilePattern(pattern: string | null | undefined): RegExp | null {
  if (!pattern) return null;
  try {
    return new RegExp(`^(?:${pattern})$`);
  } catch {
    // The schema refuses an uncompilable regex at save time; a row stored before
    // that invariant existed is the server's problem to report, not a reason to
    // block the user here.
    return null;
  }
}

function isRealDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [, year, month, day] = match;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() + 1 === Number(month) &&
    date.getUTCDate() === Number(day)
  );
}

/**
 * The message to show under `field`, or `null` when the client has no objection.
 *
 * Checks run in the server's order — shape, then required, then format — so the
 * two never disagree about WHICH complaint a bad answer earns.
 *
 * `answers` is the whole document, needed by the rules that read a SECOND
 * answer declares. Optional, so a caller validating one value in isolation (one
 * handle being typed into a combobox) keeps passing three arguments.
 *
 * `roleCodes` are the owner game's registration roles; a `role_ranks` answer may
 * only name those. Absent (the host has no metadata for the game), the server
 * stays the only judge of which codes exist — no game's list is assumed here.
 */
export function validateAnswer(
  field: FormField,
  value: unknown,
  t: Translate,
  answers?: Answers,
  roleCodes?: readonly string[],
): string | null {
  const empty =
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    // A `role_ranks` block with every rank left blank stores `{}` — no answer.
    (isPlainObject(value) && Object.keys(value).length === 0);

  // An unchecked required checkbox is a missing answer, not a wrong type.
  if (empty || value === false) {
    return field.required ? t("required") : null;
  }

  const options = field.options ?? [];
  switch (field.kind) {
    case "number":
      if (typeof value !== "number" && !(typeof value === "string" && NUMBER.test(value.trim()))) {
        return t("invalid_type");
      }
      break;
    case "date":
      if (typeof value !== "string" || !isRealDate(value.trim())) return t("invalid_type");
      break;
    case "checkbox":
      if (typeof value !== "boolean") return t("invalid_type");
      break;
    case "builtin": {
      // `identity_*` answers are LISTS of handles, primary first — the string
      // form only ever reaches here from a control checking one handle as it is
      // typed. Mirrors `_coerce_identity`: duplicates by the provider's own
      // matching rule are dropped server-side, so only distinct handles count
      // towards the ceiling.
      const provider = identityProvider(field.key);
      if (!provider || !Array.isArray(value)) break;
      if (value.some((handle) => typeof handle !== "string")) return t("invalid_type");
      const distinct = new Set(
        (value as string[]).map((handle) => normalizeSocialHandle(provider, handle)).filter(Boolean),
      );
      if (distinct.size > identityMaxCount(provider, field.params)) return t("too_many");
      break;
    }
    case "role_ranks": {
      if (!isPlainObject(value)) return t("invalid_type");
      const entries = Object.entries(value);
      if (roleCodes && entries.some(([role]) => !roleCodes.includes(role))) {
        return t("invalid_option");
      }
      const bad = entries.some(([, rank]) =>
        typeof rank === "number"
          ? !Number.isInteger(rank)
          : !(typeof rank === "string" && INTEGER.test(rank.trim())),
      );
      if (bad) return t("invalid_type");
      // A rank is required for every role the registration declares, and only
      // those: the registrant may still rate a role they did not sign up for —
      // this block is extra information, so a blank there is not a refusal.
      if (field.required && declaredRoles(answers).some((role) => !Object.hasOwn(value, role))) {
        return t("required");
      }
      break;
    }
    case "select":
      if (typeof value !== "string") return t("invalid_type");
      if (!options.includes(value.trim())) return t("invalid_option");
      break;
    case "multi_select": {
      if (!Array.isArray(value)) return t("invalid_type");
      const unknown = value.some(
        (item) => typeof item !== "string" || !options.includes(item.trim()),
      );
      if (unknown) return t("invalid_option");
      break;
    }
    default:
      break;
  }

  // An organizer's regex narrows an account's own format, never replaces it. Mirrors `_check_pattern`.
  const explicit = compilePattern(field.validation?.regex);
  const builtin =
    identityProvider(field.key) || !field.validation?.regex
      ? compilePattern(DEFAULT_PATTERNS[field.key] ?? DEFAULT_PATTERNS[field.kind])
      : null;
  const bad = patternTargets(field, value).find(
    (target) => builtin?.test(target) === false || explicit?.test(target) === false
  );
  if (bad === undefined) return null;
  // Their message explains their regex, so it is no help on a handle that meets it.
  const message = explicit?.test(bad) ? null : field.validation?.error_message;
  return message || t("invalid_format");
}
