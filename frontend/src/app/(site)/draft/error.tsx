"use client";

import { RouteErrorCard } from "@/components/RouteErrorCard";

/**
 * Route-segment error boundary for the draft room. Renders inside
 * `draft/layout.tsx`, which mounts the `tools` message bundle.
 */
export default function DraftError({
  error,
  retry
}: Readonly<{
  error: Error & { digest?: string };
  retry: () => void;
}>) {
  return <RouteErrorCard error={error} retry={retry} homeHref="/" />;
}
