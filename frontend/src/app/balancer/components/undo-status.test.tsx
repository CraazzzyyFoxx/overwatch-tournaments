import type { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import balancerAdminService from "@/services/balancer-admin.service";
import { useBalancerMutations } from "./useBalancerMutations";

// `useBalancerMutations` is called here as a plain function, outside any provider.
vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<{ createTranslator: typeof createTranslator }>();
  const { default: en } = await import("@/i18n/messages/en.json");
  return {
    ...actual,
    useTranslations: (namespace?: string) =>
      actual.createTranslator({ locale: "en", messages: en, namespace: namespace as never })
  };
});
vi.mock("@tanstack/react-query", () => ({
  useMutation: (options: { mutationFn: (variables: unknown) => unknown }) => ({ ...options, mutate: options.mutationFn })
}));
vi.mock("@craazzzyyfoxx/admin-kit/kit/notify", () => ({ notify: { success: vi.fn() } }));

/** Two nodes feed the pool: 1 and 2 are the first one's, 3 to 5 the second one's. */
const ROWS: Record<number, object[]> = {
  10: [
    { id: 1, balancer_status: "ready", exclude_reason: null },
    { id: 2, balancer_status: "incomplete", exclude_reason: null }
  ],
  20: [
    { id: 3, balancer_status: "excluded", exclude_reason: "manual_exclusion" },
    { id: 4, balancer_status: "waiting", exclude_reason: null },
    { id: 5, balancer_status: "ready", exclude_reason: null }
  ]
};

type Mutation = {
  onMutate: (variables: object) => unknown;
  onSuccess: (data: object, variables: object, prior: unknown) => void;
};

const include = vi.spyOn(balancerAdminService, "bulkAddToBalancer").mockResolvedValue({ updated: 1, skipped: 0 } as never);
const setStatus = vi
  .spyOn(balancerAdminService, "bulkSetBalancerStatus")
  .mockResolvedValue({ updated: 1, skipped: 0 });

beforeEach(() => vi.clearAllMocks());

describe("undoing a status change", () => {
  it("offers nothing to undo when the server changed nobody", () => {
    const { bulkPoolMembershipMutation } = useBalancerMutations({
      tournamentId: 80,
      registrationNodeIds: [10, 20],
      queryClient: { getQueryData: (key: unknown[]) => ROWS[key.at(-1) as number], setQueriesData: vi.fn() }
    } as unknown as Parameters<typeof useBalancerMutations>[0]);
    const { onMutate, onSuccess } = bulkPoolMembershipMutation as unknown as Mutation;
    const variables = { playerIds: [1], isInPool: true };
    onSuccess({ updated: 0, isInPool: true }, variables, onMutate(variables));

    expect(vi.mocked(notify.success).mock.calls[0]![1]).toBeUndefined();
  });

  it("gives every player their own previous status back, in the node they came from", () => {
    const { bulkPoolMembershipMutation } = useBalancerMutations({
      tournamentId: 80,
      registrationNodeIds: [10, 20],
      queryClient: { getQueryData: (key: unknown[]) => ROWS[key.at(-1) as number], setQueriesData: vi.fn() }
    } as unknown as Parameters<typeof useBalancerMutations>[0]);
    const { onMutate, onSuccess } = bulkPoolMembershipMutation as unknown as Mutation;
    const variables = { playerIds: [1, 2, 3, 4, 5], isInPool: false };

    const prior = onMutate(variables);
    // The pool is read again before the undo is pressed, and shows the same player in another node.
    const [first] = ROWS[10]!;
    ROWS[10] = [];
    ROWS[20] = [...ROWS[20]!, first!];
    onSuccess({ updated: 5, isInPool: false }, variables, prior);
    const undo = vi.mocked(notify.success).mock.calls[0]![1]!.action as { onClick: () => void };
    undo.onClick();

    // Ready and incomplete cannot be set by hand: they are read from the ranks when the player joins the pool.
    expect(include.mock.calls).toEqual([
      [80, 10, [1, 2]],
      [80, 20, [5]]
    ]);
    expect(setStatus.mock.calls).toEqual([
      [80, 20, { registration_ids: [3], balancer_status: "excluded", exclude_reason: "manual_exclusion" }],
      [80, 20, { registration_ids: [4], balancer_status: "waiting", exclude_reason: null }]
    ]);
  });
});
