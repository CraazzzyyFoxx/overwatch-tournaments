"use client";

import { useTranslations } from "next-intl";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";

import { ApiError } from "@/lib/api/error";
import { registrationTeamErrorCode, translateRegistrationTeamError } from "@/lib/registration/team-errors";
import { WordedError } from "@/lib/worded-error";

/**
 * The server answered "no", as opposed to not answering, failing itself, or asking to sign in first. A code of the team
 * table is a "no" at any status: invites that cannot be metered are refused with a 503.
 */
const isRefusal = (error: unknown) =>
  registrationTeamErrorCode(error) !== null ||
  (error instanceof ApiError && error.status < 500 && error.status !== 401);

/**
 * Why a team or invite action failed, on a public page. A refusal goes through the team table, because the server's own
 * text is English; anything else (no answer, an outage) has no entry there, and the app's describer words it.
 */
export function useTeamFailureText() {
  const t = useTranslations("registrationTeams.errors");
  const describeError = useDescribeError();
  return (error: unknown) =>
    isRefusal(error) ? translateRegistrationTeamError(t, error) : describeError(error).message;
}

type Row<V> = (variables: V) => string | number;

interface TeamFailureMeta {
  suppressErrorToast: true;
  errorTitle: string;
}

/** `row` for an action that every invite or member of a list has: only its success on the same one takes the toast away. */
export interface TeamFailureToast {
  (title: string): { meta: TeamFailureMeta; onError: (error: unknown) => void };
  <V>(
    title: string,
    row: Row<V>
  ): { meta: TeamFailureMeta & { errorRow: Row<V> }; onError: (error: unknown, variables: V) => void };
}

/**
 * `useMutation({ ...failure(t("rename.failed")), … })`: the same as a toast under a heading. The shared toast is off, it
 * would show the server's English; its title stays, for a success to take the toast away.
 */
export function useTeamFailureToast(): TeamFailureToast {
  const t = useTranslations("registrationTeams.errors");
  return <V>(title: string, row?: Row<V>) => ({
    meta: { suppressErrorToast: true as const, errorTitle: title, errorRow: row as Row<V> },
    onError: (error: unknown, variables?: V) =>
      notify.apiError(isRefusal(error) ? new WordedError(translateRegistrationTeamError(t, error)) : error, {
        title,
        row: row?.(variables as V)
      })
  });
}
