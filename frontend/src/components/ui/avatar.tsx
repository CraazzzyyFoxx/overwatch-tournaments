"use client";

import * as React from "react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

const AvatarContext = React.createContext<{ loaded: boolean; setLoaded: (loaded: boolean) => void }>({
  loaded: false,
  setLoaded: () => {}
});

const Avatar = React.forwardRef<HTMLSpanElement, React.ComponentPropsWithoutRef<"span">>(
  ({ className, ...props }, ref) => {
    const [loaded, setLoaded] = React.useState(false);
    const context = React.useMemo(() => ({ loaded, setLoaded }), [loaded]);
    return (
      <AvatarContext.Provider value={context}>
        <span
          ref={ref}
          className={cn("relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full", className)}
          {...props}
        />
      </AvatarContext.Provider>
    );
  }
);
Avatar.displayName = "Avatar";

/**
 * A plain lazy `<img>`, not Radix's, which preloads through `new Image()` however far below the screen the avatar is.
 * It lies invisible over the fallback until it has loaded, and gives way to it for good when it fails.
 */
const AvatarImage = React.forwardRef<
  HTMLImageElement,
  Omit<React.ComponentPropsWithoutRef<"img">, "src"> & { src?: string }
>(({ className, src, alt = "", onLoad, onError, ...props }, ref) => {
  const { setLoaded } = React.useContext(AvatarContext);
  const imageRef = React.useRef<HTMLImageElement>(null);
  React.useImperativeHandle(ref, () => imageRef.current as HTMLImageElement);
  // Kept with its src, so an avatar recycled onto another picture starts over.
  const [settled, setSettled] = React.useState<{ src: string; ok: boolean } | null>(null);
  const status = settled !== null && settled.src === src ? settled.ok : null;

  React.useLayoutEffect(() => {
    const image = imageRef.current;
    if (!src || !image?.complete) return;
    // The server's `<img>` may have settled before hydration, with nobody listening. A failed one is asked for again
    // to hear its error.
    if (image.naturalWidth > 0) setSettled({ src, ok: true });
    else image.src = src;
  }, [src]);

  React.useLayoutEffect(() => {
    setLoaded(status === true);
    return () => setLoaded(false);
  }, [status, setLoaded]);

  if (!src || status === false) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- avatars come from hosts the optimizer does not allow
    <img
      ref={imageRef}
      alt={alt}
      // Before `src`: set after it, the browser has already begun to download.
      loading="lazy"
      decoding="async"
      className={cn(
        "absolute inset-0 aspect-square h-full w-full object-contain select-none",
        status === null && "opacity-0",
        className
      )}
      {...props}
      src={src}
      onLoad={(event) => {
        setSettled({ src, ok: true });
        onLoad?.(event);
      }}
      onError={(event) => {
        setSettled({ src, ok: false });
        onError?.(event);
      }}
    />
  );
});
AvatarImage.displayName = "AvatarImage";

const AvatarFallback = React.forwardRef<HTMLSpanElement, React.ComponentPropsWithoutRef<"span">>(
  ({ className, ...props }, ref) => {
    // Gone under a loaded picture: it would shine through a transparent one.
    if (React.useContext(AvatarContext).loaded) return null;
    return (
      <span
        ref={ref}
        className={cn(
          "flex h-full w-full items-center justify-center rounded-full bg-[color:var(--aqt-overlay-3)] text-label font-medium text-[color:var(--aqt-fg-muted)]",
          className
        )}
        {...props}
      />
    );
  }
);
AvatarFallback.displayName = "AvatarFallback";

interface AvatarStackProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Max avatars shown before collapsing the remainder into a "+N" bubble. Default 5. */
  max?: number;
  /** Avatar size in px — used to size the "+N" bubble and default overlap. Default 26. */
  size?: number;
  /** Overlap between adjacent avatars in px. Defaults to ~32% of `size`. */
  overlap?: number;
  /** Separation ring color drawn around each avatar. Defaults to the card surface. */
  ringColor?: string;
  children: React.ReactNode;
}

/**
 * Lays out avatar children as an overlapping stack and collapses any beyond
 * `max` into a trailing "+N" bubble. Children are expected to be `Avatar`
 * (or `HeroImage`) elements that size themselves.
 */
const AvatarStack = ({
  max = 5,
  size = 26,
  overlap,
  ringColor = "var(--aqt-card)",
  className,
  children,
  ...rest
}: AvatarStackProps) => {
  const t = useTranslations("kit.ui");
  const items = React.Children.toArray(children).filter(Boolean);
  const shown = max && max > 0 ? items.slice(0, max) : items;
  const extra = items.length - shown.length;
  const ov = overlap ?? Math.round(size * 0.32);
  const ring = `0 0 0 2px ${ringColor}`;

  return (
    <div className={cn("flex items-center", className)} {...rest}>
      {shown.map((child, i) => (
        // `Children.toArray` stamps every element with a key derived from the
        // caller's own (`.$playerId`), so the wrapper reuses it: keying the
        // wrapper by position would pin a removed avatar's ring/stacking slot
        // to whichever avatar slid into it.
        <div
          key={(React.isValidElement(child) ? child.key : null) ?? i}
          className="relative inline-flex rounded-full"
          style={{ marginLeft: i === 0 ? 0 : -ov, zIndex: shown.length - i, boxShadow: ring }}
        >
          {child}
        </div>
      ))}
      {extra > 0 ? (
        // The `+N` collapse carries a real count, so it keeps the 12px label
        // size rather than shrinking with the stack.
        <div
          className="relative flex items-center justify-center rounded-full bg-[color:var(--aqt-overlay-4)] text-label font-semibold tabular-nums text-[color:var(--aqt-fg-muted)]"
          style={{ marginLeft: -ov, width: size, height: size, boxShadow: ring }}
          title={t("extraMore", { count: extra })}
        >
          +{extra}
        </div>
      ) : null}
    </div>
  );
};

export { Avatar, AvatarImage, AvatarFallback, AvatarStack };
