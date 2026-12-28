import { mergeMessages } from "@/i18n/ZoneMessages";
import { zoneMessages, type MessageTree, type Zone } from "@/i18n/zones";

/** What a page of the zone can say: the root file, which every page loads, and the zone's own on top. */
export function pageMessages<T extends MessageTree>(all: T, zone: Zone): T {
  const root = zoneMessages(all, "root");
  return (zone === "root" ? root : mergeMessages(root, zoneMessages(all, zone))) as T;
}
