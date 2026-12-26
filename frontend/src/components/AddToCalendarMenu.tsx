"use client";

import { CalendarPlus, CalendarSync, ExternalLink, Link2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";

interface AddToCalendarMenuProps {
  /** The page whose feed this is, e.g. `/tournaments/autumn-cup`. */
  pagePath: string;
  size?: "sm" | "default";
}

/** Subscribes a calendar app to the page's `calendar.ics`: moved matches move there by themselves. */
export function AddToCalendarMenu({ pagePath, size }: Readonly<AddToCalendarMenuProps>) {
  const t = useTranslations("common.calendar");
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size={size}>
          <CalendarPlus aria-hidden />
          {t("add")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <CalendarLinks path={`${pagePath}/calendar.ics`} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Apart from the menu because it needs the address bar, and mounts only once the menu is open. */
function CalendarLinks({ path }: Readonly<{ path: string }>) {
  const t = useTranslations("common.calendar");
  const webcal = `webcal://${window.location.host}${path}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      notify.success(t("copied"));
    } catch {
      notify.error(t("copyError"));
    }
  };

  return (
    <>
      <DropdownMenuItem asChild>
        <a href={webcal}>
          <CalendarSync aria-hidden />
          {t("subscribe")}
        </a>
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <a
          href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink aria-hidden />
          {t("google")}
        </a>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void copy()}>
        <Link2 aria-hidden />
        {t("copy")}
      </DropdownMenuItem>
    </>
  );
}
