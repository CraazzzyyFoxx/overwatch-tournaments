"use client";

import { useTranslations } from "next-intl";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";

import { ApiError } from "@/lib/api/error";
import { translateRegistrationTeamError } from "@/lib/registration/team-errors";

/** The server answered "no", as opposed to not answering or failing itself. */
const isRefusal = (error: unknown) => error instanceof ApiError && error.status < 500;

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
