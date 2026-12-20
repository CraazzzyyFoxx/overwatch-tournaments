"use client";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { LogIn, X } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";

import type { RecapScope, RecapSeason } from "@/types/recap.types";

import { copy } from "./copy";
import s from "./recap.module.css";

export type Whose = "personal" | "community";

type Props = {
  years: RecapSeason[];
  year: number;
  whose: Whose;
  /** The viewer has a story of their own to open for this year. */
  canPersonal: boolean;
  authenticated: boolean;
  scopes: RecapScope[];
  scopeId: string;
  phase: RecapSeason["phase"];
  viewingOther: boolean;
  onYear: (year: number) => void;
  onWhose: (whose: Whose) => void;
  onScope: (id: string) => void;
  onLogin: () => void;
  onClose: () => void;
};

function Choice({
  active,
  disabled,
  onClick,
  children
}: Readonly<{
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}>) {
  return (
    <Button
      variant="ghost"
      className={s.choice}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** Year, whose story and which community: one sheet, so the story behind it never loses its place. */
export default function SettingsPanel(props: Readonly<Props>) {
  const { years, year, whose, canPersonal, authenticated, scopes, scopeId, phase, viewingOther } =
    props;
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => closeButton.current?.focus(), []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      props.onClose();
    }
  };

  return (
    <div className={s.sheetLayer} data-nav-ignore>
      <Button
        variant="ghost"
        className={s.scrim}
        tabIndex={-1}
        aria-label={copy.close}
        onClick={props.onClose}
      />
      <div
        className={s.sheet}
        role="dialog"
        aria-modal="true"
        aria-label={copy.menuTitle}
        onKeyDown={onKeyDown}
      >
        <div className={s.sheetHead}>
          <h2 className={s.sheetTitle}>{copy.menuTitle}</h2>
          <Button
            ref={closeButton}
            variant="ghost"
            size="icon"
            className={s.chromeButton}
            aria-label={copy.close}
            onClick={props.onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </div>

        <fieldset className={s.field}>
          <legend>{copy.whose}</legend>
          <div className={s.choices}>
            <Choice
              active={whose === "personal"}
              disabled={!canPersonal}
              onClick={() => props.onWhose("personal")}
            >
              {copy.mine}
            </Choice>
            <Choice active={whose === "community"} onClick={() => props.onWhose("community")}>
              {copy.community}
            </Choice>
          </div>
          {!authenticated ? (
            <Button variant="ghost" className={s.cta} onClick={props.onLogin}>
              <LogIn aria-hidden="true" />
              {copy.loginToSee}
            </Button>
          ) : !canPersonal ? (
            <p className={s.note}>{copy.noPersonalText}</p>
          ) : null}
        </fieldset>

        {years.length > 1 ? (
          <fieldset className={s.field}>
            <legend>{copy.year}</legend>
            <div className={s.choices}>
              {years.map((season) => (
                <Choice
                  key={season.year}
                  active={season.year === year}
                  onClick={() => props.onYear(season.year)}
                >
                  {season.year}
                  {season.phase === "preview" ? ` · ${copy.preview.toLowerCase()}` : ""}
                </Choice>
              ))}
            </div>
          </fieldset>
        ) : null}

        {scopes.length > 1 ? (
          <fieldset className={s.field}>
            <legend>{copy.scope}</legend>
            <div className={s.choices}>
              {scopes.map((scope) => (
                <Choice
                  key={scope.id}
                  active={scope.id === scopeId}
                  onClick={() => props.onScope(scope.id)}
                >
                  {scope.name}
                </Choice>
              ))}
            </div>
          </fieldset>
        ) : null}

        {phase === "preview" ? <p className={s.note}>{copy.previewNote}</p> : null}
        {viewingOther ? <p className={s.note}>{copy.viewingOther}</p> : null}
      </div>
    </div>
  );
}
