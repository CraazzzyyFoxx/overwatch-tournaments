"use client";

import { createContext, useContext } from "react";

import pickBanService from "@/services/pickBan.service";

export type PickBanApi = Pick<
  typeof pickBanService,
  "performPickBanAction" | "submitDraft" | "disputeStep" | "electOpener" | "undoLastAction"
>;

export const PickBanApiContext = createContext<PickBanApi>(pickBanService);

export function usePickBanApi() {
  return useContext(PickBanApiContext);
}
