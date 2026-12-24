"use client";

import { useTranslations } from "next-intl";
import { CopyButton } from "@craazzzyyfoxx/admin-kit/kit/Clipboard";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dialog";

import { usePermissions } from "@/hooks/usePermissions";
import { castLayerPath } from "@/lib/cast/scenes";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { Tournament } from "@/types/tournament.types";

const ENTITIES: Record<string, string> = { "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" };
const attribute = (value: string) => value.replace(/[&"<>]/g, (char) => ENTITIES[char]);

/**
 * `color-scheme` is what the scene pages resolve to (`normal` in `app/layout.tsx`):
 * a frame of the other scheme, inherited from a dark site, gets an opaque ground
 * from the browser, and the bracket is there to be seen through.
 */
export const embedCode = (src: string, title: string) =>
  `<iframe src="${attribute(src)}" title="${attribute(title)}" width="100%" height="720" loading="lazy" style="border: 0; color-scheme: light"></iframe>`;

/** For whoever runs the tournament: its bracket on their own site or in their own OBS scene. */
export function EmbedBracket({
  tournament
}: Readonly<{ tournament: Pick<Tournament, "id" | "workspace_id" | "name" | "is_hidden"> }>) {
  const t = useTranslations("bracket.embed");
  const { canAccessPermission } = usePermissions();
  if (!canAccessPermission("tournament.update", tournament.workspace_id)) return null;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          {t("button")}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <EmbedLinks tournament={tournament} />
      </DialogContent>
    </Dialog>
  );
}

/** Rendered in an open dialog only, so `window` is there. */
function EmbedLinks({ tournament }: Parameters<typeof EmbedBracket>[0]) {
  const t = useTranslations("bracket.embed");
  // The address is read as a guest: it answers for a public tournament of a public community only.
  const communityHidden = useWorkspaceStore(
    ({ workspaces }) => workspaces.find(({ id }) => id === tournament.workspace_id)?.is_hidden
  );
  // A style that calls its bracket something else still answers: the page falls back to the layer of this type.
  const address = `${window.location.origin}${castLayerPath(tournament.workspace_id, "bracket", "bracket", tournament.id)}`;
  const parts = [
    { title: t("address"), hint: t("addressHint"), value: address, copy: t("copyAddress") },
    {
      title: t("code"),
      hint: t("codeHint"),
      value: embedCode(address, t("frameTitle", { name: tournament.name })),
      copy: t("copyCode")
    }
  ];
  return (
    <div className="space-y-5">
      {tournament.is_hidden ? <p className="text-body text-warning">{t("hidden")}</p> : null}
      {communityHidden ? <p className="text-body text-warning">{t("hiddenCommunity")}</p> : null}
      {parts.map(({ title, hint, value, copy }) => (
        <section key={title} className="space-y-2">
          <div>
            <h3 className="text-body font-semibold">{title}</h3>
            <p className="text-caption text-[color:var(--aqt-fg-muted)]">{hint}</p>
          </div>
          <code className="block font-mono text-caption wrap-anywhere text-[color:var(--aqt-fg-muted)] select-all">
            {value}
          </code>
          <CopyButton value={value} label={copy} />
        </section>
      ))}
    </div>
  );
}
