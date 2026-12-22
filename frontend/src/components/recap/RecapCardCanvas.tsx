"use client";

import { useEffect, useRef, useState } from "react";

import { SITE_NAME } from "@/config/site";
import type { RecapCard } from "@/types/recap.types";

import { CARD_HEIGHT, CARD_WIDTH, paintRecapCard } from "./RecapCardArt";
import { recapCardAlt } from "./RecapCardModel";

type Status = "painting" | "ready" | "failed";

/**
 * One postcard, drawn on a canvas. The canvas is always the full 1080×1350; the layout only scales it, so what
 * is shown is exactly what the PNG will contain. A card that is replaced while the previous one is still loading
 * its font or hero image never paints: the effect's signal is aborted and the older result is dropped.
 */
export function RecapCardCanvas({ card, className }: { card: RecapCard; className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<{ card: RecapCard; status: Status }>({
    card,
    status: "painting"
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const controller = new AbortController();
    const finish = (status: Status) => {
      if (!controller.signal.aborted) setState({ card, status });
    };
    paintRecapCard(canvas, card, controller.signal, SITE_NAME).then(
      (painted) => {
        if (painted) finish("ready");
      },
      () => finish("failed")
    );
    return () => controller.abort();
  }, [card]);

  // A status that belongs to an older card says nothing about this one.
  const status: Status = state.card === card ? state.status : "painting";

  return (
    <div className={className} data-status={status}>
      <canvas
        ref={canvasRef}
        width={CARD_WIDTH}
        height={CARD_HEIGHT}
        role="img"
        aria-label={recapCardAlt(card)}
        aria-busy={status === "painting"}
        style={{ display: "block", width: "100%", height: "100%" }}
      />
      {status === "failed" ? (
        <p role="alert">Не удалось нарисовать карточку. Обновите страницу.</p>
      ) : null}
    </div>
  );
}
