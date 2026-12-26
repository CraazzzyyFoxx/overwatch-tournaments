"use client";

import {
  isServer,
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider
} from "@tanstack/react-query";
import { mutationFailures, queryFailures } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { nextAdapter } from "@craazzzyyfoxx/admin-kit/next";
import { AdminKitProvider } from "@craazzzyyfoxx/admin-kit/provider";
import React from "react";

import AuthBootstrap from "@/components/auth/AuthBootstrap";
import WorkspaceBootstrap from "@/components/workspace/WorkspaceBootstrap";
import { useErrorDescriber } from "@/hooks/useErrorDescriber";
import { ApiError, isDivisionGridRequired, isNotFoundError } from "@/lib/api/error";
import { useAuthModalStore } from "@/stores/auth-modal.store";

export function makeQueryClient() {
  return new QueryClient({
    // One failure is said once. A read that failed is the screen's to say; the kit toasts it only when nobody passed its
    // `error` to a `PageStateCard`, a `LoadErrorNote` or a table. A failed mutation is a toast under its
    // `meta.errorTitle`, or none (`suppressErrorToast`) when its form or dialog says it.
    queryCache: new QueryCache(
      queryFailures(
        (error, query) =>
          (query.meta?.rendersGridRefusal === true && isDivisionGridRequired(error)) ||
          (query.meta?.quietNotFound === true && isNotFoundError(error)) ||
          // 401s are owned by the token-refresh / login flow — don't spam logged-out users.
          (error instanceof ApiError && error.status === 401)
      )
    ),
    mutationCache: new MutationCache(mutationFailures),
    defaultOptions: {
      // By default a write made offline waits without a word and goes out by itself when the network is back, minutes
      // later. It fails at once instead, and the toast says there is no connection.
      mutations: { networkMode: "always" },
      queries: {
        staleTime: 60 * 1000,
        refetchOnWindowFocus: true,
        // NEVER retry a gateway backpressure answer. 503 ("rpc unavailable")
        // means the gateway's per-queue in-flight cap shed the call because
        // that queue is already saturated, and 504 means the upstream worker
        // did not reply in time; TanStack's default (3 retries) turned every
        // such read into four requests inside ~7s — aimed at the one queue
        // that is already over capacity, and billed as four Sentry events
        // (OWT-TOURNAMENTS-23M). Nor a missing division grid: the refusal holds until an organizer publishes
        // one, so a retry only delays the notice. Everything else keeps the default.
        retry: (failureCount, error) =>
          !(error instanceof ApiError && (error.status === 503 || error.status === 504)) &&
          !isDivisionGridRequired(error) &&
          failureCount < 3
      }
    }
  });
}

let browserQueryClient: QueryClient | undefined = undefined;

function getQueryClient() {
  if (isServer) {
    return makeQueryClient();
  }
  if (!browserQueryClient) browserQueryClient = makeQueryClient();
  return browserQueryClient;
}

export function Providers({ children }: Readonly<{ children: React.ReactNode }>) {
  const queryClient = getQueryClient();
  const describeError = useErrorDescriber();
  const openSignIn = useAuthModalStore((state) => state.open);
  const signIn = React.useCallback(
    () => openSignIn(window.location.pathname + window.location.search),
    [openSignIn]
  );

  return (
    <QueryClientProvider client={queryClient}>
      <AdminKitProvider adapter={nextAdapter} describeError={describeError} onSignIn={signIn}>
        <AuthBootstrap />
        <WorkspaceBootstrap />
        {children}
      </AdminKitProvider>
    </QueryClientProvider>
  );
}
