"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";

import { LEDE_CLASS, SECTION_TITLE_CLASS } from "@/components/site/open-layout";
import { owtButton } from "@/components/site/owt-button";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { cn } from "@/lib/utils";

import { handOffName } from "./create-handoff";

const TITLE_ID = "gw-cta-title";

/**
 * The page's last word: a name field whose button hands the name to the hero's form (`handOffName`), which fills it
 * in, comes into view and focuses its own button. The visitor neither scrolls back nor types the name twice.
 */
export function ClosingCta() {
  const t = useTranslations("getWorkspace.cta");
  const create = useTranslations("getWorkspace.create");
  const [name, setName] = useState("");

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    handOffName(name);
  }

  return (
    <section
      aria-labelledby={TITLE_ID}
      className="grid items-end gap-x-12 gap-y-5 border-t border-[color:var(--aqt-border)] pt-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,32rem)]"
    >
      <div>
        <h2 id={TITLE_ID} className={SECTION_TITLE_CLASS}>
          {t("title")}
        </h2>
        <p className={cn(LEDE_CLASS, "mt-2")}>{t("lede")}</p>
      </div>
      <form noValidate onSubmit={onSubmit} aria-labelledby={TITLE_ID}>
        <label htmlFor="gw-cta-name" className="mb-2 block text-body font-medium text-[color:var(--aqt-fg)]">
          {create("name")}
        </label>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <Input
            id="gw-cta-name"
            name="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={create("namePlaceholder")}
            autoComplete="off"
            className="h-11 min-w-0 flex-1 sm:h-11"
          />
          <Button type="submit" variant={null} size={null} className={owtButton({ variant: "primary", size: "lg" })}>
            {t("button")}
          </Button>
        </div>
      </form>
    </section>
  );
}
