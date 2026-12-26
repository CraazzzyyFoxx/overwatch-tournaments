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

export interface TeamFailure {
  meta: { suppressErrorToast: true; errorTitle: string };
  onError: (error: unknown) => void;
}

/**
 * `useMutation({ ...failure(t("rename.failed")), … })`: the same as a toast under a heading. The shared toast is off, it
 * would show the server's English; its title stays, for a success to take the toast away.
 */
export function useTeamFailureToast() {
  const t = useTranslations("registrationTeams.errors");
  return (title: string): TeamFailure => ({
    meta: { suppressErrorToast: true, errorTitle: title },
    onError: (error: unknown) =>
      notify.apiError(isRefusal(error) ? new WordedError(translateRegistrationTeamError(t, error)) : error, { title })
  });
}
