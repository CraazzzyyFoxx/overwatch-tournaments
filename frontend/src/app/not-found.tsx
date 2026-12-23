import { NotFoundView } from "@/components/NotFoundView";

/**
 * Root 404: URLs that match no route at all. Rendered under `app/layout.tsx`
 * only, without the site's shell. A `notFound()` from a (site) page hits
 * `app/(site)/not-found.tsx` instead, which keeps that chrome.
 */
export default function NotFound() {
  return (
    <main className="relative isolate min-h-svh px-4 py-6 md:px-10">
      <NotFoundView />
    </main>
  );
}
