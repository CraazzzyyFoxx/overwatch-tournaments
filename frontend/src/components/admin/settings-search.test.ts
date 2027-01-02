import { expect, it } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { Tournament } from "@/types/tournament.types";
import {
  ACCOUNT_SETTINGS,
  TOURNAMENT_SETTINGS,
  tournamentSettingTarget,
  visibleAccountSettings
} from "./settings-search";

const all = [...TOURNAMENT_SETTINGS, ...ACCOUNT_SETTINGS];
const message = (dictionary: unknown, key: string) =>
  key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dictionary);

it("labels every row with a message both languages have", () => {
  const missing = all.filter((entry) => [ru, en].some((dictionary) => typeof message(dictionary, entry.label) !== "string"));
  expect(missing.map((entry) => entry.label)).toEqual([]);
});

it("gives every row words in both languages", () => {
  const oneSided = all.filter((entry) => !/[а-яё]/i.test(entry.words) || !/[a-z]/i.test(entry.words));
  expect(oneSided.map((entry) => entry.label)).toEqual([]);
});

it("lists each row once", () => {
  const labels = all.map((entry) => entry.label);
  expect(labels).toEqual([...new Set(labels)]);
});

const intake = (id: number, kind: "solo" | "team") => ({ id, kind: "registration", config: { intake: kind } });
const cup = { id: 7, flow_nodes: [intake(1, "solo"), intake(2, "team"), intake(3, "team")] } as unknown as Tournament;
const pathFor = (row: string, section: string, query = "") =>
  tournamentSettingTarget(TOURNAMENT_SETTINGS.find((entry) => entry.row === row)!, cup, {
    pathname: `/admin/tournaments/7/settings/${section}`,
    search: new URLSearchParams(query)
  }).anchor?.path;

it("opens a team row on a team registration, the chosen one when it is one", () => {
  expect(pathFor("settings-rank-min", "general")).toBe("/admin/tournaments/7/settings/admission?node=2");
  expect(pathFor("settings-rank-min", "admission", "node=1")).toBe("/admin/tournaments/7/settings/admission?node=2");
  expect(pathFor("settings-rank-min", "admission", "node=3")).toBe("/admin/tournaments/7/settings/admission?node=3");
});

it("leaves the address alone when the open registration fits, so its unsaved form is not swapped", () => {
  expect(pathFor("settings-check-in", "registration")).toBe("/admin/tournaments/7/settings/registration");
  expect(pathFor("settings-show-ranks", "registration", "node=2")).toBe(
    "/admin/tournaments/7/settings/registration?node=2"
  );
  expect(pathFor("settings-name", "registration", "node=2")).toBe("/admin/tournaments/7/settings/general");
});

it("offers account deletion to everybody but a superuser, whom the server would refuse", () => {
  const labels = (isSuperuser: boolean) => visibleAccountSettings(isSuperuser, () => true).map((entry) => entry.label);

  expect(labels(false)).toContain("accountSettings.danger.title");
  expect(labels(true)).not.toContain("accountSettings.danger.title");
});
