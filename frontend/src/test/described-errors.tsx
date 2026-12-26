import type { ReactNode } from "react";
import { nextAdapter } from "@craazzzyyfoxx/admin-kit/next";
import { AdminKitProvider } from "@craazzzyyfoxx/admin-kit/provider";

import { useAdminRefusals } from "@/hooks/useAdminRefusals";
import { useErrorDescriber } from "@/hooks/useErrorDescriber";

/** Failures worded as the admin panel words them, refusals by their code; a bare suite shows the error's own message. */
export function DescribedErrors({ children }: Readonly<{ children: ReactNode }>) {
  const describeError = useErrorDescriber();
  useAdminRefusals();
  return (
    <AdminKitProvider adapter={nextAdapter} describeError={describeError}>
      {children}
    </AdminKitProvider>
  );
}
