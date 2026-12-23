import Image from "@/components/ui/image";
import { cn } from "@/lib/utils";

/** A map's still filling the card it stands in, darkened so text reads anywhere on it. The card is `relative isolate`. */
export function MapArt({
  src,
  dim = false,
  sizes = "(max-width: 768px) 100vw, 60rem"
}: Readonly<{ src: string; dim?: boolean; sizes?: string }>) {
  return (
    <>
      <Image
        src={src}
        alt=""
        fill
        sizes={sizes}
        className={cn("-z-20 object-cover", dim && "opacity-35 saturate-50")}
      />
      <span
        aria-hidden
        className="absolute inset-0 -z-10 bg-gradient-to-t from-[color:color-mix(in_srgb,var(--aqt-bg)_92%,transparent)] to-[color:color-mix(in_srgb,var(--aqt-bg)_62%,transparent)]"
      />
    </>
  );
}
