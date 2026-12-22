import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { RecapCardPublic } from "./RecapCardPublic";
import styles from "./page.module.css";
import { apiFetch } from "@/lib/api/fetch";
import { isRecapCardToken, parseRecapCard } from "@/components/recap/RecapCardModel";
import type { RecapCard } from "@/types/recap.types";

// A card is a private link, not a page to find: out of search, and the token never leaves in a Referer.
export const metadata: Metadata = {
  title: "Карточка итогов года",
  robots: { index: false, follow: false },
  referrer: "no-referrer"
};

type Loaded = { card: RecapCard } | { missing: true } | { failed: true };

/** Anonymous read of one published card. Its status decides the page; the server's own words never reach it. */
async function loadCard(token: string): Promise<Loaded> {
  try {
    const response = await apiFetch(`/api/v1/recap/cards/${encodeURIComponent(token)}`, {
      skipAuth: true,
      skipWorkspace: true,
      cache: "no-store",
      throwOnError: false
    });
    if (response.status === 404) return { missing: true };
    if (!response.ok) return { failed: true };
    const card = parseRecapCard(await response.json());
    return card ? { card } : { failed: true };
  } catch {
    return { failed: true };
  }
}

export default async function RecapCardPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isRecapCardToken(token)) notFound();
  const loaded = await loadCard(token);
  if ("missing" in loaded) notFound();

  return (
    <main className={styles.page}>
      {"card" in loaded ? (
        <RecapCardPublic card={loaded.card} />
      ) : (
        <div className={styles.state} role="alert">
          <h1>Карточка сейчас недоступна</h1>
          <p>Не получилось её загрузить. Обновите страницу чуть позже.</p>
        </div>
      )}
    </main>
  );
}
