import { getImageProps } from "next/image";

/**
 * An image URL the canvas may load, or `null`. Only http(s) with no embedded credentials, or a same-origin path:
 * `data:`, `blob:`, `javascript:` and protocol-relative URLs never reach an `Image`.
 */
export function safeImageUrl(src: string | null | undefined, base?: string): string | null {
  if (typeof src !== "string") return null;
  const value = src.trim();
  if (!value || value.length > 2048) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try {
    const url = new URL(value, base);
    const plain = url.protocol === "http:" || url.protocol === "https:";
    return plain && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Where the canvas may fetch `src` from, best first. Art that lives on this site (a path, or this origin) is loaded
 * as is. Art from another origin usually sends no CORS headers, and the canvas would refuse to export with it, so it
 * goes through the site's own image optimizer first: `/_next/image` is same-origin and the optimizer only serves the
 * hosts in `NEXT_PUBLIC_IMAGE_REMOTE_PATTERNS`, so this is no open proxy. The URL itself comes last, for a host that
 * does send CORS headers. `width` is the pixel width the optimizer should resize to (one of the configured sizes).
 */
function imageCandidates(src: string | null | undefined, width: number): string[] {
  const base = typeof location === "undefined" ? undefined : location.href;
  const url = safeImageUrl(src, base);
  if (!url) return [];
  if (!base || url.startsWith("/") || new URL(url).origin === new URL(base).origin) return [url];
  try {
    // Fixed width, so the largest srcSet entry (the 2x) is the size asked for.
    const { props } = getImageProps({ src: url, alt: "", width, height: width, quality: 75 });
    return [props.src, url];
  } catch {
    // `next dev` throws for a host the optimizer does not serve.
    return [url];
  }
}

/**
 * Load the first of `src`'s candidates that works for the canvas. `crossOrigin="anonymous"` sends no cookies and
 * makes the browser require CORS approval; an image that does not get it fails to load instead of tainting the
 * canvas, so what is drawn can always be exported. A failure resolves `null`: whether a picture may be missing is the
 * caller's to say.
 */
export async function loadCanvasImage(
  src: string | null | undefined,
  signal: AbortSignal,
  width = 600
): Promise<HTMLImageElement | null> {
  for (const url of imageCandidates(src, width)) {
    if (signal.aborted) return null;
    const image = await loadImageFrom(url, signal);
    if (image) return image;
  }
  return null;
}

function loadImageFrom(url: string, signal: AbortSignal): Promise<HTMLImageElement | null> {
  if (signal.aborted) return Promise.resolve(null);
  const { promise, resolve } = Promise.withResolvers<HTMLImageElement | null>();
  const image = new Image();
  const settle = (value: HTMLImageElement | null) => {
    signal.removeEventListener("abort", onAbort);
    image.onload = null;
    image.onerror = null;
    resolve(value);
  };
  const onAbort = () => {
    image.src = "";
    settle(null);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  image.onload = () => settle(image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null);
  image.onerror = () => settle(null);
  image.crossOrigin = "anonymous";
  image.referrerPolicy = "no-referrer";
  image.decoding = "async";
  image.src = url;
  return promise;
}
