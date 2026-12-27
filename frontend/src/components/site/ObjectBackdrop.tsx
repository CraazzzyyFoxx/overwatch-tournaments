import Image from "@/components/ui/image";
import { cn } from "@/lib/utils";

/** Clear toward the title on the left and the content below: the picture lights the page, it never sits under text. */
const ACROSS = "linear-gradient(90deg, transparent 18%, rgb(0 0 0 / 0.55) 62%, black 88%)";
const DOWN = "linear-gradient(180deg, black 30%, transparent 96%)";
/** A portrait is cropped at its own square; faded there, it reads as a figure and not as a picture stuck on. */
const EDGES =
  "linear-gradient(90deg, transparent, black 24%, black 76%, transparent), linear-gradient(180deg, transparent, black 22%)";

/** Where every backdrop lies: behind the page's header and the clear top bar, never in the way. */
const LAYER =
  "pointer-events-none absolute inset-x-0 top-0 -z-10 h-[21rem] select-none overflow-hidden max-md:h-72";
const FIGURE_MASK = {
  maskImage: EDGES,
  WebkitMaskImage: EDGES,
  maskComposite: "intersect",
  WebkitMaskComposite: "source-in"
} as const;

/** Two figures facing each other across the header: a page that sets two players side by side. Either may be absent. */
export function DuelBackdrop({ figures }: Readonly<{ figures: readonly [string | null, string | null] }>) {
  if (!figures[0] && !figures[1]) return null;
  return (
    <div
      aria-hidden
      data-object-backdrop=""
      className={cn(LAYER, "opacity-45 max-md:opacity-25")}
      style={{ maskImage: DOWN, WebkitMaskImage: DOWN }}
    >
      {figures.map((src, index) =>
        src ? (
          <Image
            // The same character may stand on both sides.
            key={index}
            src={src}
            alt=""
            width={256}
            height={256}
            priority
            className={cn(
              "absolute top-0 size-60 object-contain max-md:top-10 max-md:size-44",
              index === 0 ? "end-[calc(50%+1.5rem)]" : "start-[calc(50%+1.5rem)]"
            )}
            style={FIGURE_MASK}
          />
        ) : null
      )}
    </div>
  );
}

/**
 * The picture of what the page is about (a tournament's cover, a map, a community's latest event) behind its header
 * and the clear top bar. Every page about one object wears it, so each looks like its own subject and all of them
 * alike. Decorative: the header names the object.
 *
 * `field` lies evenly under a header that spans the page (a scoreboard), so it is dimmer. `figure` is a cut-out portrait (a player's main character): it stands whole over its own blurred colours. `glow` is
 * a picture too small or too close to show again (an avatar): its colours alone.
 */
export function ObjectBackdrop({
  src,
  kind = "scene"
}: Readonly<{ src: string | null | undefined; kind?: "scene" | "field" | "figure" | "glow" }>) {
  if (!src) return null;
  const picture = kind === "scene" || kind === "field";
  const mask = kind === "scene" ? `${ACROSS}, ${DOWN}` : DOWN;
  return (
    <div
      aria-hidden
      data-object-backdrop=""
      className={cn(
        LAYER,
        kind === "scene"
          ? "opacity-60 max-md:opacity-35"
          : kind === "field"
            ? "opacity-25"
            : "max-md:opacity-50"
      )}
      style={{
        maskImage: mask,
        WebkitMaskImage: mask,
        maskComposite: "intersect",
        WebkitMaskComposite: "source-in"
      }}
    >
      {picture ? (
        <Image
          src={src}
          alt=""
          fill
          priority
          sizes="100vw"
          className="object-cover object-[center_30%]"
        />
      ) : (
        <span
          className="absolute inset-y-0 end-0 w-2/3 opacity-45"
          style={{ maskImage: ACROSS, WebkitMaskImage: ACROSS }}
        >
          <Image
            src={src}
            alt=""
            fill
            sizes="256px"
            className="scale-125 object-cover blur-3xl saturate-150"
          />
        </span>
      )}
      {kind === "figure" ? (
        <Image
          src={src}
          alt=""
          width={256}
          height={256}
          priority
          className="absolute end-[23.5%] top-0 size-60 object-contain max-xl:end-4 max-xl:opacity-40"
          style={FIGURE_MASK}
        />
      ) : null}
      {/* The top bar's controls stand here. */}
      <span className="absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-[color:color-mix(in_srgb,var(--aqt-bg)_70%,transparent)] to-transparent" />
    </div>
  );
}
