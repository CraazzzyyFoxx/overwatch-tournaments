import { apiFetch } from "@/lib/api/fetch";
import { ApiError } from "@/lib/api/error";
import type { RecapCardKind } from "@/types/recap.types";

import { isRecapCardToken } from "./RecapCardModel";

/** The recap API is not workspace-scoped: the card belongs to the account, not to a tenant. */
const REQUEST = { skipWorkspace: true } as const;

const cardsPath = (year: number) => `/api/v1/recap/${encodeURIComponent(String(year))}/cards`;

/** Turn a card on: `POST` with no body. Resolves with the new share token. */
export async function publishRecapCard(
  year: number,
  scope: string,
  kind: RecapCardKind,
  signal: AbortSignal
): Promise<string> {
  const response = await apiFetch(cardsPath(year), {
    ...REQUEST,
    method: "POST",
    query: { scope, kind },
    signal
  });
  const body: unknown = await response.json();
  const token =
    typeof body === "object" && body !== null && "token" in body ? body.token : undefined;
  if (!isRecapCardToken(token)) throw new Error("recap: publish answered without a usable token");
  return token;
}

/** Turn a card off: the old link stops working. `false` means there was nothing to revoke. */
export async function revokeRecapCard(
  year: number,
  scope: string,
  kind: RecapCardKind,
  signal: AbortSignal
): Promise<boolean> {
  const response = await apiFetch(cardsPath(year), {
    ...REQUEST,
    method: "DELETE",
    query: { scope, kind },
    signal
  });
  const body: unknown = await response.json();
  return typeof body === "object" && body !== null && "revoked" in body && body.revoked === true;
}

/**
 * What the owner may read about a failed publish or revoke. The server's own message is never shown: it can
 * carry internals, and the owner needs the next step, not the cause.
 */
export function recapShareErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "Войдите в аккаунт, чтобы управлять ссылками на карточки.";
    if (error.status === 403) return "Ссылками на эти итоги управлять нельзя.";
    if (error.status === 404 || error.status === 409)
      return "Итоги ещё недоступны для публикации. Обновите страницу.";
    if (error.status === 429) return "Слишком много запросов. Попробуйте через минуту.";
  } else if (error instanceof TypeError) {
    return "Нет связи с сервером. Проверьте соединение и попробуйте ещё раз.";
  }
  return "Не удалось изменить ссылку. Попробуйте ещё раз.";
}
