"use client";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Gift, Sparkles } from "lucide-react";
import { useState } from "react";

import { copy } from "./copy";
import { rarityTier } from "./format";
import s from "./recap.module.css";

type Revealed = { name: string; rarity: string; caption: string; detail?: string };

/**
 * A sealed award that opens on tap. The name and rarity are not in the document until it is opened, so the reveal
 * is a real one for assistive technology too.
 */
export default function RareReveal({
  award,
  onOpened
}: Readonly<{ award: Revealed; onOpened?: () => void }>) {
  const [open, setOpen] = useState(false);
  const tier = rarityTier(award.rarity);

  return (
    <div className={s.reveal} data-open={open ? "" : undefined} data-tier={tier}>
      <span className={s.revealGlow} aria-hidden="true" />
      {open ? (
        <div className={s.revealFace} role="status">
          <Sparkles aria-hidden="true" className={s.revealIcon} />
          <p className={s.revealRarity}>{award.rarity}</p>
          <h3 className={s.revealName}>{award.name}</h3>
          {award.detail ? <p className={s.revealDetail}>{award.detail}</p> : null}
          <p className={s.revealCaption}>{award.caption}</p>
        </div>
      ) : (
        <Button
          variant="ghost"
          className={s.revealSeal}
          onClick={() => {
            setOpen(true);
            onOpened?.();
          }}
        >
          <Gift aria-hidden="true" className={s.revealIcon} />
          <span className={s.revealHint}>{copy.rareHint}</span>
        </Button>
      )}
    </div>
  );
}
