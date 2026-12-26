import ZONE_NAMESPACES from "./zone-namespaces.json";

/**
 * Route zones, as `docs/frontend-zones.md` defines them. The i18n concern here
 * is weight: each zone's messages are a file of their own, so a visitor never
 * downloads the admin draft console's strings, the quota editor's or the
 * registration form builder's.
 *
 * The file is chosen by the LAYOUT that renders it (`ZoneIntlProvider`), not
 * by the request path: a client-side navigation re-renders only the segments
 * below the deepest shared layout, so a root-layout provider keeps the bundle
 * of whatever page was loaded first. Going /tournaments → /draft/x that way
 * left the draft room reading the web bundle and rendering the draft console's
 * own keys raw. A zone's layout, by construction, re-renders exactly when
 * its zone is entered.
 */
export type Zone = keyof typeof ZONE_NAMESPACES;

export const ZONES = Object.keys(ZONE_NAMESPACES) as readonly Zone[];

export const isZone = (value: string): value is Zone => Object.hasOwn(ZONE_NAMESPACES, value);

export interface MessageTree {
  [key: string]: string | MessageTree;
}

/** Shipped by the root file: the entry itself, or the namespace it is a subtree of. */
const inRoot = (entry: string) => ZONE_NAMESPACES.root.some((root) => entry === root || entry.startsWith(`${root}.`));

/**
 * What the zone's file holds: its slice of the message tree without what the root file already brought, since the root
 * layout mounts that one on every page. An entry is a namespace (`"common"`) or a dotted subtree of one
 * (`"pickBan.rules.preset"`), which lands under the same key path, so `useTranslations("pickBan.rules.preset")` reads
 * it unchanged. Leaves are aliased, not cloned: the cost is one object with a few dozen references (plus one fresh
 * node per projected level), not a copy of the dictionary.
 */
export function zoneMessages(all: MessageTree, zone: Zone): MessageTree {
  const picked: MessageTree = {};
  for (const entry of ZONE_NAMESPACES[zone]) {
    if (zone !== "root" && inRoot(entry)) continue;
    const path = entry.split(".");
    let source = all;
    let target = picked;
    for (const [depth, key] of path.entries()) {
      // Missing (a path past a leaf too), or already shipped whole by a shorter entry.
      if (!Object.hasOwn(source, key) || target[key] === source[key]) break;
      if (depth === path.length - 1) {
        target[key] = source[key];
        break;
      }
      // A fresh node per level: the source tree is every request's, and is never written to.
      target = (target[key] ??= {}) as MessageTree;
      source = source[key] as MessageTree;
    }
  }
  return picked;
}
