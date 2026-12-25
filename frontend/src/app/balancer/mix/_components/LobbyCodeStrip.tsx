"use client";

import { useTranslations } from "next-intl";
import { Copy, KeyRound } from "lucide-react";

import { InlineEditText } from "@/components/kit/InlineEditText";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";

/** The longest code the server stores. */
const MAX_CODE_LENGTH = 64;

function CopyLobbyCodeButton({ code }: Readonly<{ code: string }>) {
  const t = useTranslations("mixes.room");

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={t("lobbyCodeCopy")}
      onClick={() =>
        navigator.clipboard
          .writeText(code)
          .then(() => notify.success(t("lobbyCodeCopied")))
          .catch(() => notify.error(t("lobbyCodeCopyFailed")))
      }
    >
      <Copy aria-hidden="true" />
    </Button>
  );
}

/**
 * The lobby's in-game join code (`lobby.lobby_code`) in its card's header: every viewer copies it, a host rewrites or
 * clears it in place. Kept across matches and writable while one is live. A host with no code yet opens the field from
 * the card's menu (`adding`); until then there is nothing to show.
 */
export function LobbyCodeInline({
  lobbyCode,
  canWrite,
  capturing,
  adding,
  onAddingEnd,
  onLobbyCodeChange
}: Readonly<{
  lobbyCode: string | null;
  canWrite: boolean;
  capturing: boolean;
  /** The host asked to fill in a code: the field mounts in its editor. */
  adding: boolean;
  onAddingEnd: () => void;
  /** Trimmed; `null` clears. A rejected promise keeps the editor open with the draft. */
  onLobbyCodeChange: (lobbyCode: string | null) => Promise<unknown>;
}>) {
  const t = useTranslations("mixes.room");
  if (lobbyCode == null && !adding) return null;
  const editing = canWrite && !capturing;
  const copy = lobbyCode == null ? null : <CopyLobbyCodeButton code={lobbyCode} />;

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-caption text-[color:var(--aqt-fg-muted)]">
      <span className="shrink-0">{t("lobbyCodeShort")}</span>
      {editing ? (
        <InlineEditText
          quiet
          startEditing={adding}
          onClose={onAddingEnd}
          value={lobbyCode ?? ""}
          label={t("lobbyCodeLabel")}
          required={false}
          placeholder={t("lobbyCodePlaceholder")}
          maxLength={MAX_CODE_LENGTH}
          textClassName="max-w-40 font-mono font-bold text-[color:var(--aqt-fg)]"
          inputClassName="w-40 font-mono"
          onSave={(next) => onLobbyCodeChange(next || null)}
        >
          {copy}
        </InlineEditText>
      ) : (
        <>
          <span
            className="max-w-40 truncate font-mono font-bold text-[color:var(--aqt-fg)]"
            title={lobbyCode ?? undefined}
          >
            {lobbyCode}
          </span>
          {capturing ? null : copy}
        </>
      )}
    </div>
  );
}

/** The same code as a strip of its own at the top of the lobby's room, where players wait for it. */
export function LobbyCodeStrip({
  lobbyCode,
  canWrite,
  className,
  onLobbyCodeChange
}: Readonly<{
  lobbyCode: string | null;
  canWrite: boolean;
  className?: string;
  /** Trimmed; `null` clears. A rejected promise keeps the editor open with the draft. */
  onLobbyCodeChange: (lobbyCode: string | null) => Promise<unknown>;
}>) {
  const t = useTranslations("mixes.room");
  if (!canWrite && lobbyCode == null) return null;

  return (
    <div
      className={cn("flex flex-wrap items-center gap-3 border-b border-[color:var(--aqt-border)] px-4 py-3", className)}
    >
      <span className="flex h-10 w-[53px] shrink-0 items-center justify-center rounded-md border border-[color:var(--aqt-border-2)] bg-[color:var(--aqt-card-2)]">
        <KeyRound className="size-4 text-[color:var(--aqt-fg-faint)]" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <Eyebrow className="mr-2">{t("lobbyCodeLabel")}</Eyebrow>
        {canWrite ? (
          <div className="mt-1 flex min-w-0 items-center gap-1">
            <InlineEditText
              value={lobbyCode ?? ""}
              label={t("lobbyCodeLabel")}
              required={false}
              placeholder={t("lobbyCodePlaceholder")}
              maxLength={MAX_CODE_LENGTH}
              textClassName="font-mono text-ui font-bold text-[color:var(--aqt-fg)]"
              inputClassName="w-56 font-mono"
              onSave={(next) => onLobbyCodeChange(next || null)}
            />
            {lobbyCode != null ? <CopyLobbyCodeButton code={lobbyCode} /> : null}
          </div>
        ) : lobbyCode == null ? null : (
          <span className="inline-flex min-w-0 items-center gap-1 text-ui">
            <span className="break-all font-mono font-bold text-[color:var(--aqt-fg)]">{lobbyCode}</span>
            <CopyLobbyCodeButton code={lobbyCode} />
          </span>
        )}
      </div>
    </div>
  );
}
