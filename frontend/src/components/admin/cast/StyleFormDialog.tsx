"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import FieldShell from "@/components/forms/FieldShell";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { BLANK_DOCUMENT, TEMPLATE_DOCUMENT, themeDocument } from "@/lib/cast/template";
import { CAST_THEME_KEYS } from "@/lib/cast/themes";
import castService from "@/services/cast.service";
import type { CastStyleDocument, CastStyleSummary } from "@/types/cast.types";
import { STYLE_NAME_MAX } from "./style-names";
import { hasErrorCode } from "./useCastAssets";

/** `create` with a style starts as its copy. */
export type StyleForm =
  { mode: "create"; copyOf?: CastStyleSummary } | { mode: "rename"; style: CastStyleSummary };

const TEMPLATE = "template";
const BLANK = "blank";

/** Names a style: a new one, a copy, or one that exists. Mount it per opening (`key`), it keeps what was typed. */
export function StyleFormDialog({
  workspaceId,
  form,
  styles,
  onClose
}: Readonly<{
  workspaceId: number;
  form: StyleForm;
  styles: readonly CastStyleSummary[];
  onClose: () => void;
}>) {
  const t = useTranslations("cast.styles.form");
  const tTheme = useTranslations("cast.themes");
  const describeError = useDescribeError();
  const router = useRouter();
  const queryClient = useQueryClient();
  const initialName =
    form.mode === "rename"
      ? form.style.name
      : form.copyOf
        ? t("copyName", { name: form.copyOf.name }).slice(0, STYLE_NAME_MAX)
        : "";
  const [name, setName] = useState(initialName);
  const [source, setSource] = useState(
    form.mode === "create" && form.copyOf ? String(form.copyOf.id) : TEMPLATE
  );

  const documentOf = async (): Promise<CastStyleDocument> => {
    if (source === TEMPLATE) return TEMPLATE_DOCUMENT;
    if (source === BLANK) return BLANK_DOCUMENT;
    const theme = CAST_THEME_KEYS.find((key) => key === source);
    if (theme) return themeDocument(theme);
    return (await castService.getStyle(workspaceId, Number(source))).document;
  };

  const submit = useMutation({
    mutationFn: async () =>
      form.mode === "rename"
        ? castService.updateStyle(workspaceId, form.style.id, {
            revision: form.style.revision,
            name: name.trim()
          })
        : castService.createStyle(workspaceId, { name: name.trim(), document: await documentOf() }),
    meta: { suppressErrorToast: true },
    // Also after a refusal: a style renamed elsewhere has a new revision to send.
    onSettled: () => queryClient.invalidateQueries({ queryKey: castQueryKeys.styles(workspaceId) }),
    onSuccess: (style) => {
      onClose();
      if (form.mode === "create") router.push(`/admin/settings/cast/${style.id}`);
    }
  });

  return (
    <EntityFormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t(form.mode === "rename" ? "renameTitle" : "createTitle")}
      submitLabel={t(form.mode === "rename" ? "rename" : "create")}
      isSubmitting={submit.isPending}
      submitDisabled={name.trim() === ""}
      isDirty={name !== initialName}
      errorMessage={
        submit.error
          ? hasErrorCode(submit.error, "cast_style_changed")
            ? t("changed")
            : describeError(submit.error).message
          : undefined
      }
      onSubmit={(event) => {
        event.preventDefault();
        submit.mutate();
      }}
    >
      <FieldShell id="cast-style-name" label={t("name")}>
        {(control) => (
          <Input
            {...control}
            autoFocus
            value={name}
            maxLength={STYLE_NAME_MAX}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </FieldShell>
      {form.mode === "create" ? (
        <FieldShell id="cast-style-source" label={t("source")}>
          {(control) => (
            <Select value={source} onValueChange={setSource}>
              <SelectTrigger {...control}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={TEMPLATE}>{t("fromTemplate")}</SelectItem>
                {CAST_THEME_KEYS.map((theme) => (
                  <SelectItem key={theme} value={theme}>
                    {t("fromTheme", { name: tTheme(theme) })}
                  </SelectItem>
                ))}
                <SelectItem value={BLANK}>{t("fromBlank")}</SelectItem>
                {styles.map((style) => (
                  <SelectItem key={style.id} value={String(style.id)}>
                    {t("fromStyle", { name: style.name })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </FieldShell>
      ) : null}
    </EntityFormDialog>
  );
}
