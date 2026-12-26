"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import type { ErrorDescription } from "@craazzzyyfoxx/admin-kit/provider";

import { ApiError, NetworkError, type ApiErrorDetail } from "@/lib/api/error";
import { WordedError } from "@/lib/worded-error";

/** A namespace of refusals addressed by the code the server sent, a plain string next-intl's typed keys refuse. */
export interface RefusalDictionary {
  (code: string, values?: ApiErrorDetail["values"]): string;
  has: (code: string) => boolean;
}

/**
 * The admin's dictionary of refusals, while the admin is open. A variable and not a context: the toaster and the
 * describer live in the root layout, above the admin's message bundle, and the dictionary is too big to ship to every
 * public page. Its namespace is left unnamed here on purpose: `check-zone-boundaries` reads names in comments too.
 */
let adminRefusals: RefusalDictionary | null = null;

/** `useAdminRefusals` lends it on mount and takes it back on the way out. */
export function lendAdminRefusals(dictionary: RefusalDictionary | null) {
  adminRefusals = dictionary;
}

/** One sentence for the same refusal of several rows. */
const lines = (texts: string[]) => [...new Set(texts)].join("\n");

/**
 * What admin-kit says about a failed request: `AdminKitProvider describeError`, and through it every toast and every
 * `useDescribeError()` in the app.
 *
 * A refusal whose code has a translation is said in the reader's language. Any other failure is worded by its status,
 * with the server's text under "Details". The exception is a write a public page was refused: its text is shown as it
 * came, because there it is the only reason a player gets.
 */
export function useErrorDescriber(): (error: unknown) => ErrorDescription {
  const flow = useTranslations("errors.flow") as unknown as RefusalDictionary;
  return useCallback(
    (error) => {
      if (error instanceof WordedError) return { message: error.message };
      if (error instanceof NetworkError) {
        return { kind: error.timedOut ? "timeout" : "network", write: error.method !== "GET" };
      }
      if (!(error instanceof ApiError)) {
        return { detail: error instanceof Error ? error.message : String(error) };
      }

      const known: string[] = [];
      const raw: string[] = [];
      for (const { code, values, msg } of error.details) {
        const dictionary = [adminRefusals, flow].find((refusals) => refusals?.has(code));
        if (dictionary) known.push(dictionary(code, values));
        else raw.push(msg);
      }

      const write = error.method !== undefined && error.method !== "GET";
      const asItCame = adminRefusals === null && error.status < 500 && write;
      return {
        status: error.status,
        requestId: error.requestId,
        write,
        message: lines(asItCame ? [...known, ...raw] : known),
        detail: asItCame ? undefined : lines(raw)
      };
    },
    [flow]
  );
}
