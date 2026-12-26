"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { SocialIcon } from "@/components/social/SocialIcon";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { displaySocialHandle, getSocialProviderConfig } from "@/lib/social/providers";
import { cn } from "@/lib/utils";
import { workspacePlayerKeys, workspacePlayerService } from "@/services/workspace-player.service";

/**
 * Adding somebody the workspace roster has never seen, from inside the picker.
 *
 * The new member drops straight into this mix on success: a host types a tag
 * *because* that person is in the lobby right now, so making them find the new
 * row afterwards was busywork.
 */
export function AddPlayerIdentityPopover({
  workspaceId,
  discipline,
  canWrite,
  onTogglePlayer
}: Readonly<{
  workspaceId: number;
  discipline: string;
  /** Mix right: a closed mix still accepts a roster addition, it just cannot seat them. */
  canWrite: boolean;
  onTogglePlayer: (memberId: number) => void;
}>) {
  const t = useTranslations("mixes.identity");
  const tCommon = useTranslations("common");
  const describeError = useDescribeError();
  const queryClient = useQueryClient();
  const [handle, setHandle] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const metadata = useDisciplineMetadata(workspaceId, discipline);
  const provider = metadata.data?.discipline.identity_provider;
  const config = provider ? getSocialProviderConfig(provider) : null;
  const providerName = config?.label ?? t("anyGame");

  const addIdentity = useMutation({
    mutationFn: (input: {
      workspaceId: number; discipline: string; identity: { provider: string; handle: string };
      onAdded?: (memberId: number) => void;
    }) => workspacePlayerService.upsert(input.workspaceId, { discipline: input.discipline, identity: input.identity }),
    onSuccess: async (member, input) => {
      setHandle("");
      setIsAddOpen(false);
      notify.success(t("joined", { handle: input.identity.handle }));
      await queryClient.invalidateQueries({ queryKey: workspacePlayerKeys.all(input.workspaceId) });
      input.onAdded?.(member.member_id);
    },
    onError: (error) => setAddError(describeError(error).message),
    meta: { suppressErrorToast: true }
  });

  const submitIdentity = () => {
    if (!provider) return;
    const shown = displaySocialHandle(provider, handle);
    if (!shown) {
      setAddError(t("handleRequired", { provider: providerName, example: config?.placeholder ?? "Name#TAG" }));
      return;
    }
    setAddError(null);
    addIdentity.mutate({ workspaceId, discipline, identity: { provider, handle: shown }, onAdded: canWrite ? onTogglePlayer : undefined });
  };

  return (
    <Popover
      // Modal: a click beside it must not close the dialog under it either, and the refusal with it.
      modal
      open={isAddOpen}
      onOpenChange={(next) => {
        if (addIdentity.isPending) return;
        setIsAddOpen(next);
        if (!next) setAddError(null);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="dashed"
          size="sm"
          disabled={!provider || !metadata.data?.discipline.enabled}
          className="ml-auto shrink-0 gap-1.5 rounded-full"
        >
          <UserPlus aria-hidden="true" />
          {provider ? <SocialIcon provider={provider} size={14} decorative className="size-3.5" /> : null}
          {t("trigger", { provider: providerName })}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            submitIdentity();
          }}
        >
          <Eyebrow as="p">{t("title")}</Eyebrow>
          <div className="flex gap-1.5">
            <Input
              value={handle}
              onChange={(event) => {
                setHandle(event.target.value);
                if (addError) setAddError(null);
              }}
              placeholder={config?.placeholder ?? ""}
              aria-label={t("trigger", { provider: providerName })}
              autoComplete="off"
              aria-invalid={addError ? true : undefined}
              // `min-w-0`: an `<input>` carries an intrinsic ~170px
              // width that `min-width: auto` turns into a floor.
              className="min-w-0"
            />
            {/* Enabled while empty on purpose: submit validates and says why. */}
            <Button type="submit" className="shrink-0 px-3" disabled={addIdentity.isPending || !provider}>
              {addIdentity.isPending ? <Spinner className="size-3.5" /> : null}
              {tCommon("add")}
            </Button>
          </div>
          <p
            role={addError ? "alert" : undefined}
            className={cn(
              "text-label",
              addError ? "text-rose-200" : "text-[color:var(--aqt-fg-dim)]"
            )}
          >
            {addError ?? (metadata.isError ? t("providerError") : t("hint"))}
          </p>
        </form>
      </PopoverContent>
    </Popover>
  );
}
