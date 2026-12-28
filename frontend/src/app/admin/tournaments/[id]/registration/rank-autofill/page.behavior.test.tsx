// @vitest-environment happy-dom
//
// The node picker is not a link, so the save bar's own guard never sees it: switching the node with typed ranks asks
// first, without them it just switches.
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import RankAutofillSubRoutePage from "./page";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const setParams = vi.fn();

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "80" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() })
}));
vi.mock("@/hooks/useQueryParams", () => ({ useQueryParams: () => ({ setParams }) }));
vi.mock("@/hooks/useFlowNodeParam", () => ({ FLOW_NODE_PARAM: "node", useFlowNodeParam: () => 7 }));
vi.mock("../../hubQueries", () => ({ tabFallback: null, useHubTournamentQuery: () => ({ data: undefined }) }));
vi.mock("@/components/kit/FlowNodeSelect", () => ({
  FlowNodeSelect: ({ onChange }: { onChange: (nodeId: number) => void }) => (
    <button onClick={() => onChange(8)}>other node</button>
  )
}));
vi.mock("@/components/balancer/rank-autofill/RankAutofillPage", () => ({
  default: ({ onUnsavedChange }: { onUnsavedChange: (unsaved: boolean) => void }) => (
    <button onClick={() => onUnsavedChange(true)}>type</button>
  )
}));

const press = (label: string) =>
  act(async () => {
    [...document.querySelectorAll("button")].find((node) => node.textContent === label)!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(async () => {
  setParams.mockReset();
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <NextIntlClientProvider locale="en" messages={en}>
        <RankAutofillSubRoutePage />
      </NextIntlClientProvider>
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
});

afterEach(() => {
  document.body.innerHTML = "";
});

it("switches the node at once while nothing is typed", async () => {
  await press("other node");
  expect(setParams).toHaveBeenCalledWith({ node: 8 });
});

it("asks before switching away from typed ranks", async () => {
  await press("type");
  await press("other node");
  expect(setParams).not.toHaveBeenCalled();
  await press("Leave without saving");
  expect(setParams).toHaveBeenCalledWith({ node: 8 });
});
