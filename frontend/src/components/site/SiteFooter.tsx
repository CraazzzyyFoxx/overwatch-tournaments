"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ComponentProps, ReactNode } from "react";

import CookieSettingsButton from "@/components/CookieSettingsButton";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import Image from "@/components/ui/image";
import {
  WorkspaceAvatar,
  type WorkspaceAvatarSource
} from "@/components/workspace/WorkspaceAvatar";
import { APP_VERSION, BRAND_NAME, REPO_URL, SITE_URL } from "@/config/site";
import { useAuthProfile } from "@/hooks/useAuthProfile";
import { releaseForVersion } from "@/lib/changelog/releases";
import { communityLinks } from "@/lib/workspace/community-links";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/workspace.types";

export type TenantSource = WorkspaceAvatarSource &
  Pick<Workspace, "discord_url" | "twitch_url" | "boosty_url">;

const FOCUS_CLASS =
  "rounded-sm outline-hidden transition-colors hover:text-[color:var(--aqt-fg)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
// Colour spelled out (not inherited) so the cookie-settings `Button` matches the links beside it.
const LINK_CLASS = cn(
  "inline-flex min-h-8 items-center text-left font-normal text-[color:var(--aqt-fg-muted)] md:min-h-7",
  FOCUS_CLASS
);
const HEADING_CLASS =
  "inline-flex min-h-8 items-center font-semibold text-[color:var(--aqt-fg)] md:min-h-7";

/**
 * These links sit on every page and Next prefetches a link as it enters the viewport: on 2026-08-15 production
 * rendered /privacy 463 times in 23 minutes for nobody. A reader reaches them once, so they load on the click.
 */
function FooterLink({ href, ...props }: ComponentProps<typeof Link>) {
  return <Link prefetch={false} href={href} {...props} />;
}

/**
 * The end of a page: a sheet beside the sidebar's, level with its foot. The sections live in the sidebar, so the footer
 * carries what has no other home: guides by reader, a community's own links, the legal pages.
 */
export function SiteFooter({
  tenant,
  measure
}: Readonly<{ tenant?: TenantSource; /** The page's own width and gutters. */ measure: string }>) {
  const t = useTranslations();
  const { user } = useAuthProfile();
  // A patch release has no entry of its own and opens the newest one below it.
  const release = releaseForVersion(APP_VERSION);
  const changelog = release ? `/changelog#v${release.version}` : "/changelog";
  const own = tenant ? communityLinks(tenant) : [];

  return (
    <footer className="relative isolate mt-14 pb-[calc(1.75rem+var(--aqt-bottom-nav-h)+var(--overlay-bar-h,0px)+var(--foot-clear,0px))] pt-8 text-caption md:mb-2">
      {/* The ground is a layer of its own: the sheet stops short of the window, the text keeps the page's own measure.
          On a phone there is no sidebar to stand beside, and it is a lit band from edge to edge. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 border-t border-[color:var(--aqt-border)] bg-[color:var(--aqt-bg-2)] bg-[radial-gradient(36rem_18rem_at_0%_100%,color-mix(in_srgb,var(--aqt-teal)_14%,transparent),transparent)] md:right-2 md:rounded-2xl md:border md:bg-[color:var(--aqt-card)] md:bg-none"
      />
      <div
        className={cn(
          measure,
          "grid gap-8 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] lg:gap-x-16 xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] xl:gap-x-20"
        )}
      >
        <div className="flex flex-col items-start gap-3 text-[color:var(--aqt-fg-dim)]">
          <FooterLink
            href="/"
            className={cn(
              "inline-flex items-center gap-2.5 text-[color:var(--aqt-fg)]",
              FOCUS_CLASS
            )}
          >
            {tenant ? (
              <WorkspaceAvatar workspace={tenant} size={32} />
            ) : (
              <Image src="/brand-mark.svg" alt="" width={32} height={32} className="rounded-lg" />
            )}
            <span className="font-display text-heading font-extrabold leading-none">
              {tenant?.name ?? BRAND_NAME}
            </span>
          </FooterLink>
          <p className="max-w-[24rem] text-pretty">
            {tenant
              ? t("common.footer.tenantDisclaimer", { siteName: BRAND_NAME })
              : t("common.footer.disclaimer")}
          </p>
          <p>
            {t("common.footer.copyright", { year: new Date().getFullYear(), siteName: BRAND_NAME })}
            {" · "}
            <FooterLink
              href={changelog}
              className={cn("text-[color:var(--aqt-fg-muted)]", FOCUS_CLASS)}
            >
              {APP_VERSION
                ? t("common.footer.changelogOf", { version: APP_VERSION })
                : t("common.footer.changelog")}
            </FooterLink>
          </p>
          {/* The one place a guest finds it while the sidebar is a rail: open, and on a phone, it stands by the sign-in. */}
          {user ? null : <LanguageSwitcher className="hidden md:inline-flex 2xl:hidden" />}
        </div>

        <div className="grid grid-cols-2 gap-x-6 gap-y-6 xl:flex xl:justify-between">
          {own.length > 0 ? (
            <Group heading={t("common.footer.communityHeading")}>
              {own.map((link) => (
                <a
                  key={link.key}
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(LINK_CLASS, "gap-2")}
                >
                  <Image
                    src={link.img}
                    alt=""
                    width={16}
                    height={16}
                    className="size-4 object-contain"
                  />
                  {t(`common.footer.${link.key}`)}
                </a>
              ))}
            </Group>
          ) : null}
          <Group heading={t("docs.sections.players.title")} href="/docs/players">
            <FooterLink href="/docs/players/quickstart" className={LINK_CLASS}>
              {t("common.footer.quickStart")}
            </FooterLink>
            <FooterLink href="/docs/players/registration" className={LINK_CLASS}>
              {t("common.footer.howToApply")}
            </FooterLink>
            <FooterLink href="/docs/players/faq" className={LINK_CLASS}>
              {t("common.footer.faq")}
            </FooterLink>
          </Group>
          {tenant ? (
            <Group heading={t("common.footer.platformHeading", { siteName: BRAND_NAME })}>
              {/* The apex origin, not a path: this host serves one community. */}
              <a href={`${SITE_URL}/communities`} className={LINK_CLASS}>
                {t("common.footer.allCommunities")}
              </a>
              <a href={`${SITE_URL}/get-workspace`} className={LINK_CLASS}>
                {t("common.footer.getWorkspace")}
              </a>
              <FooterLink href="/docs" className={LINK_CLASS}>
                {t("common.footer.docs")}
              </FooterLink>
            </Group>
          ) : (
            <>
              <Group heading={t("docs.sections.organizers.title")} href="/docs/organizers">
                <FooterLink href="/get-workspace" className={LINK_CLASS}>
                  {t("common.footer.getWorkspace")}
                </FooterLink>
                <FooterLink href="/docs/organizers/first-tournament" className={LINK_CLASS}>
                  {t("common.footer.firstTournament")}
                </FooterLink>
                <FooterLink href="/docs/organizers/faq" className={LINK_CLASS}>
                  {t("common.footer.faq")}
                </FooterLink>
              </Group>
              <Group heading={t("docs.sections.dev.title")} href="/docs/dev">
                <FooterLink href="/api/docs" className={LINK_CLASS}>
                  {t("common.footer.apiDocs")}
                </FooterLink>
                <FooterLink href="/docs/dev/overview" className={LINK_CLASS}>
                  {t("common.footer.howItWorks")}
                </FooterLink>
                <FooterLink href={REPO_URL} className={LINK_CLASS}>
                  {t("common.footer.source")}
                </FooterLink>
              </Group>
            </>
          )}
          <Group heading={t("common.footer.legalHeading")}>
            <FooterLink href="/terms" className={LINK_CLASS}>
              {t("legal.terms.title")}
            </FooterLink>
            <FooterLink href="/privacy" className={LINK_CLASS}>
              {t("common.footer.privacy")}
            </FooterLink>
            <CookieSettingsButton className={LINK_CLASS} />
          </Group>
        </div>
      </div>
    </footer>
  );
}

function Group({
  heading,
  href,
  children
}: Readonly<{
  heading: string;
  /** The guide the group opens. */ href?: string;
  children: ReactNode;
}>) {
  return (
    <nav aria-label={heading} className="flex min-w-0 flex-col items-start">
      {href ? (
        <FooterLink
          href={href}
          className={cn(HEADING_CLASS, FOCUS_CLASS, "hover:text-[color:var(--aqt-teal)]")}
        >
          {heading}
        </FooterLink>
      ) : (
        <p className={HEADING_CLASS}>{heading}</p>
      )}
      {children}
    </nav>
  );
}
