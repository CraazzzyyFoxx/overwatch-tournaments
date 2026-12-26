import "@tanstack/react-query";
import type { MutationFailureMeta } from "@craazzzyyfoxx/admin-kit/kit/request-failures";

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: {
      /** No toast for this read's failure: it is a hint, or the screen says it without the `error` at hand. */
      suppressErrorToast?: boolean;
      /** The surface renders a `division_grid_required` refusal as `MissingGridNotice`: no toast for that one. */
      rendersGridRefusal?: boolean;
      /** The surface has a fallback for a missing object: no toast for a 404. */
      quietNotFound?: boolean;
    };
    mutationMeta: MutationFailureMeta;
  }
}
