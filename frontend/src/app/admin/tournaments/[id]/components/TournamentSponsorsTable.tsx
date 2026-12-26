"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { columnMeta, createKebabColumn, DataTable } from "@craazzzyyfoxx/admin-kit/data-table";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { onEntityDialogClose } from "@/components/admin/CatalogToolbarActions";
import { EditableAvatar } from "@/components/ui/editable-avatar";
import { NumberInput } from "@/components/ui/number-input";
import { hasUnsavedChanges } from "@/lib/form-change";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { invalidateTournamentWorkspace } from "@/lib/tournament/workspace-query-keys";
import { MAX_AVATAR_BYTES } from "@/lib/uploads";
import adminService from "@/services/admin.service";
import type { TournamentSponsor } from "@/types/tournament.types";
import { validationFieldErrors } from "./links-tab/model";

interface SponsorForm {
  name: string;
  label: string;
  url: string;
  sort_order: number;
  /** What the frame shows: the stored logo, or the picked file's object URL. */
  logo_url: string | null;
  /** A picked logo: it goes up once the sponsor is saved. */
  logoFile: File | null;
}

const FORM_FIELDS = ["name", "label", "url", "sort_order"] as const;
const MAX_TEXT = 100;
const MAX_SORT_ORDER = 10_000;

function sponsorForm(sponsor: TournamentSponsor | null, sponsors: readonly TournamentSponsor[]): SponsorForm {
  return {
    name: sponsor?.name ?? "",
    label: sponsor?.label ?? "",
    url: sponsor?.url ?? "",
    // A new sponsor goes last.
    sort_order: sponsor?.sort_order ?? Math.max(-1, ...sponsors.map((row) => row.sort_order)) + 1,
    logo_url: sponsor?.logo_url ?? null,
    logoFile: null
  };
}

/**
 * The tournament's sponsors. A logo travels as multipart to a sponsor that already has an id: picked in the row it
 * saves at once, like the tournament's own cover and logo; picked in the dialog it follows the sponsor's own save.
 */
export function TournamentSponsorsTable({
  tournamentId,
  sponsors,
  disabled
}: Readonly<{
  tournamentId: number;
  sponsors: TournamentSponsor[];
  disabled: boolean;
}>) {
  const t = useTranslations("adminTournament.sponsors");
  const queryClient = useQueryClient();
  const describeError = useDescribeError();
  const [editing, setEditing] = useState<TournamentSponsor | "new" | null>(null);
  const [deleting, setDeleting] = useState<TournamentSponsor | null>(null);
  const [form, setForm] = useState<SponsorForm>(() => sponsorForm(null, sponsors));

  const refresh = () => invalidateTournamentWorkspace(queryClient, tournamentId);
  const edited = editing === "new" ? null : editing;

  const preview = form.logoFile && form.logo_url;
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview]
  );

  const {
    mutate: changeLogo,
    variables: logoChange,
    isPending: logoPending
  } = useMutation({
    meta: { errorTitle: t("logoError"), errorRow: ({ id }: { id: number }) => id },
    mutationFn: ({ id, file }: { id: number; file: File | null }) =>
      file ? adminService.uploadSponsorLogo(id, file) : adminService.deleteSponsorLogo(id),
    onSuccess: refresh
  });
  const save = useMutation({
    // The dialog says it, by field where the server named one.
    meta: { suppressErrorToast: true },
    mutationFn: () => {
      const data = {
        name: form.name.trim(),
        label: form.label.trim() || null,
        url: form.url.trim() || null,
        sort_order: form.sort_order
      };
      return edited
        ? adminService.updateSponsor(edited.id, data)
        : adminService.createSponsor(tournamentId, data);
    },
    onSuccess: ({ id }) => {
      // On its own, not awaited by the save: a refused file must not make the form create the sponsor twice.
      if (form.logoFile || (edited?.logo_url && !form.logo_url)) {
        changeLogo({ id, file: form.logoFile });
      }
      refresh();
      setEditing(null);
      notify.success(t("saved"));
    }
  });
  const remove = useMutation({
    meta: { errorTitle: t("deleteError"), errorRow: (id: number) => id },
    mutationFn: (id: number) => adminService.deleteSponsor(id),
    onSuccess: () => {
      refresh();
      setDeleting(null);
      notify.success(t("deleted"));
    }
  });

  const { reset: resetSave } = save;
  const columns = useMemo<ColumnDef<TournamentSponsor>[]>(() => {
    const open = (sponsor: TournamentSponsor) => {
      resetSave();
      setForm(sponsorForm(sponsor, []));
      setEditing(sponsor);
    };
    return [
      {
        id: "logo",
        header: t("logo"),
        size: 152,
        enableSorting: false,
        cell: ({ row: { original: sponsor } }) => (
          <EditableAvatar
            src={sponsor.logo_url}
            name={sponsor.name}
            width={128}
            size={48}
            fit="contain"
            shape="rounded"
            editable={!disabled}
            busy={logoPending && logoChange?.id === sponsor.id}
            maxSizeBytes={MAX_AVATAR_BYTES}
            labels={{ change: t("changeLogo", { name: sponsor.name }) }}
            onSelectFile={(file) => changeLogo({ id: sponsor.id, file })}
            onDelete={() => changeLogo({ id: sponsor.id, file: null })}
            onError={(message) => notify.error(message)}
          />
        )
      },
      { accessorKey: "name", header: t("name") },
      { accessorKey: "label", header: t("label") },
      {
        accessorKey: "url",
        header: t("url"),
        cell: ({ row: { original: sponsor } }) =>
          sponsor.url ? (
            <a
              href={sponsor.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-full items-center gap-1 text-primary underline-offset-4 hover:underline"
            >
              <span className="truncate">{sponsor.url}</span>
              <ExternalLink aria-hidden className="size-3.5 shrink-0" />
            </a>
          ) : null,
        meta: columnMeta<TournamentSponsor>({ className: "max-w-[18rem]" })
      },
      {
        accessorKey: "sort_order",
        header: t("order"),
        size: 80,
        meta: columnMeta<TournamentSponsor>({ align: "right", numeric: true })
      },
      createKebabColumn<TournamentSponsor>(
        (sponsor) => [
          { label: t("edit"), icon: Pencil, hidden: disabled, onSelect: () => open(sponsor) },
          {
            label: t("delete"),
            icon: Trash2,
            destructive: true,
            hidden: disabled,
            onSelect: () => setDeleting(sponsor)
          }
        ],
        { rowLabel: (sponsor) => sponsor.name }
      )
    ];
  }, [t, disabled, changeLogo, logoChange, logoPending, resetSave]);

  const fieldErrors = validationFieldErrors(save.error, FORM_FIELDS);

  return (
    <>
      <DataTable
        framed={false}
        fillViewport={false}
        paging="all"
        rows={sponsors}
        columns={columns}
        getRowId={(sponsor) => String(sponsor.id)}
        emptyMessage={t("empty")}
        commands={[
          {
            id: "add",
            label: t("add"),
            icon: Plus,
            primary: true,
            hidden: disabled,
            onSelect: () => {
              resetSave();
              setForm(sponsorForm(null, sponsors));
              setEditing("new");
            }
          }
        ]}
      />

      <EntityFormDialog
        open={editing !== null}
        onOpenChange={onEntityDialogClose(() => setEditing(null))}
        title={edited ? t("editTitle") : t("add")}
        description={t("dialogDescription")}
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
        isSubmitting={save.isPending}
        submittingLabel={t("saving")}
        errorMessage={
          save.error && Object.keys(fieldErrors).length === 0 ? describeError(save.error).message : undefined
        }
        fieldErrors={fieldErrors}
        isDirty={editing !== null && hasUnsavedChanges(form, sponsorForm(edited, sponsors))}
      >
        <SponsorFields form={form} onChange={setForm} errors={fieldErrors} />
      </EntityFormDialog>

      {deleting ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleting(null)}
          onConfirm={() => remove.mutate(deleting.id)}
          pending={remove.isPending}
          intent={{
            title: t("deleteTitle"),
            description: t("deleteDescription", { name: deleting.name }),
            confirmLabel: t("delete"),
            tone: "danger"
          }}
        />
      ) : null}
    </>
  );
}

function SponsorFields({
  form,
  onChange,
  errors
}: Readonly<{
  form: SponsorForm;
  onChange: (next: SponsorForm) => void;
  errors: Record<string, string>;
}>) {
  const t = useTranslations("adminTournament.sponsors");
  const formId = useId();
  const control = (field: (typeof FORM_FIELDS)[number]) => ({
    id: `${formId}-${field}`,
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? `${formId}-${field}-error` : undefined
  });
  const error = (field: (typeof FORM_FIELDS)[number]) =>
    errors[field] ? (
      <p id={`${formId}-${field}-error`} className="text-xs text-destructive">
        {errors[field]}
      </p>
    ) : null;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor={`${formId}-name`}>{t("name")}</Label>
        <Input
          {...control("name")}
          value={form.name}
          maxLength={MAX_TEXT}
          required
          onChange={(event) => onChange({ ...form, name: event.target.value })}
        />
        {error("name")}
      </div>
      <div className="space-y-2">
        <Label>{t("logo")}</Label>
        <EditableAvatar
          src={form.logo_url}
          width={160}
          size={64}
          fit="contain"
          shape="rounded"
          maxSizeBytes={MAX_AVATAR_BYTES}
          labels={{ change: t("logo") }}
          onSelectFile={(file) =>
            onChange({ ...form, logoFile: file, logo_url: URL.createObjectURL(file) })
          }
          onDelete={() => onChange({ ...form, logoFile: null, logo_url: null })}
          onError={(message) => notify.error(message)}
        />
        <p className="text-xs text-muted-foreground">{t("logoHelp")}</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${formId}-label`}>{t("label")}</Label>
        <Input
          {...control("label")}
          value={form.label}
          maxLength={MAX_TEXT}
          placeholder={t("labelPlaceholder")}
          onChange={(event) => onChange({ ...form, label: event.target.value })}
        />
        {error("label")}
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${formId}-url`}>{t("url")}</Label>
        <Input
          {...control("url")}
          type="url"
          value={form.url}
          placeholder="https://example.com"
          onChange={(event) => onChange({ ...form, url: event.target.value })}
        />
        {error("url")}
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${formId}-sort_order`}>{t("order")}</Label>
        <NumberInput
          {...control("sort_order")}
          value={form.sort_order}
          min={0}
          max={MAX_SORT_ORDER}
          integer
          className="w-32"
          onValueChange={(value) => onChange({ ...form, sort_order: value ?? 0 })}
        />
        {error("sort_order")}
      </div>
    </div>
  );
}
