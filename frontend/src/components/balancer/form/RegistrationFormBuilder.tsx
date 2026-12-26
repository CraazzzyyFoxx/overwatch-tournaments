"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DndContext, closestCenter, type DragEndEvent } from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { AlertCircle, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import SchemaForm from "@/components/forms/SchemaForm";
import type { FieldRendererContext } from "@/components/forms/types";
import { SaveBar } from "@craazzzyyfoxx/admin-kit/kit/SaveBar";
import { EmptyNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { SortableGrip, useSortableRow } from "@/components/kit/SortableRows";
import { eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { registrationRenderers } from "@/components/registration/registrationRenderers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { PageStateCard } from "@/components/ui/page-state-card";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useDragSensors } from "@/hooks/useDragSensors";
import { defaultFormSchema } from "@/lib/forms/default-schema";
import { fieldErrorsFrom } from "@/lib/forms/form-errors";
import { makeUniqueFieldKey } from "@/lib/forms/keys";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { toRegistrationFormUpsert } from "@/lib/registration/form-upsert";
import { cn } from "@/lib/utils";
import { WordedError } from "@/lib/worded-error";
import adminService from "@/services/admin.service";
import balancerAdminService from "@/services/balancer-admin.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { AdminRegistrationForm } from "@/types/balancer-admin.types";
import type { DisciplineMetadata } from "@/types/discipline.types";
import type { FieldKind, FormField, FormSchema } from "@/types/forms.types";

import { AddFieldMenu, newBuiltinField, newCustomField } from "./_components/AddFieldMenu";
import { FieldEditor } from "./_components/FieldEditor";
import type { SubroleCatalogByRole } from "./_components/RolesParamsEditor";
import { FIELD_DRAG_PREFIX, SECTION_DRAG_PREFIX, SectionList } from "./_components/SectionList";
import { TemplateMenu } from "./_components/TemplateMenu";
import {
  appendField,
  blockedFieldKeys,
  earlierFields,
  fieldDisplayLabel,
  fieldKeyAtSchemaPath,
  flatFields,
  moveFieldOnto,
  moveFieldToSection,
  pruneStrandedConditions,
  removeField,
  renameField,
  replaceField,
  sanitizeSchema
} from "./_components/schemaEdits";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";
import { useUnsavedReporter } from "@/components/kit/SettingsContinuation";

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

function FieldRow({
  field,
  label,
  selected,
  invalid,
  onSelect,
  onDelete
}: Readonly<{
  field: FormField;
  label: string;
  selected: boolean;
  invalid: boolean;
  onSelect: () => void;
  onDelete: () => void;
}>) {
  const t = useTranslations("registrationFormAdmin.builder");
  const tKinds = useTranslations("registrationFormAdmin.kinds");
  const { ref, style, handleProps, isDragging } = useSortableRow(`${FIELD_DRAG_PREFIX}${field.key}`);

  // One owner for the row's states, as in `SectionList`: the select button
  // covers the row, the grip and the delete button sit above it.
  return (
    <li
      ref={ref}
      style={style}
      className={cn(
        "relative flex items-center gap-2 rounded-lg border px-2 py-1.5",
        selected ? "border-primary/40" : "border-border/60",
        invalid && "border-destructive/50 bg-destructive/5",
        isDragging && "opacity-90"
      )}
    >
      <SortableGrip
        className="relative z-10"
        handleProps={handleProps}
        label={t("reorderField", { field: label })}
      />
      {/* The save bar says "fix the highlighted questions", so the highlight
          cannot be a border tint alone — colour is never the only cue. */}
      {invalid && (
        <AlertCircle
          role="img"
          aria-label={t("needsFix")}
          className="size-3.5 shrink-0 text-destructive"
        />
      )}
      <RowButton
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className="absolute inset-0 rounded-[inherit]"
      >
        <span className="sr-only">{label}</span>
      </RowButton>
      <span className="pointer-events-none relative min-w-0 flex-1">
        <span aria-hidden className="block truncate text-sm font-medium">
          {label}
        </span>
        <span className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="font-mono text-xs text-muted-foreground">{field.key}</span>
          {field.kind === "builtin" ? null : (
            <Badge variant="outline">{tKinds(field.kind)}</Badge>
          )}
          {field.required && <Badge variant="outline">{t("requiredBadge")}</Badge>}
          {field.visibility === "organizers" && (
            <Badge variant="outline">{t("organizersBadge")}</Badge>
          )}
          {field.visible_when && <Badge variant="outline">{t("conditionalBadge")}</Badge>}
        </span>
      </span>
      <Button
        variant="ghost"
        size="icon"
        className="relative z-10 size-7 shrink-0"
        aria-label={t("deleteField", { field: label })}
        onClick={onDelete}
      >
        <Trash2 className="size-3.5" aria-hidden />
      </Button>
    </li>
  );
}

export interface SchemaEditorProps {
  schema: FormSchema;
  onChange: (next: FormSchema) => void;
  /** Workspace `PlayerSubRole` rows, grouped by role — the `roles` params
   *  editor keys its chips by row id, the preview only needs slug/label. */
  subroleCatalog: SubroleCatalogByRole;
  catalogLoading?: boolean;
  /** `schema_invalid` rejections, already resolved from path to field key. */
  fieldErrors: Record<string, string>;
  /** Template menu, save-as, anything the owning screen puts above the tabs. */
  toolbar?: ReactNode;
  /** The owner game's scoped metadata, for the preview's role blocks; `null` until the owner resolves. */
  metadata?: DisciplineMetadata | null;
}

/**
 * The questionnaire itself: sections on the rail, that section's questions in
 * the pane, one question's settings under them, and a read-only preview.
 *
 * Owns no persistence — a tournament's form and a workspace template are the
 * same document written to different endpoints, and the difference is the save
 * button, not the editor.
 *
 * The server's schema invariants are made UNREACHABLE here rather than reported
 * after the fact: a builtin whose visibility the catalog fixes gets a disabled
 * selector, a `visible_when` only ever lists earlier fields, a reorder that
 * would strand a condition clears it and says so, and a custom key is derived
 * from the label once and then locked.
 */
export function SchemaEditor({
  schema,
  onChange,
  subroleCatalog,
  catalogLoading = false,
  fieldErrors,
  toolbar,
  metadata = null
}: Readonly<SchemaEditorProps>) {
  const t = useTranslations("registrationFormAdmin.builder");
  const tBuiltins = useTranslations("registrationFormAdmin.builtins");
  const tFormErrors = useTranslations("forms.errors");
  const panelIds = useId();

  const [sectionKey, setSectionKey] = useState<string | null>(null);
  const [fieldKey, setFieldKey] = useState<string | null>(null);
  /** Custom fields whose key is still derived from the label. Emptied one field
   *  at a time, the first time the label leaves the box with text in it. */
  const [unlockedKeys, setUnlockedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [previewStep, setPreviewStep] = useState(0);

  const sensors = useDragSensors({ distance: 5, keyboard: true });

  const section = schema.sections.find((entry) => entry.key === sectionKey) ?? schema.sections[0];
  const field = section?.fields.find((entry) => entry.key === fieldKey) ?? null;
  const usedKeys = useMemo(() => new Set(flatFields(schema).map((entry) => entry.key)), [schema]);
  const invalidKeys = useMemo(() => blockedFieldKeys(schema), [schema]);

  /** Apply an edit; `prune` for the structural ones, which can strand a condition. */
  const commit = (next: FormSchema, prune = false) => {
    if (!prune) {
      onChange(next);
      return;
    }
    const { schema: pruned, cleared } = pruneStrandedConditions(next);
    if (cleared.length > 0) {
      const names = cleared
        .map((key) => flatFields(pruned).find((entry) => entry.key === key))
        .filter((entry): entry is FormField => entry !== undefined)
        .map((entry) => `\u201c${fieldDisplayLabel(entry, tBuiltins)}\u201d`);
      notify.warning(t("strandedCleared", { fields: names.join(", ") }));
    }
    onChange(pruned);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (!overId || activeId === overId) return;

    if (activeId.startsWith(SECTION_DRAG_PREFIX)) {
      if (!overId.startsWith(SECTION_DRAG_PREFIX)) return;
      const keys = schema.sections.map((entry) => entry.key);
      const from = keys.indexOf(activeId.slice(SECTION_DRAG_PREFIX.length));
      const to = keys.indexOf(overId.slice(SECTION_DRAG_PREFIX.length));
      if (from === -1 || to === -1) return;
      commit({ ...schema, sections: arrayMove(schema.sections, from, to) }, true);
      return;
    }

    const moved = activeId.slice(FIELD_DRAG_PREFIX.length);
    if (overId.startsWith(SECTION_DRAG_PREFIX)) {
      commit(moveFieldToSection(schema, moved, overId.slice(SECTION_DRAG_PREFIX.length)), true);
      return;
    }
    commit(moveFieldOnto(schema, moved, overId.slice(FIELD_DRAG_PREFIX.length)), true);
  };

  const addSection = () => {
    // Section keys answer to the same `KEY_PATTERN` and are never typed by
    // hand, so the field-key factory generates them too. Its reserved-namespace
    // guard is a harmless superset here — "section" is not a builtin key.
    const key = makeUniqueFieldKey(
      "section",
      schema.sections.map((entry) => entry.key)
    );
    commit({
      ...schema,
      sections: [...schema.sections, { key, title: null, description: null, fields: [] }]
    });
    setSectionKey(key);
    setFieldKey(null);
  };

  const deleteSection = (key: string) => {
    commit({ ...schema, sections: schema.sections.filter((entry) => entry.key !== key) }, true);
    if (sectionKey === key) setSectionKey(null);
  };

  const patchSection = (key: string, updates: { title?: string | null; description?: string | null }) =>
    commit({
      ...schema,
      sections: schema.sections.map((entry) => (entry.key === key ? { ...entry, ...updates } : entry))
    });

  const addBuiltin = (key: string) => {
    if (!section) return;
    commit(appendField(schema, section.key, newBuiltinField(key)));
    setFieldKey(key);
  };

  const addCustom = (kind: FieldKind) => {
    if (!section) return;
    const created = newCustomField(kind, usedKeys);
    commit(appendField(schema, section.key, created));
    setFieldKey(created.key);
    setUnlockedKeys((previous) => new Set(previous).add(created.key));
  };

  const deleteField = (key: string) => {
    commit(removeField(schema, key), true);
    if (fieldKey === key) setFieldKey(null);
    setUnlockedKeys((previous) => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  };

  /**
   * Derive the answer key from the label, once.
   *
   * Runs when the label box is left. A still-empty label leaves the key
   * provisional rather than freezing the placeholder one: the organizer has not
   * named the question yet, and the key is what every stored answer is filed
   * under.
   */
  const commitKey = () => {
    if (!field || !unlockedKeys.has(field.key)) return;
    const label = (field.label ?? "").trim();
    if (!label) return;
    setUnlockedKeys((previous) => {
      const next = new Set(previous);
      next.delete(field.key);
      return next;
    });
    const derived = makeUniqueFieldKey(
      label,
      flatFields(schema)
        .filter((entry) => entry.key !== field.key)
        .map((entry) => entry.key)
    );
    if (derived === field.key) return;
    commit(renameField(schema, field.key, derived));
    setFieldKey(derived);
  };

  const previewContext = useMemo<FieldRendererContext>(
    () => ({
      mode: "public",
      accounts: [],
      subroleCatalog,
      heroes: [],
      metadata,
      lockedRole: null,
      subscription: null,
      t: tFormErrors
    }),
    [subroleCatalog, metadata, tFormErrors]
  );

  return (
    <Tabs defaultValue="edit" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {toolbar}
        {/* Edit ⇄ preview is a mode of this form, not navigation: it sits at
            the end of the form's own toolbar so it does not read as a third
            row of tabs under the routed ones. `Tabs` because it owns panels. */}
        <TabsList variant="pill" className="ml-auto">
          <TabsTrigger value="edit">{t("editTab")}</TabsTrigger>
          <TabsTrigger value="preview">{t("previewTab")}</TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="edit" className="m-0">
        {/* An explicit `id`: without one dnd-kit numbers its keyboard
            instructions from a module counter that server and client disagree
            on, and every grip's `aria-describedby` ends up dangling. */}
        <DndContext
          id={panelIds}
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <div className="flex flex-col gap-4 md:flex-row md:items-start">
            <SectionList
              sections={schema.sections}
              selectedKey={section?.key ?? ""}
              onSelect={(key) => {
                setSectionKey(key);
                setFieldKey(null);
              }}
              onAdd={addSection}
              onDelete={deleteSection}
            />

            <Card className="min-w-0 flex-1 p-4">
              {section ? (
                <div className="grid gap-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor="registration-section-title" className="text-xs">
                        {t("sectionTitle")}
                      </Label>
                      <Input
                        id="registration-section-title"
                        value={section.title ?? ""}
                        placeholder={t("sectionTitlePlaceholder")}
                        onChange={(event) =>
                          patchSection(section.key, { title: event.target.value || null })
                        }
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="registration-section-description" className="text-xs">
                        {t("sectionDescription")}
                      </Label>
                      <Input
                        id="registration-section-description"
                        value={section.description ?? ""}
                        placeholder={t("sectionDescriptionPlaceholder")}
                        onChange={(event) =>
                          patchSection(section.key, { description: event.target.value || null })
                        }
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <h3 className={cn(eyebrowClass("muted"), "flex flex-wrap items-baseline gap-x-2")}>
                      {t("questions")}
                      <span className="font-normal normal-case tracking-normal">
                        {t("fieldCount", { count: section.fields.length })}
                      </span>
                    </h3>
                    <AddFieldMenu
                      usedKeys={usedKeys}
                      onAddBuiltin={addBuiltin}
                      onAddCustom={addCustom}
                    />
                  </div>

                  <SortableContext
                    items={section.fields.map((entry) => `${FIELD_DRAG_PREFIX}${entry.key}`)}
                    strategy={verticalListSortingStrategy}
                  >
                    <ul role="list" className="flex flex-col gap-1.5">
                      {section.fields.map((entry) => (
                        <FieldRow
                          key={entry.key}
                          field={entry}
                          label={fieldDisplayLabel(entry, tBuiltins)}
                          selected={entry.key === field?.key}
                          invalid={invalidKeys.has(entry.key) || fieldErrors[entry.key] !== undefined}
                          onSelect={() => setFieldKey(entry.key)}
                          onDelete={() => deleteField(entry.key)}
                        />
                      ))}
                    </ul>
                  </SortableContext>

                  {section.fields.length === 0 && (
                    <EmptyNote title={t("emptySection")}>{t("emptySectionHint")}</EmptyNote>
                  )}

                  {field && (
                    /* The settings of one question, named: the pane holds a
                       growing list above it, and a panel that says nothing
                       about what it edits makes a row click look like a no-op. */
                    <section
                      aria-labelledby={`${panelIds}-field`}
                      className="grid gap-3 rounded-lg border bg-muted/20 p-3"
                    >
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <h3 id={`${panelIds}-field`} className="text-sm font-medium">
                          {fieldDisplayLabel(field, tBuiltins)}
                        </h3>
                        {/* An unnamed custom question already shows its key as
                            the heading; twice is noise. */}
                        {fieldDisplayLabel(field, tBuiltins) === field.key ? null : (
                          <span className="font-mono text-xs text-muted-foreground">
                            {field.key}
                          </span>
                        )}
                      </div>
                      <FieldEditor
                        key={field.key}
                        field={field}
                        earlierFields={earlierFields(schema, field.key)}
                        keyLocked={!unlockedKeys.has(field.key)}
                        serverError={fieldErrors[field.key] ?? null}
                        catalog={subroleCatalog}
                        ontology={metadata}
                        catalogLoading={catalogLoading}
                        onChange={(next) => commit(replaceField(schema, field.key, next))}
                        onCommitKey={commitKey}
                      />
                    </section>
                  )}
                </div>
              ) : null}
            </Card>
          </div>
        </DndContext>
      </TabsContent>

      <TabsContent value="preview" className="m-0">
        <Card className="grid gap-3 p-4">
          <p className="text-xs text-muted-foreground">{t("previewNote")}</p>
          <SchemaForm
            readOnly
            schema={schema}
            answers={{}}
            onChange={() => undefined}
            renderers={registrationRenderers}
            context={previewContext}
            serverErrors={{}}
            step={previewStep}
            onStepChange={setPreviewStep}
            onStepSelect={setPreviewStep}
            showErrors={false}
            footer={({ canGoBack, isLast }) => (
              <div className="flex items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!canGoBack}
                  onClick={() => setPreviewStep((current) => Math.max(0, current - 1))}
                >
                  {t("previewBack")}
                </Button>
                {isLast ? (
                  <p className="text-xs text-muted-foreground">{t("previewEnd")}</p>
                ) : (
                  <Button size="sm" onClick={() => setPreviewStep((current) => current + 1)}>
                    {t("previewNext")}
                  </Button>
                )}
              </div>
            )}
          />
        </Card>
      </TabsContent>
    </Tabs>
  );
}

// ---------------------------------------------------------------------------
// The tournament's own questionnaire
// ---------------------------------------------------------------------------

/** The workspace sub-role catalog, grouped the way both the params editor and
 *  the preview renderers want it. */
export function useSubroleCatalog(workspaceId: number | null, discipline: string | null) {
  const catalogQuery = useQuery({
    queryKey: adminQueryKeys.playerSubRoles(workspaceId, discipline),
    queryFn: ({ signal }) => adminService.getPlayerSubRoles({ workspace_id: workspaceId as number, discipline: discipline! }, signal),
    enabled: workspaceId !== null && discipline !== null
  });

  const catalog = useMemo<SubroleCatalogByRole>(() => {
    const grouped: SubroleCatalogByRole = {};
    for (const row of catalogQuery.data ?? []) {
      (grouped[row.role] ??= []).push({ id: row.id, slug: row.slug, label: row.label });
    }
    return grouped;
  }, [catalogQuery.data]);

  return { catalog, loading: catalogQuery.isLoading };
}

/**
 * The questionnaire: what a registrant is asked, and what they may answer.
 *
 * Nothing that decides who gets in lives here. Admission rules, the public-page
 * display and the bench size are the Settings rail's (`settings/admission`,
 * `settings/registration`, `settings/roster`) — they are tournament policy, and
 * holding them inside a field builder is what made this one screen answer four
 * unrelated questions under headings joined by "and".
 *
 * The save still sends the WHOLE form: the upsert is a full replace, so the
 * policy fields are echoed back from `toRegistrationFormUpsert`.
 */
export default function RegistrationFormBuilder({
  tournamentId,
  identityProvider,
  identityProviderError,
  onRetryIdentityProvider
}: Readonly<{
  tournamentId: number | null;
  identityProvider?: string;
  identityProviderError?: Error | null;
  onRetryIdentityProvider?: () => void;
}>) {
  const reportUnsaved = useUnsavedReporter();
  const t = useTranslations("registrationFormAdmin.page");
  const tBuilder = useTranslations("registrationFormAdmin.builder");
  const tErrors = useTranslations("forms.errors");
  const describeError = useDescribeError();

  const queryClient = useQueryClient();
  const currentWorkspaceId = useWorkspaceStore((state) => state.currentWorkspaceId);

  /** `null` means untouched: the editor renders the server's schema until the
   *  organizer changes something, so a background refetch cannot clobber edits
   *  and no effect copies query data into state. */
  const [draft, setDraft] = useState<FormSchema | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);

  const formQuery = useQuery({
    queryKey: balancerQueryKeys.registrationForm(tournamentId),
    queryFn: () => balancerAdminService.getRegistrationForm(tournamentId as number),
    enabled: tournamentId !== null,
    // This page is a long-lived editor; a background refetch must not clobber
    // the admin's unsaved edits.
    refetchOnWindowFocus: false
  });

  // The form's own workspace wins: a superuser may be looking at a tournament
  // that is not in the workspace their sidebar has selected.
  const workspaceId = formQuery.data?.workspace_id ?? currentWorkspaceId ?? null;
  const owner = useQuery({
    queryKey: adminQueryKeys.tournament(tournamentId),
    queryFn: ({ signal }) => adminService.getTournament(tournamentId!, signal),
    enabled: tournamentId !== null
  });
  const { catalog, loading: catalogLoading } = useSubroleCatalog(workspaceId, owner.data?.discipline ?? null);
  const metadata = useDisciplineMetadata(
    workspaceId ?? "all",
    workspaceId !== null ? (owner.data?.discipline ?? null) : null
  );

  // A known tournament's default must wait for its owner metadata. A saved
  // questionnaire is already authoritative and does not need that lookup.
  const serverSchema = useMemo(
    () =>
      formQuery.data?.form_schema ??
      (formQuery.isSuccess && identityProvider ? defaultFormSchema(identityProvider) : null),
    [formQuery.data, formQuery.isSuccess, identityProvider]
  );
  const schema = draft ?? serverSchema;
  const blocked = useMemo(() => (schema ? blockedFieldKeys(schema) : new Set<string>()), [schema]);

  const saveMutation = useMutation({
    mutationFn: (payload: FormSchema) => {
      if (!tournamentId) throw new WordedError(t("noTournamentError"));
      if (!serverSchema) throw new WordedError(t("loadError.fallback"));
      return balancerAdminService.upsertRegistrationForm(tournamentId, {
        // The upsert is a full replace, so the policy fields this page no
        // longer shows travel back untouched from the saved form. Editing a
        // question must not reset the admission rules.
        ...toRegistrationFormUpsert(formQuery.data, identityProvider),
        form_schema: payload
      });
    },
    onSuccess: async (updated: AdminRegistrationForm) => {
      queryClient.setQueryData(balancerQueryKeys.registrationForm(tournamentId), updated);
      await queryClient.invalidateQueries({
        queryKey: balancerQueryKeys.registrationForm(tournamentId)
      });
      setDraft(null);
      setFieldErrors({});
      setSaveError(null);
      notify.success(t("savedToast"));
    },
    meta: { suppressErrorToast: true },
    onError: (error, payload) => {
      const { fields } = fieldErrorsFrom(error, tErrors);
      const byKey: Record<string, string> = {};
      // The bar says what no field shows.
      let unplaced = Object.keys(fields).length === 0;
      for (const [path, message] of Object.entries(fields)) {
        // `schema_invalid` files its rejection under a schema PATH. Resolved to
        // the field it names, it lands under the control that caused it; the
        // path travels with it because it is the server's own vocabulary.
        const key = fieldKeyAtSchemaPath(payload, path);
        if (key) byKey[key] = `${message} (${path})`;
        else unplaced = true;
      }
      setFieldErrors(byKey);
      setSaveError(unplaced ? describeError(error).message : null);
    }
  });

  if (!tournamentId) {
    return (
      <PageStateCard
        state="empty"
        title={t("noTournament.title")}
        description={t("noTournament.description")}
      />
    );
  }

  const loadError = formQuery.error ?? (!serverSchema ? identityProviderError : null);
  if (loadError) {
    return (
      <PageStateCard
        state="error"
        title={t("loadError.title")}
        error={[formQuery.error, identityProviderError]}
        onAction={formQuery.isError ? () => void formQuery.refetch() : onRetryIdentityProvider}
      />
    );
  }

  // Avoid flashing the default questionnaire while the saved one is loading —
  // skeletons in the editor's own shape, so nothing jumps when it arrives.
  if (!schema) {
    return (
      <div role="status" className="flex flex-col gap-4 md:flex-row md:items-start">
        <span className="sr-only">{t("loading")}</span>
        <Skeleton aria-hidden className="h-64 w-full shrink-0 rounded-xl md:w-64" />
        <Skeleton aria-hidden className="h-64 min-w-0 flex-1 rounded-xl" />
      </div>
    );
  }

  const saved = formQuery.data ?? null;
  const stale = saved?.stale_registrations ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <SchemaEditor
        schema={schema}
        onChange={setDraft}
        subroleCatalog={catalog}
        catalogLoading={catalogLoading}
        metadata={metadata.data ?? null}
        fieldErrors={fieldErrors}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            {saved && (
              <Badge variant="outline">
                {tBuilder("version", { number: saved.version_number })}
              </Badge>
            )}
            {stale > 0 && (
              <Badge tone="warning" title={tBuilder("staleHint")}>
                {tBuilder("stale", { count: stale })}
                {/* The `title` is pointer-only; the reason has to reach a
                    screen reader too. */}
                <span className="sr-only"> {tBuilder("staleHint")}</span>
              </Badge>
            )}
            <TemplateMenu
              workspaceId={workspaceId}
              tournamentId={tournamentId}
              discipline={owner.data?.discipline ?? null}
              dirty={draft !== null}
              onLoad={setDraft}
            />
          </div>
        }
      />

      {/* The shared bar. Shown while dirty like every settings section — and
          also for a tournament with no saved form, where "Create form" must be
          reachable before any edit; the navigation guard stays off in that
          untouched state so the page does not prompt on every tab switch. */}
      <SaveBar
        onDirtyChange={reportUnsaved}
        dirty={draft !== null || saved === null}
        guardNavigation={draft !== null}
        summary={draft !== null ? t("unsavedChanges") : ""}
        error={blocked.size > 0 ? tBuilder("blocked") : saveError}
        saving={saveMutation.isPending}
        primaryLabel={saved ? t("saveChanges") : t("createForm")}
        onDiscard={() => {
          setDraft(null);
          setFieldErrors({});
          setSaveError(null);
        }}
        onSave={() => {
          if (blocked.size > 0) return;
          setSaveError(null);
          saveMutation.mutate(sanitizeSchema(schema));
        }}
      />
    </div>
  );
}
