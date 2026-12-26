"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, BadgeInfo, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";

import SchemaForm, { schemaSteps, type SchemaFormFooterState } from "@/components/forms/SchemaForm";
import type { FieldRendererContext } from "@/components/forms/types";
import {
  AuthUserSearchCombobox,
  type AuthUserOption
} from "@/components/kit/UserSearchCombobox";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { useFormatter } from "@/lib/datetime/client";
import { identityProvider } from "@/lib/forms/builtin-keys";
import { fieldErrorsFrom } from "@/lib/forms/form-errors";
import { visibleFields } from "@/lib/forms/visible-when";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { roleOf, subRoleSlugOf, toRoleRef, type RoleRef } from "@/lib/roster/role-ref";
import { ratedDimension, registrationRoles, showsRoles } from "@/lib/roster/ontology";
import { isSignUpLate, nodesOfKind, registrationNodeConfig } from "@/lib/tournament/flow-nodes";
import { tournamentOverviewQueryOptions } from "@/lib/tournament/overview-query";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { userQueryKeys } from "@/lib/users/query-keys";
import { BUILTIN_STATUS_MESSAGE_KEYS } from "@/lib/registration/balancer-statuses";
import meService from "@/services/me.service";
import registrationService from "@/services/registration.service";
import { rbacService } from "@/services/rbac.service";
import { useAccountSettingsModalStore } from "@/stores/account-settings-modal.store";
import type { AdminRegistration, AdminRegistrationRoleInput } from "@/types/balancer-admin.types";
import type { Answers, FormField, FormSchema } from "@/types/forms.types";
import type {
  PreviousAnswers,
  Registration,
  RegistrationForm,
  RegistrationSubmitInput,
  RoleInput
} from "@/types/registration.types";
import type { User } from "@/types/user.types";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useDivisionGrid } from "@/hooks/useCurrentWorkspace";
import { useRoleName } from "@/hooks/useRoleName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import {
  accentTextStyle,
  RoleRankControls,
  roleRankAccent
} from "@/components/RoleRankControls";
import type { DisciplineMetadata } from "@/types/discipline.types";

import FieldLabel from "@/components/forms/FieldLabel";
import TextField from "@/components/forms/FormField";
import SubscriptionRuleNotice from "./SubscriptionRuleNotice";
import { useRequirementDescription } from "./useRequirementDescription";
import { carriedHandles, carriedRoles } from "./carriedAnswers";
import { defaultRoleAnswer, rolesParams } from "./fields/RolesField";
import { registrationRenderers } from "./registrationRenderers";
import { fromRoleSelections, toRoleSelections, type RoleCode } from "./types";
import { useCatalogEntities } from "@/hooks/useCatalogEntities";

/**
 * The non-schema half of an organizer's edit: the site account this row is
 * anchored on, the two statuses, the per-role ranks and the internal note.
 *
 * None of these are questions the form asks, which is exactly why they are not
 * schema fields — they are the organizer's own annotations of the answer.
 */
export interface AdminExtras {
  display_name: string | null;
  admin_notes: string | null;
  status: string;
  balancer_status: string;
  /** Sent only for a stored entry in a status that takes a reason. */
  status_reason?: string;
  /** Absent when the viewer may not touch roles or ranks — the server would
   *  refuse the whole write with `registration.roles required`. */
  roles?: AdminRegistrationRoleInput[];
  auth_user_id: number | null;
}

/** The statuses whose reason the player is told; the server ignores one for any other. */
const REASONED_STATUSES: Record<string, true> = { insufficient_data: true, rejected: true };
const STATUS_REASON_MAX = 1000;

export type RegistrationFormSubmit = RegistrationSubmitInput & { admin?: AdminExtras };

interface RegistrationSchemaFormProps {
  mode: "public" | "admin";
  form: RegistrationForm;
  tournamentId: number;
  /** The registration node the entry goes into; public mode reads its sign-up window and subscription rule. */
  registrationNodeId?: number;
  tournamentName?: string;
  /** The row being edited; absent for a fresh registration. */
  initial?: Registration | AdminRegistration | null;
  /** The registrant's own profile. Public mode only — it prefills handles. */
  userProfile?: User;
  /**
   * Fix the role/slot this registration takes, hiding the other matrix rows.
   * Used by the team flows: an invite dictates the slot, and a captain picks
   * theirs in the team section above.
   */
  lockedRole?: RoleCode | null;
  onSubmit: (input: RegistrationFormSubmit) => Promise<void>;
  onCancel: () => void;
  submitPending?: boolean;
  /**
   * Suppress the form's own `<h2>`. For a host that already names itself
   * visibly — the team-registration dialog does — the inner title is a
   * near-duplicate heading below the host's own `<h2>`.
   */
  hideTitle?: boolean;
  /**
   * The answer keys this viewer may write — the server's `edit_writable_keys`,
   * and ONLY that. Present = edit mode: every other field renders read-only,
   * a step with nothing writable on it is dropped, and the submit sends these
   * keys alone (the server refuses the rest with `code: "locked"`).
   *
   * Never built from `field.editable`: the server's answer already folds in the
   * schema flag, the system floors and the never-answered exception.
   */
  writableKeys?: readonly string[];
  /**
   * Admin mode only: the viewer may edit this registration but not its roles
   * or ranks (`registration.roles`). The `roles` answer renders read-only and
   * neither it nor the organizer panel's ranks are sent.
   */
  rolesLocked?: boolean;
}

/** A role row as either read model serves it. */
interface StoredRole {
  role: RoleRef;
  is_primary: boolean;
  priority: number;
  rank_value?: number | null;
  top_characters?: string[] | null;
}

const STATUS_OPTIONS = ["pending", "approved", "rejected", "withdrawn", "banned", "insufficient_data"];

const BALANCER_STATUS_OPTIONS = ["not_in_balancer", "incomplete", "ready"];

/**
 * NOTE ON `visibility`: it decides who may READ an answer, never who is ASKED
 * the question. `organizer_notes` is the pair of `public_notes` — the player
 * writes both, and only the audience of the stored answer differs (design §1
 * decisions 7 and 8). The public form read ships the whole document
 * deliberately, the server accepts an `organizers` answer from the registrant,
 * and `public_keys()` strips it on the way back out. So the registrant renders
 * the same schema the organizer does; `SchemaForm` marks the questions whose
 * answers are not published.
 */

function allFields(schema: FormSchema): FormField[] {
  return schema.sections.flatMap((section) => section.fields);
}

/**
 * Stored role rows, priority order, in the shape the `roles` answer holds. The native read rows name the
 * picks `top_characters`; the persisted form answer keeps its `top_heroes` spelling, so this is the one
 * place the two meet.
 */
function roleInputsFrom(roles: readonly StoredRole[]): RoleInput[] {
  return [...roles]
    .sort((a, b) => a.priority - b.priority)
    .map((role) => ({
      role: roleOf(role.role),
      ...(subRoleSlugOf(role.role) ? { subrole: subRoleSlugOf(role.role)! } : {}),
      is_primary: role.is_primary,
      ...(role.top_characters?.length ? { top_heroes: role.top_characters } : {})
    }));
}

/**
 * The answers a form opens with.
 *
 * ONE loop over the schema does the whole prefill, keyed on what each field IS
 * rather than on its name: an identity-shaped builtin takes the registrant's
 * handle for its provider — as a one-element LIST, the shape every identity
 * answer has — and `roles` takes the flex mode's starting matrix. The four
 * hand-copied per-provider branches this replaces had to be edited in lockstep,
 * and adding VK meant remembering all of them.
 *
 * `previous` are the answers of the registrant's last entry, for a fresh sign-up:
 * they take the place of the defaults, behind the linked accounts.
 */
function initialAnswers(
  { form_schema: schema, subrole_catalog: subroleCatalog }: RegistrationForm,
  mode: "public" | "admin",
  initial: Registration | AdminRegistration | null | undefined,
  userProfile: User | undefined,
  roleCodes: readonly RoleCode[],
  lockedRole: RoleCode | null,
  previous: Answers | null
): Answers {
  const answers: Answers = { ...(initial?.answers ?? {}) };
  const accounts = mode === "public" ? (userProfile?.social_accounts ?? []) : [];

  for (const field of allFields(schema)) {
    if (field.key === "roles") {
      answers.roles = initial
        ? fromRoleSelections(
            roleCodes,
            toRoleSelections(roleCodes, roleInputsFrom(initial.roles)),
            lockedRole
          )
        : Array.isArray(previous?.roles)
          ? fromRoleSelections(
              roleCodes,
              carriedRoles(roleCodes, previous.roles as RoleInput[], rolesParams(field), subroleCatalog),
              lockedRole
            )
          : defaultRoleAnswer(rolesParams(field), roleCodes, lockedRole);
      continue;
    }
    if (answers[field.key] !== undefined) continue;

    const carried = previous?.[field.key];
    const provider = identityProvider(field.key);
    if (!provider) {
      if (carried !== undefined) answers[field.key] = carried;
      continue;
    }
    if (Array.isArray(carried)) {
      answers[field.key] = carriedHandles(field, provider, accounts, carried as string[]);
      continue;
    }
    const handle = accounts.find((account) => account.provider === provider)?.username;
    if (handle) answers[field.key] = [handle];
  }
  return answers;
}

function initialRanks(
  roleCodes: readonly RoleCode[],
  roles: readonly StoredRole[] | undefined
): Record<string, number | null> {
  const ranks: Record<string, number | null> = Object.fromEntries(roleCodes.map((code) => [code, null]));
  for (const role of roles ?? []) {
    if (role.rank_value != null) ranks[roleOf(role.role)] = role.rank_value;
  }
  return ranks;
}

/**
 * Where a registrant's unsubmitted answers live between mounts.
 *
 * Closing the dialog UNMOUNTS this form, so an accidental Esc or backdrop click
 * used to throw the whole answer document away. Keyed per tournament and NOT
 * per form version: a schema bump mid-typing must keep what was typed, the same
 * reason the stale-version recovery in `submit` refetches instead of resetting.
 * Keyed per account too: the next one to sign in on this browser must not open
 * with somebody else's answers.
 *
 * Admin mode has no draft — it would belong to whichever registration row the
 * organizer happened to have open, and reinstate it over the next one. Neither
 * has an EDIT: it opens on the STORED answers, and a leftover sign-up draft
 * reinstating itself over them would silently rewrite the saved registration.
 */
function draftKeyFor(
  mode: "public" | "admin",
  tournamentId: number,
  viewerId: number | null,
  isEditing: boolean
): string | null {
  return mode === "public" && !isEditing && viewerId !== null
    ? `aqt:registration-draft:${tournamentId}:${viewerId}`
    : null;
}

function readDraft(key: string, roleCodes: readonly RoleCode[], lockedRole: RoleCode | null): Answers | null {
  if (typeof window === "undefined") return null;
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (!parsed || typeof parsed !== "object") return null;
    const draft = parsed as Answers;
    // The host dictates the slot (an invite names it, a captain picks it above
    // the form, a one-role game has only it), so a draft saved under a different
    // one must not reinstate it. What was picked ON the locked role (its heroes,
    // its specialization) is still the registrant's: it comes back, that role, primary.
    if (lockedRole && Array.isArray(draft.roles)) {
      draft.roles = fromRoleSelections(roleCodes, toRoleSelections(roleCodes, draft.roles as RoleInput[]), lockedRole);
    } else if (lockedRole) {
      delete draft.roles;
    }
    return draft;
  } catch {
    // Unparseable or unreadable storage is just an absent draft.
    return null;
  }
}

function dropDraft(key: string | null): void {
  if (!key) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Private mode / blocked storage: nothing was ever written.
  }
}

/**
 * The registration form, public and admin alike, rendered from the schema.
 *
 * The form's owner scope is the form read itself: `form.workspace_id` and `form.discipline` name the
 * game whose roles, characters and identity provider every question is asked in. Its scoped metadata
 * loads first, because the answer document opens with a role matrix seeded from that game's roles; a
 * form never opens against another game's vocabulary while that request is in flight or after it failed.
 *
 * A signed-in viewer's fresh sign-up also waits for the answers of their last entry, and for the linked accounts
 * those go behind. Neither is worth an error: without them the form opens the way a first sign-up does.
 */
export default function RegistrationSchemaForm(props: Readonly<RegistrationSchemaFormProps>) {
  const t = useTranslations("common.roleOntology");
  const metadata = useDisciplineMetadata(props.form.workspace_id, props.form.discipline);
  const { user: viewer } = useAuthProfile();
  const viewerId = viewer?.id ?? null;
  const isFresh = props.mode === "public" && !props.initial && props.writableKeys === undefined && viewerId !== null;
  const previous = useQuery({
    queryKey: tournamentQueryKeys.registrationPrevious(props.tournamentId, viewerId),
    queryFn: () => registrationService.getPreviousAnswers(props.tournamentId),
    enabled: isFresh,
    // Read once per opening: the next one must see an entry submitted elsewhere in between.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    meta: { suppressErrorToast: true }
  });
  // The registrant's own accounts, as the profile settings list them. Under the shared prefix, so linking an account
  // refreshes them, and with the viewer, so they do not outlive an account switch.
  const profile = useQuery({
    queryKey: [...userQueryKeys.mySocial(), viewerId],
    queryFn: () => meService.getSocialAccounts(),
    enabled: isFresh,
    staleTime: 60_000,
    gcTime: 0
  });
  if (metadata.isError) {
    return <LoadErrorNote title={t("loadError")} error={metadata.error} onRetry={() => void metadata.refetch()} />;
  }
  if (!metadata.data || previous.isLoading || profile.isLoading) {
    return <RegistrationSchemaFormSkeleton showTitle={props.mode !== "admin" && !props.hideTitle} />;
  }
  return (
    <RegistrationSchemaFormBody
      // An organizer's edit is nobody's own, so it survives a session that drops and comes back.
      key={`${props.form.discipline}:${metadata.data.workspace_id}:${props.mode === "public" ? viewerId : ""}`}
      {...props}
      viewerId={viewerId}
      userProfile={isFresh ? profile.data : props.userProfile}
      previous={isFresh ? (previous.data ?? null) : null}
      metadata={metadata.data}
    />
  );
}

/**
 * The form's frame while the game's metadata loads: the body's title, step
 * indicator, field rows and footer, so nothing jumps when it lands. The schema
 * is not walked here — four generic rows stand in for the first step.
 */
function RegistrationSchemaFormSkeleton({ showTitle }: Readonly<{ showTitle: boolean }>) {
  const t = useTranslations("common");
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only">{t("loading")}</span>
      {showTitle && (
        <div aria-hidden className="text-lg font-semibold">
          <Skeleton variant="text" className="w-64 max-w-full" />
        </div>
      )}

      <div aria-hidden className="flex items-center justify-center gap-1">
        {[0, 1, 2].map((step) => (
          <div key={step} className="flex items-center gap-1">
            {step > 0 && <Separator className="w-8 bg-[color:var(--aqt-border-2)]" />}
            <div className="flex items-center gap-1.5 sm:pr-2">
              <Skeleton className="size-6 rounded-full" />
              <span className="hidden text-xs font-medium sm:inline">
                <Skeleton variant="text" className="w-14" />
              </span>
            </div>
          </div>
        ))}
      </div>

      <div aria-hidden className="grid gap-4">
        {["w-24", "w-32", "w-20", "w-28"].map((width) => (
          <div key={width} className="flex flex-col gap-2">
            <div className={eyebrowClass("muted")}>
              <Skeleton variant="text" className={width} />
            </div>
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        ))}
      </div>

      <div
        aria-hidden
        className="flex items-center justify-between border-t border-[color:var(--aqt-border)] pt-4"
      >
        <Skeleton className="h-9 w-20 rounded-lg" />
        <Skeleton className="h-9 w-24 rounded-lg" />
      </div>
    </div>
  );
}

/**
 * Everything the tournament asks is a field of `form.form_schema`; this
 * component owns only the answer document, the step the registrant is on and —
 * in admin mode — the organizer's own non-schema annotations. It replaced an
 * 878-line wizard whose step list, validation and payload were three parallel
 * hand-maintained copies of one field catalogue.
 */
function RegistrationSchemaFormBody({
  mode,
  form,
  tournamentId,
  registrationNodeId,
  tournamentName,
  initial = null,
  userProfile,
  lockedRole = null,
  onSubmit,
  onCancel,
  submitPending = false,
  hideTitle = false,
  writableKeys,
  rolesLocked = false,
  viewerId,
  previous,
  metadata
}: Readonly<
  RegistrationSchemaFormProps & {
    viewerId: number | null;
    previous: PreviousAnswers | null;
    metadata: DisciplineMetadata;
  }
>) {
  const t = useTranslations();
  const format = useFormatter();
  const roles = registrationRoles(metadata);
  const nameOf = useRoleName();
  const roleCodes = roles.map((role) => role.code);
  // A game with one rated role asks no role question (the single-role rule): the server stores that role on every
  // write (tournament-service `_common.only_role_answer`). The form still seeds its own answer with it, locked like an
  // invite's slot, so a required rank block and the organizer's rank field know which role they are about.
  const onlyRole = showsRoles(metadata) ? null : (roleCodes[0] ?? null);
  const seededRole = lockedRole ?? onlyRole;
  const tErrors = useTranslations("forms.errors");
  const tOrganizer = useTranslations("registrationOrganizer");
  const queryClient = useQueryClient();
  const openAccountSettings = useAccountSettingsModalStore((s) => s.open);
  const isAdmin = mode === "admin";
  // The node's window and rule come from the tournament read (shared with the page behind the dialog).
  const tournamentQuery = useQuery({ ...tournamentOverviewQueryOptions(tournamentId), enabled: !isAdmin });
  const registrationNode =
    nodesOfKind(tournamentQuery.data, "registration").find((node) => node.id === registrationNodeId) ?? null;

  const schema = form.form_schema;
  const adminInitial = initial && "admin_notes" in initial ? initial : null;

  /** Edit mode. The allowlist may legitimately be EMPTY (nothing opened), so
   *  its PRESENCE and not its length is the signal. */
  const isEditing = writableKeys !== undefined;
  /**
   * The node's sign-up window has closed (or it is in check-in) and `allow_late_registration`
   * is the only reason this form is still open, so the entry will be marked as a
   * late sign-up. Said here, before the submit — nothing else about the entry
   * changes, and a player who finds the mark afterwards reads it as a bug.
   */
  const lateSignUp = !isAdmin && isSignUpLate(registrationNode);

  /**
   * Every field this viewer may look at but not change, mapped to the sentence
   * that says why. Two sources: the edit allowlist ("frozen at submit") and the
   * organizer's own `registration.roles` grant. The schedule locks nothing — it
   * marks the entry late, it does not answer a question on the registrant's
   * behalf.
   */
  const lockedFields: Record<string, string> = {};
  if (writableKeys) {
    for (const field of allFields(schema)) {
      if (!writableKeys.includes(field.key)) {
        lockedFields[field.key] = t("registration.edit.fieldLocked");
      }
    }
  }
  const rolesReadOnly = isAdmin && rolesLocked;
  if (rolesReadOnly) {
    lockedFields.roles = t("registration.edit.rolesLocked");
  }

  const draftKey = draftKeyFor(mode, tournamentId, viewerId, isEditing);
  // The draft is read at INIT, not in an effect: every host mounts this form
  // client-side only (the invite page waits for the URL fragment, the two
  // dialogs for a click), so there is no server render to diverge from.
  const [draft] = useState(() => (draftKey ? readDraft(draftKey, roleCodes, seededRole) : null));
  /** The last entry this form opened with; a draft wins over it, and starting over lets go of it. */
  const [carried, setCarried] = useState(draft ? null : previous);
  const openingAnswers = (source: PreviousAnswers | null) =>
    initialAnswers(form, mode, initial, userProfile, roleCodes, seededRole, source?.answers ?? null);
  const [answers, setAnswers] = useState<Answers>(() => ({ ...openingAnswers(carried), ...draft }));
  /** Whether the registrant changed anything. What the form merely opened with is not a draft. */
  const [touched, setTouched] = useState(false);
  // The captain picks the slot above an already open form. Coming back to one brings back what was on it; a new one
  // keeps what is already answered about its role, else it opens like the first did: the old slot's role must not be
  // submitted in its place.
  const [answeredRole, setAnsweredRole] = useState(seededRole);
  const [rowsBySlot, setRowsBySlot] = useState<Readonly<Record<string, RoleInput[]>>>({});
  if (answeredRole !== seededRole) {
    setAnsweredRole(seededRole);
    const rows = Array.isArray(answers.roles) ? (answers.roles as RoleInput[]) : [];
    // An open slot fixes no role: its rows are kept under an empty code.
    setRowsBySlot({ ...rowsBySlot, [answeredRole ?? ""]: rows });
    setAnswers({
      ...answers,
      roles:
        rowsBySlot[seededRole ?? ""] ??
        (rows.some((row) => row.role === seededRole)
          ? fromRoleSelections(roleCodes, toRoleSelections(roleCodes, rows), seededRole)
          : openingAnswers(carried).roles)
    });
  }
  const [step, setStep] = useState(0);
  // Compared, not assumed: an invite's slot can leave nothing of the last entry in the form.
  const showsCarried =
    carried !== null && step === 0 && JSON.stringify(openingAnswers(carried)) !== JSON.stringify(openingAnswers(null));
  // Objections stay hidden until the registrant tries to advance: the form used
  // to open with a red "BattleTag is required" and a dead Next button.
  const [showErrors, setShowErrors] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const stepRef = useRef<HTMLDivElement>(null);

  const [displayName, setDisplayName] = useState(adminInitial?.display_name ?? "");
  const [adminNotes, setAdminNotes] = useState(adminInitial?.admin_notes ?? "");
  const [status, setStatus] = useState(adminInitial?.status ?? "approved");
  const [statusReason, setStatusReason] = useState(adminInitial?.status_reason ?? "");
  const [balancerStatus, setBalancerStatus] = useState(
    adminInitial?.balancer_status ?? "not_in_balancer"
  );
  // A new entry has no reason yet: the server takes one only for a stored entry.
  const takesReason = adminInitial !== null && REASONED_STATUSES[status] === true;
  const changeStatus = (next: string) => {
    setStatus(next);
    // The reason belongs to the status it was given with.
    setStatusReason(next === adminInitial?.status ? (adminInitial.status_reason ?? "") : "");
  };
  const [ranks, setRanks] = useState<Record<string, number | null>>(() =>
    initialRanks(roleCodes, initial?.roles)
  );
  // The same grid the inspector and the balancer read these ranks on.
  const divisionGrid = useDivisionGrid(form.discipline);
  const [authUserId, setAuthUserId] = useState<number | undefined>(undefined);
  const [authUserLabel, setAuthUserLabel] = useState<string | undefined>(undefined);

  // Persisting is the only thing left for an effect: writing the document out
  // to storage is exactly the "sync React state to an external system" case.
  useEffect(() => {
    if (!draftKey || !touched) return;
    try {
      window.localStorage.setItem(draftKey, JSON.stringify(answers));
    } catch {
      // Quota or blocked storage: a lost draft must not break registering.
    }
  }, [draftKey, answers, touched]);

  const rolesField = allFields(schema).find((field) => field.key === "roles");
  const topHeroesEnabled = rolesField ? rolesParams(rolesField).top_heroes.enabled : false;
  // What the registrant is asked, and what a submit sends: a one-role game keeps the role step only for what else it
  // carries (top heroes), titled after them, else the step goes whole -- an empty section is no step at all.
  // Plain, not `useMemo`: the React Compiler memoizes it, and refuses the manual form over `onlyRole`.
  const shownSchema: FormSchema =
    onlyRole == null
      ? schema
      : {
          ...schema,
          sections: schema.sections
            .map((section) =>
              !section.fields.some((field) => field.key === "roles")
                ? section
                : topHeroesEnabled
                  ? { ...section, title: t("registration.roles.topHeroes.title") }
                  : { ...section, fields: section.fields.filter((field) => field.key !== "roles") }
            )
            .filter((section) => section.fields.length > 0)
        };
  // The picker lists the characters of the form's own game (the owner read names it).
  const heroesQuery = useCatalogEntities(form.discipline, "character", {
    enabled: topHeroesEnabled
  });

  // Public mode only: the endpoint answers for the CALLER, so it is meaningless
  // while an organizer edits somebody else's registration.
  const subscriptionQuery = useQuery({
    queryKey: tournamentQueryKeys.subscriptionStatus(tournamentId, registrationNodeId ?? 0),
    queryFn: () => registrationService.getMySubscriptionStatus(tournamentId, registrationNodeId!),
    enabled: !isAdmin && registrationNodeId != null && registrationNodeConfig(registrationNode).require_subscription,
    staleTime: 30_000
  });
  // The server refuses this submit and no field on this form can change that:
  // anything a challenge code could still fix is asked for at check-in.
  const subscriptionBlocked = subscriptionQuery.data?.blocks_registration === true;
  // Worded here, from the rule the form read carries, so it follows the reader's locale.
  const subscriptionRule = useRequirementDescription(form.subscription_requirement_json);

  const accounts = isAdmin ? [] : (userProfile?.social_accounts ?? []);
  const onLinkAccounts = isAdmin
    ? undefined
    : () => {
        // Close registration and open account settings on the Profile tab;
        // linking there redirects through OAuth and returns via
        // `?settings=profile`.
        if (submitPending) return;
        onCancel();
        openAccountSettings("profile");
      };

  const context: FieldRendererContext = {
    mode,
    accounts,
    subroleCatalog: form.subrole_catalog ?? {},
    heroes: heroesQuery.data ?? [],
    metadata,
    lockedRole: seededRole,
    subscription: isAdmin ? null : (subscriptionQuery.data ?? null),
    onLinkAccounts,
    t: tErrors
  };

  const startOver = () => {
    setCarried(null);
    setRowsBySlot({});
    setTouched(true);
    setAnswers(openingAnswers(null));
    setServerErrors({});
    setShowErrors(false);
    // The button goes with the notice; the keyboard stays in the form.
    stepRef.current?.focus();
  };

  const updateAnswer = (key: string, value: unknown) => {
    setTouched(true);
    setAnswers((prev) => ({ ...prev, [key]: value }));
    // A rejection the registrant has since answered is stale advice.
    setServerErrors((prev) => {
      if (prev[key] === undefined) return prev;
      const rest = { ...prev };
      delete rest[key];
      return rest;
    });
  };

  /** Prefill the organizer's empty identity answers from the linked account's
   *  verified logins — the same one loop as the public prefill. */
  const handleSelectAuthUser = async (authUser: AuthUserOption | undefined) => {
    setAuthUserId(authUser?.id);
    setAuthUserLabel(authUser?.label);
    if (!authUser) return;
    try {
      const page = await rbacService.listOAuthConnections({
        auth_user_id: authUser.id,
        per_page: -1
      });
      setAnswers((prev) => {
        const next = { ...prev };
        for (const field of allFields(schema)) {
          const provider = identityProvider(field.key);
          if (!provider) continue;
          const handle = page.results.find((c) => c.provider === provider)?.username;
          // An identity answer is a list; only an EMPTY one is prefilled.
          if (handle && !(Array.isArray(next[field.key]) && (next[field.key] as unknown[]).length))
            next[field.key] = [handle];
        }
        return next;
      });
    } catch {
      // Best-effort prefill (e.g. missing auth_user:read); linking still works.
    }
  };

  const submit = async () => {
    // Only what was asked: a hidden field's answer is not an answer, and the
    // server refuses a key its current schema does not render visible. Blank
    // answers travel too — that is how an organizer CLEARS a question.
    //
    // In edit mode the allowlist narrows it further: re-sending an unchanged
    // answer for a key the form froze is still a write of that key, and the
    // server rejects it with `code: "locked"` — so the whole save would fail on
    // fields nobody touched.
    const sent: Answers = {};
    for (const field of visibleFields(shownSchema, answers)) {
      if (writableKeys && !writableKeys.includes(field.key)) continue;
      // Same reason as the allowlist: a locked key resent unchanged is still a
      // write of that key, and the server refuses the whole PATCH for it.
      if (rolesReadOnly && field.key === "roles") continue;
      sent[field.key] = answers[field.key] ?? null;
    }

    const payload: RegistrationFormSubmit = { form_version_id: form.version_id, answers: sent };
    if (isAdmin) {
      const dimension = ratedDimension(metadata)?.code ?? null;
      // Admin rows carry ranks and activity, which `answers.roles` cannot — the server takes these over the
      // answer when both are sent, and a send REPLACES the registration's whole role set (assignments, ranks,
      // picks). Hence `adminRoles` below.
      const adminRolesFrom = (answered: readonly RoleInput[], rankOf: Record<string, number | null>) =>
        fromRoleSelections(roleCodes, toRoleSelections(roleCodes, answered), seededRole).map((role, index) => {
          return {
            role: toRoleRef(role.role, role.subrole ? `${role.role}_${role.subrole}` : null, dimension ?? ""),
            is_primary: role.is_primary,
            priority: index + 1,
            rank_value: rankOf[role.role] ?? null,
            is_active: true,
            // The persisted answer spells the picks `top_heroes`; the typed row is the native
            // `top_characters`.
            ...(role.top_heroes?.length ? { top_characters: role.top_heroes } : {})
          } satisfies AdminRegistrationRoleInput;
        });
      // The role state is the stored row's unless the form edited it: a schema without a `roles` question (a
      // tournament with no questionnaire, or one that never asks) leaves `answers.roles` unset, and an unset
      // answer is not an empty role set.
      const answeredRoles: readonly RoleInput[] = Array.isArray(answers.roles)
        ? (answers.roles as RoleInput[])
        : initial
          ? roleInputsFrom(initial.roles)
          : [];
      const nextRoles =
        rolesReadOnly || dimension === null ? null : adminRolesFrom(answeredRoles, ranks);
      // Editing: what the form would send for the stored state untouched. Equal means nothing about roles or
      // ranks changed, so nothing about them is sent (a roles-less save of a name or a note must not rewrite —
      // or, for an empty set, wipe — the registration's roles). Creating has nothing stored to compare with.
      const storedRoles =
        initial && nextRoles
          ? adminRolesFrom(roleInputsFrom(initial.roles), initialRanks(roleCodes, initial.roles))
          : null;
      const adminRoles =
        nextRoles && storedRoles && JSON.stringify(nextRoles) === JSON.stringify(storedRoles)
          ? null
          : nextRoles;
      payload.admin = {
        display_name: displayName || null,
        admin_notes: adminNotes || null,
        status,
        balancer_status: balancerStatus,
        ...(takesReason ? { status_reason: statusReason.trim() } : {}),
        ...(adminRoles ? { roles: adminRoles } : {}),
        auth_user_id: authUserId ?? null
      };
    }

    try {
      await onSubmit(payload);
      // Submitted answers are no longer a draft. Deliberately not cleared on
      // cancel: from here an accidental close is indistinguishable from one.
      dropDraft(draftKey);
    } catch (error) {
      const mapped = fieldErrorsFrom(error, tErrors);
      if (mapped.stale) {
        // The schema moved under the registrant. Refetching it is the whole
        // recovery: the form re-renders against the new version, and the
        // answers they already typed survive in state.
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: tournamentQueryKeys.registrationForm(form.workspace_id, form.tournament_id)
          }),
          queryClient.invalidateQueries({
            queryKey: tournamentQueryKeys.registrationFormPublic(form.tournament_id)
          })
        ]);
        notify.error(t("registrationOrganizer.form.saveFailed"), {
          description: mapped.form ?? tErrors("form_version_stale")
        });
        return;
      }

      setServerErrors(mapped.fields);
      setShowErrors(true);
      // Land on the step the rejection belongs to; otherwise the message
      // renders on a step nobody is looking at.
      const rejected = Object.keys(mapped.fields);
      // The SAME step list `SchemaForm` renders, or the index would point into
      // a section the edit dialog dropped for having nothing writable on it.
      const target = schemaSteps(
        shownSchema,
        answers,
        isEditing ? (field) => lockedFields[field.key] === undefined : undefined
      ).findIndex((section) => section.fields.some((field) => rejected.includes(field.key)));
      // +1 in admin mode: the organizer step leads the schema's own.
      if (target >= 0) setStep(target + (isAdmin ? 1 : 0));
      // A field-less rejection stays with the host: all three wizards already
      // render one banner, and the admin table has none — so it gets a toast.
      if (mapped.form && isAdmin) notify.apiError(error, { title: t("registrationOrganizer.form.saveFailed") });
    }
  };

  /** Show this step's objections and put focus on the first of them. */
  const revealErrors = () => {
    setShowErrors(true);
    // Let the messages render before moving focus into one.
    requestAnimationFrame(() => {
      stepRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    });
  };

  /** A step picked on the indicator: `blocked` is where a forward jump stopped. */
  const selectStep = (target: number, blocked: boolean) => {
    setStep(target);
    if (blocked) revealErrors();
    else setShowErrors(false);
  };

  /** `finish` submits from any step — the admin footer's early Save. */
  const advance = async (state: SchemaFormFooterState, finish = state.isLast) => {
    if (state.stepError) {
      revealErrors();
      return;
    }
    if (!finish) {
      setShowErrors(false);
      setStep((current) => current + 1);
      return;
    }
    await submit();
  };

  const organizerPanel = (
    <div className="grid gap-4">
      <div className="space-y-2">
        <FieldLabel label={t("registrationOrganizer.form.linkedAccount")} />
        <AuthUserSearchCombobox
          value={authUserId}
          selectedLabel={authUserLabel}
          onSelect={handleSelectAuthUser}
        />
        <p className="text-xs leading-5 text-[color:var(--aqt-fg-muted)]">
          {t("registrationOrganizer.form.linkedAccountHint")}
        </p>
      </div>

      <TextField
        label={t("registrationOrganizer.form.displayName")}
        icon={<UserRound className="size-3.5 opacity-50" />}
        placeholder={t("registrationOrganizer.form.displayNamePlaceholder")}
        value={displayName}
        onChange={setDisplayName}
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <AdminStatusSelect
          t={tOrganizer}
          label={t("registrationOrganizer.form.registrationStatus")}
          value={status}
          onChange={changeStatus}
          options={STATUS_OPTIONS}
          custom={
            adminInitial?.status_meta?.kind === "custom"
              ? [{ value: adminInitial.status, name: adminInitial.status_meta.name }]
              : []
          }
        />
        <AdminStatusSelect
          t={tOrganizer}
          label={t("registrationOrganizer.form.balancerStatus")}
          value={balancerStatus}
          onChange={setBalancerStatus}
          options={BALANCER_STATUS_OPTIONS}
          custom={
            adminInitial?.balancer_status_meta?.kind === "custom"
              ? [
                  {
                    value: adminInitial.balancer_status,
                    name: adminInitial.balancer_status_meta.name
                  }
                ]
              : []
          }
        />
      </div>

      {takesReason ? (
        <TextField
          label={t("registrationOrganizer.form.statusReason")}
          value={statusReason}
          onChange={(next) => setStatusReason(next.slice(0, STATUS_REASON_MAX))}
        />
      ) : null}

      {roles.map((role) => {
        const accent = roleRankAccent(metadata, role.code);
        const rank = ranks[role.code] ?? null;
        return (
          <div key={role.code} className="min-w-0 space-y-2">
            {/* One rated role: the controls' own labels say it all, a header would only repeat "Rank". */}
            {onlyRole ? null : (
              <div className="flex items-center gap-1.5">
                <PlayerRoleIcon role={role.code} ontology={metadata} size={15} decorative />
                <span className="text-xs font-semibold" style={accentTextStyle(accent)}>
                  {nameOf(role)}
                </span>
              </div>
            )}
            <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_130px]">
              <RoleRankControls
                rankValue={rank}
                accent={accent}
                active
                disabled={rolesReadOnly}
                grid={divisionGrid}
                onClear={rank == null ? null : () => setRanks((prev) => ({ ...prev, [role.code]: null }))}
                onChange={(next) => setRanks((prev) => ({ ...prev, [role.code]: next }))}
              />
            </div>
          </div>
        );
      })}
      {rolesReadOnly && (
        <p className="text-label text-[color:var(--aqt-fg-dim)]">
          {t("registration.edit.rolesLocked")}
        </p>
      )}

      <TextField
        multiline
        label={t("registrationOrganizer.form.adminNotes")}
        icon={<BadgeInfo className="size-3.5 opacity-50" />}
        placeholder={t("registrationOrganizer.form.adminNotesPlaceholder")}
        value={adminNotes}
        onChange={setAdminNotes}
      />
    </div>
  );

  const footer = (state: SchemaFormFooterState) => (
    <>
      {showErrors && state.stepError && (
        <p role="alert" className="text-sm text-destructive">
          {state.stepError}
        </p>
      )}

      {subscriptionBlocked && (
        <p
          role="alert"
          className="rounded-lg border border-[color:color-mix(in_srgb,var(--aqt-rose)_30%,transparent)] bg-[color:color-mix(in_srgb,var(--aqt-rose)_12%,transparent)] p-2.5 text-xs leading-5 text-[color:var(--aqt-fg)]"
        >
          {t("common.subscription.registrationBlocked", {
            rule: subscriptionRule
          })}
        </p>
      )}

      <div className="flex items-center justify-between border-t border-[color:var(--aqt-border)] pt-4">
        <Button
          type="button"
          variant="outline"
          disabled={submitPending}
          onClick={() => {
            if (!state.canGoBack) {
              onCancel();
              return;
            }
            setShowErrors(false);
            setStep((current) => current - 1);
          }}
          className="text-[color:var(--aqt-fg-muted)]"
        >
          {state.canGoBack && <ArrowLeft className="size-3.5" aria-hidden />}
          {state.canGoBack
            ? isAdmin
              ? t("registrationOrganizer.form.back")
              : t("common.back")
              : isAdmin
                ? t("registrationOrganizer.form.cancel")
              : t("common.cancel")}
        </Button>

        <div className="flex items-center gap-2">
          {isAdmin && !state.isLast && (
            <Button
              type="button"
              variant="outline"
              onClick={() => void advance(state, true)}
              disabled={submitPending}
            >
              {initial ? t("registrationOrganizer.form.save") : t("registrationOrganizer.form.create")}
            </Button>
          )}

          <Button
            type="button"
            onClick={() => void advance(state)}
            disabled={submitPending || (state.isLast && subscriptionBlocked)}
          >
            {submitPending && <Spinner />}
            {state.isLast ? (
              isAdmin ? (
                initial ? (
                  t("registrationOrganizer.form.save")
                ) : (
                  t("registrationOrganizer.form.create")
                )
              ) : (
                t("common.submit")
              )
            ) : (
              <>
                {isAdmin ? t("registrationOrganizer.form.next") : t("common.next")}
                <ArrowRight className="size-3.5" aria-hidden />
              </>
            )}
          </Button>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex flex-col gap-4 focus-visible:outline-hidden" ref={stepRef} tabIndex={-1}>
      {!isAdmin && !hideTitle && (
        <h2 className="text-lg font-semibold text-[color:var(--aqt-fg)]">
          {tournamentName
            ? t("registration.wizard.titleFor", { name: tournamentName })
            : t("registration.wizard.title")}
        </h2>
      )}

      {!isAdmin && (
        <>
          <SubscriptionRuleNotice
            subscription={subscriptionQuery.data}
            requirement={form.subscription_requirement_json}
          />
          {/* Before the submit, on every step: the entry will carry a "late
              sign-up" mark, and nothing else about it changes. */}
          {lateSignUp && (
            <p
              role="status"
              className="rounded-lg border border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-2)] p-2.5 text-xs leading-5 text-[color:var(--aqt-fg)]"
            >
              {t("registration.reserve.lateNotice")}
            </p>
          )}
          {showsCarried && (
            <div className="grid justify-items-start gap-1 text-caption text-[color:var(--aqt-fg-muted)]">
              <p className="wrap-anywhere">
                {t("registration.previous.notice", {
                  tournament: carried.tournament_name,
                  date: format.dateTime(new Date(carried.submitted_at), { dateStyle: "medium" })
                })}
              </p>
              <Button type="button" variant="link" size="inline" onClick={startOver}>
                {t("registration.previous.startOver")}
              </Button>
            </div>
          )}
          {accounts.length === 0 && onLinkAccounts && (
            <RowButton
              onClick={onLinkAccounts}
              className="flex items-start gap-3 rounded-lg border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-overlay-2)] p-3 hover:bg-[color:var(--aqt-overlay-3)]"
            >
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-[color:var(--aqt-fg)]">
                  {t("registration.accounts.noAccountsHint")}
                </div>
                <div className="text-xs leading-5 text-[color:var(--aqt-fg-dim)]">
                  {t("registration.accounts.noAccountsHintDesc")}
                </div>
                <div className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[color:var(--aqt-fg)]">
                  {t("registration.accounts.noAccountsHintCta")}
                  <ArrowRight className="size-3" aria-hidden />
                </div>
              </div>
            </RowButton>
          )}
        </>
      )}

      <SchemaForm
        schema={shownSchema}
        answers={answers}
        onChange={updateAnswer}
        renderers={registrationRenderers}
        context={context}
        serverErrors={serverErrors}
        step={step}
        onStepChange={setStep}
        onStepSelect={selectStep}
        showErrors={showErrors}
        lockedFields={lockedFields}
        skipLockedSteps={isEditing}
        lead={isAdmin ? { label: t("registrationOrganizer.form.organizer"), content: organizerPanel } : undefined}
        footer={footer}
      />
    </div>
  );
}

function AdminStatusSelect({
  label,
  value,
  onChange,
  options,
  custom,
  t
}: Readonly<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
  custom: Array<{ value: string; name: string }>;
  t: ReturnType<typeof useTranslations<"registrationOrganizer">>;
}>) {
  const statusName = (status: string) => {
    const key = BUILTIN_STATUS_MESSAGE_KEYS[status]?.label;
    return key ? t(`status.${key}` as Parameters<typeof t>[0]) : status;
  };
  return (
    <div className="space-y-2">
      <FieldLabel label={label} icon={<BadgeInfo className="size-3.5 opacity-50" />} />
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger variant="surface">
          <SelectValue placeholder={t("form.select", { label: label.toLowerCase() })} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {statusName(option)} · {t("form.system")}
            </SelectItem>
          ))}
          {custom.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.name} · {t("form.custom")}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
