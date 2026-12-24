"use client";

import Image from "@/components/ui/image";
import type { CastAsset } from "@/types/cast.types";

/** A file as a picture inside a `relative` box: the frame itself, a loop's first frame, a few letters of a font. */
export function AssetPreview({ asset }: Readonly<{ asset: CastAsset }>) {
  if (asset.kind === "font") {
    return (
      <span aria-hidden className="absolute inset-0 grid place-items-center text-title">
        <style>{`@font-face{font-family:cast-file-${asset.id};src:url(${JSON.stringify(asset.url)})}`}</style>
        <span style={{ fontFamily: `cast-file-${asset.id}, var(--aqt-display)` }}>Abc Где</span>
      </span>
    );
  }
  if (asset.kind === "video") {
    return (
      <video
        src={asset.url}
        muted
        playsInline
        preload="metadata"
        aria-hidden
        tabIndex={-1}
        className="absolute inset-0 size-full object-contain"
      />
    );
  }
  return <Image src={asset.url} alt="" fill sizes="160px" className="object-contain" />;
}

const FALLBACK_SIZE = { w: 640, h: 360 };

/** The file's own pixels, so it lands on the canvas undistorted. */
export function readMediaSize(asset: CastAsset): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const settle = (w: number, h: number) => resolve(w > 0 && h > 0 ? { w, h } : FALLBACK_SIZE);
    if (asset.kind === "video") {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.onloadedmetadata = () => settle(video.videoWidth, video.videoHeight);
      video.onerror = () => settle(0, 0);
      video.src = asset.url;
    } else {
      const image = new window.Image();
      image.onload = () => settle(image.naturalWidth, image.naturalHeight);
      image.onerror = () => settle(0, 0);
      image.src = asset.url;
    }
  });
}
