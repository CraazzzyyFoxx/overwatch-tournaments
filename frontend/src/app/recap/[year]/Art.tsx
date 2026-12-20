"use client";

import { HeartPulse, Shield, Shuffle, Snowflake, Swords } from "lucide-react";
import { useState } from "react";

import Image from "@/components/ui/image";
import type { RecapRole } from "@/types/recap.types";

import s from "./recap.module.css";

/** Hero or map picture from the catalog; a missing or broken file leaves the frosted tile, never a broken icon. */
export function Picture({
  src,
  className,
  sizes = "(max-width: 600px) 80vw, 360px"
}: Readonly<{ src?: string | null; className?: string; sizes?: string }>) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span
      className={`${s.picture} ${className ?? ""}`}
      data-empty={!src || failed === src ? "" : undefined}
    >
      {src && failed !== src ? (
        <Image
          src={src}
          alt=""
          fill
          sizes={sizes}
          className={s.pictureImage}
          onError={() => setFailed(src)}
        />
      ) : (
        <Snowflake aria-hidden="true" className={s.pictureEmpty} />
      )}
    </span>
  );
}

const ROLE_ICON = {
  tank: Shield,
  damage: Swords,
  support: HeartPulse,
  flex: Shuffle,
  none: Snowflake
} as const;

export function RoleGlyph({ role, className }: Readonly<{ role: RecapRole; className?: string }>) {
  const Icon = ROLE_ICON[role] ?? Snowflake;
  return <Icon aria-hidden="true" className={className} />;
}

export function Collectible({
  hero,
  name,
  subtitle,
  role
}: Readonly<{ hero?: string | null; name: string; subtitle: string; role?: string }>) {
  return (
    <figure className={s.collect}>
      {hero ? (
        <Picture src={hero} sizes="(max-width: 860px) 58vw, 440px" />
      ) : (
        <span className={s.initial}>{Array.from(name)[0]}</span>
      )}
      {role && <span className={s.roleBadge}>{role}</span>}
      <figcaption>
        <strong>{name}</strong>
        <small>{subtitle}</small>
      </figcaption>
    </figure>
  );
}
