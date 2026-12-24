"use client";

import { useEffect } from "react";

const RETRY_MS = 5_000;

/** Nothing instead of an error card: this page is on somebody's stream. It tries again by itself. */
export default function SceneError({
  error,
  retry
}: Readonly<{ error: Error & { digest?: string }; retry: () => void }>) {
  useEffect(() => {
    console.error(error);
    const timer = setTimeout(retry, RETRY_MS);
    return () => clearTimeout(timer);
  }, [error, retry]);
  return null;
}
