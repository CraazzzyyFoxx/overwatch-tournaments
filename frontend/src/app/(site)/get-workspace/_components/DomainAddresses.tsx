"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { MoreLink, SECTION_TITLE_CLASS } from "@/components/site/open-layout";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { WorkspaceAvatarSource } from "@/components/workspace/WorkspaceAvatar";

import { CommunityWindow, type WindowEvent } from "./CommunityWindow";

/** The community the section is told with, resolved on the server. */
export interface DomainExample {
  workspace: WorkspaceAvatarSource;
  slug: string;
  subdomain: string;
  customDomain: string;
  /** `deriveWorkspacePalette` output: what its site wears at its own address. */
  palette?: Record<string, string>;
  event: WindowEvent;
}

const ADDRESSES = ["platform", "subdomain", "custom"] as const;
type Address = (typeof ADDRESSES)[number];

/** The docs article that connects a subdomain and a domain. */
const DOCS_HREF = "/docs/organizers/workspace";

/** The three addresses a community's site can have; the picked one is open in the window beside them. */
export function DomainAddresses({
  example,
  zone,
  marks,
  titleId
}: Readonly<{ example: DomainExample; zone: string; marks: ReactNode; titleId: string }>) {
  const t = useTranslations("getWorkspace.domains");
  const [picked, setPicked] = useState<Address>("custom");

  const bold = (text: string) => <b className="font-semibold text-[color:var(--aqt-fg)]">{text}</b>;
  const address: Record<Address, ReactNode> = {
    platform: (
      <>
        {zone}/workspace/
        <wbr />
        {bold(example.slug)}
      </>
    ),
    subdomain: (
      <>
        {bold(example.subdomain)}.{zone}
      </>
    ),
    custom: bold(example.customDomain)
  };
  const own = picked !== "platform";

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-[clamp(24px,3.5vw,48px)] gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div>
        <h2 id={titleId} className={SECTION_TITLE_CLASS}>
          {t("title")}
        </h2>
        <p className="mt-1.5 text-body text-[color:var(--aqt-fg-dim)]">{t("sub")}</p>
        <RadioGroup
          value={picked}
          onValueChange={(value) => setPicked(value as Address)}
          aria-labelledby={titleId}
          className="mt-5 gap-2.5"
        >
          {ADDRESSES.map((key) => (
            <RadioGroupItem key={key} value={key} variant="card" className="grid gap-0.5 px-4 py-3">
              <b className="font-display text-ui font-semibold text-[color:var(--aqt-fg)]">
                {t(`addresses.${key}.title`)}
              </b>
              <span className="text-caption [overflow-wrap:anywhere]">{address[key]}</span>
              <span className="text-body text-[color:var(--aqt-fg-muted)]">{t(`addresses.${key}.text`)}</span>
            </RadioGroupItem>
          ))}
        </RadioGroup>
        <MoreLink href={DOCS_HREF} className="mt-3">
          {t("docs")}
        </MoreLink>
      </div>
      {/* The picked option already says the address. */}
      <div aria-hidden>
        <CommunityWindow
          address={address[picked]}
          workspace={example.workspace}
          own={own}
          palette={own ? example.palette : undefined}
          marks={marks}
          event={example.event}
        />
      </div>
    </div>
  );
}
