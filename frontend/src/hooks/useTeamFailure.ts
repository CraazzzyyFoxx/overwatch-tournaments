"use client";

import { useTranslations } from "next-intl";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";

import { ApiError } from "@/lib/api/error";
import { registrationTeamErrorCode, translateRegistrationTeamError } from "@/lib/registration/team-errors";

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

/** `onError: failure(t("rename.failed"))`: the same as a toast under a heading. The mutation suppresses the global one. */
export function useTeamFailureToast() {
  const t = useTranslations("registrationTeams.errors");
  return (title: string) => (error: unknown) => {
    if (isRefusal(error)) notify.error(title, { description: translateRegistrationTeamError(t, error) });
    else notify.apiError(error, { title });
  };
}
