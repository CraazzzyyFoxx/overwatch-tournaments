"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { renderRecapCardPng, saveRecapCardPng } from "@/components/recap/RecapCardArt";
import { RecapCardCanvas } from "@/components/recap/RecapCardCanvas";
import { SITE_NAME } from "@/config/site";
import type { RecapCard } from "@/types/recap.types";

import styles from "./page.module.css";

/** A published card for someone who is not signed in: the same template as the owner's preview, and the same PNG. */
export function RecapCardPublic({ card }: { card: RecapCard }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const session = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    return () => controller.abort();
  }, [card]);

  const download = async () => {
    const signal = session.current?.signal;
    if (!signal || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const blob = await renderRecapCardPng(card, signal, SITE_NAME);
      if (blob && !signal.aborted) saveRecapCardPng(card, blob);
    } catch {
      if (!signal.aborted) setFailed(true);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  return (
    <div className={styles.view}>
      <RecapCardCanvas card={card} className={styles.card} />
      <div className={styles.actions}>
        <Button type="button" disabled={busy} onClick={() => void download()}>
          {busy ? <Spinner /> : <Download aria-hidden />}
          Скачать PNG
        </Button>
        <Button asChild variant="outline">
          <Link href={`/recap/${card.year}`}>Открыть свои итоги</Link>
        </Button>
      </div>
      <p className={styles.error} role="alert">
        {failed ? "Не удалось собрать картинку. Попробуйте ещё раз." : null}
      </p>
    </div>
  );
}
