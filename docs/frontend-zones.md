# Frontend zones

The frontend is **one** Next deployable (`frontend/`, `output: standalone`, one container
behind nginx). It is not a micro-frontend architecture and does not need to be: Next already
route-splits the client bundle, a cold `next build` is ~75 s and a cold `tsc --noEmit` ~45 s.
What it *is* is a large tree — ~1.4k files, ~270k lines — cut into route zones whose seams are
checked, so that separating them later is a move of directories rather than an archaeology
project.

`bun run lint:zones` (`frontend/scripts/check-zone-boundaries.mjs`) is the gate. It runs in CI
next to the linter and fails the build on any violation.

## The zones

| Zone | Owns | Size |
| --- | --- | --- |
| `web` | `src/app/(site)/**` except the draft room — home, tournaments, users/stats, docs, legal, invite, scrims | 315 files / 65k lines |
| `admin` | `src/app/admin/**` **and** `src/components/admin/**` | 359 files / 80k lines |
| `tools` | `src/app/balancer/**`, `src/app/(site)/draft/**` | 81 files / 21k lines |
| `cast` | `src/app/cast/**` — a community's broadcast: the caster's panel and the scenes OBS and other sites show, and a player's own match for their stream, without the site's shell | 8 files |
| *shared* | everything below | 657 files / 104k lines |

`src/app/api/**` (route handlers) and `src/app/actions/**` (server actions) are Next's
server-entry conventions, not zones: any zone may call them.

Everything else is **shared**, importable by every zone, and forbidden from importing any zone:

```
src/lib  src/hooks  src/stores  src/services  src/types  src/utils  src/i18n  src/config
src/components/ui           shadcn primitives
src/components/kit          cross-zone application kit (SaveBar, StatusPill, Inspector,
                            FilterBar, Combobox, ConfirmDialog, WizardShell, tone, …)
@craazzzyyfoxx/admin-kit    the sortable/filterable/selectable table (`/data-table`), the form kit
                            (`/kit/*`) and the primitives it is built on (`/ui/*`); a package, so
                            it is outside the zone graph
src/components/*            every other feature component library (balancer, draft,
                            registration, bracket, roster-shape, tournaments, match, …)
```

## The three rules

**Z1 — a route zone must not import another route zone.**
`app/(site)/…` may not import `app/admin/…`, and vice versa. Cross-zone navigation is a full
page load in any future split, so anything two zones both need is shared code, not a reach
across the fence. `app/balancer` and `app/(site)/draft` are one zone (`tools`) and may import
each other.

**Z2 — nothing outside `src/app` may import from `src/app`.**
A `lib/` module that imports a route inverts the dependency: the shared layer then cannot be
built, tested, or moved without the route tree. This is the rule that was broken when
`lib/realtime/resources.ts` imported the admin tournament workspace's query keys.

**Z3 — `src/components/admin` is admin-private.**
Only `app/admin/**` (and `components/admin/**` itself) may import it. `components/admin` is
allowed to import `app/admin` — it is that zone's own component library and the exception is
declared in the gate.

## How to satisfy them

Two zones need the same thing. In order of preference:

1. **It is pure logic** (a model, a projection, a formatter, a query-key factory) → `src/lib/`.
2. **It is a hook** → `src/hooks/`.
3. **It is a presentational primitive with no domain knowledge** → `src/components/kit/`.
4. **It is a feature component** → `src/components/<feature>/`, imported by both zones.
5. **It is genuinely one zone's screen** and the other zone wants to embed it → the screen
   moves to `src/components/<feature>/` and both routes render it. `app/admin/…/registration/*`
   renders `components/balancer/*` this way.

Never: a relative `../../admin/…` climb, and never a re-export shim to launder the direction.

## Discipline modules (Z6, Z7)

A game's frontend lives in `src/disciplines/<code>/` (the local registry of P7; no remote modules). Core
reaches it only through three ports, so a game can be added, removed or moved without touching core:

```
src/disciplines/types.ts             slot props and module shapes (types only)
src/disciplines/DisciplineWidget.tsx the host: renders a slot when capability and renderer allow it
src/disciplines/registry/<family>.ts one loader per slot family (rank, pregame, admin, match, profile,
                                     analytics); unknown code -> null, never another game
src/disciplines/<code>/<family>.ts   a module's entrypoint for that family (no <code>/index.ts)
```

**Z6 — outside `src/disciplines`, only `types`, `DisciplineWidget` and `registry/<family>` are importable.**
`registry/create.ts` is the registries' internal helper, not a port. Static, dynamic and `require` imports all
count; `import type` is erased like everywhere else in the gate.

**Z7 — only `registry/<family>.ts` imports a module, and only its `<code>/<family>.ts` entrypoint.** A module
never imports another module or anything under `src/app` — routes, `app/api|actions|bff` and root entries
such as `app/not-found` alike (`components/admin` is Z3's). Shared non-route code (`lib`, `components/*`,
`services`, `hooks`) is fine.

Test code — exactly `*.test.ts(x)` (so `*.behavior.test.tsx` too) and `src/test/**` — is exempt from "who may
import a module": parity oracles reproduce a module's pure helpers (`src/test/native-ladder.ts`, the users
parity readers). Runtime code never is, and neither are harnesses, fixtures or `*.spec`/`*.behavior.ts` files
outside `src/test/`. The D99 literal gate excludes exactly the same files.
`src/disciplines/zone-boundaries.test.ts` runs the gate on a built tree.

The string side of the same boundary — a game code, role, catalog label, identity or stat token written
outside its module — is the backend's D99 literal gate (`backend/scripts/check_discipline_literals.py`, run by
`lint-backend.yml`), which scans `frontend/src` too. Its explicit exceptions, each with an owner and removal
event, are `backend/scripts/discipline_literal_exceptions.json`.

## Why the tree is dynamic

The root layout reads `cookies()` (locale, cookie-consent) and the proxy injects
`x-owt-workspace-id` from the request host. That makes every route request-time;
segment `export const dynamic = "force-dynamic"` is documentation of the same
fact. Prefetching a link is therefore a full server render — `prefetch={false}`
on the chrome and `HoverPrefetchLink` on dense surfaces exist because of that,
not as a style preference. Changing the model means putting tenant (and maybe
locale) in the path, which is a routing project, not a flag flip.

## What a split would still have to solve

If a real trigger ever appears (build > 8 min, a second team blocked on deploys, admin on a
separate host, divergent framework versions), the cheapest shape is Next multi-zone —
`basePath` + `assetPrefix` per zone, nginx routing the prefixes, no Module Federation. Four
things in this codebase are single-instance today and would need an owner first:

1. **QueryClient** — a module singleton in `app/providers.tsx`. Separate zones mean separate
   caches; realtime invalidation (`lib/realtime/resources.ts`) stops crossing zones.
2. **The realtime WebSocket** — one `/ws` per tab today. Per-zone sockets multiply against the
   gateway's origin check and nginx's rate-limit zones.
3. **Proactive token refresh** — `hooks/use-proactive-token-refresh.ts` rotates the refresh
   token. Two zones rotating concurrently race and log the user out. Needs a single writer
   (Web Locks / `BroadcastChannel`).
4. **Host → workspace resolution** — `src/proxy.ts` resolves the request host to a
   workspace and injects `x-owt-workspace-id`, with its own 60 s TTL cache. N zones would run
   N copies of that lookup and N caches. Moving it to the edge is the obvious answer *then*
   and deliberately not now: the rule it implements (platform subdomain, or a custom domain
   whose DNS TXT verification has completed) lives in Python
   (`backend/app-service/src/rpc/workspaces.py` `by_host`, `backend/shared/tenancy/hostnames.py`),
   and a second implementation on the hot path of every page view would silently render
   tenants as the platform site the day the two drift. What *did* move to the edge is header
   hygiene: `nginx/nginx.conf` drops client-supplied `x-owt-*` scoping headers from inbound
   requests, so the trust boundary — not the app being scoped — is what refuses a spoofed
   `x-owt-workspace-id`. The proxy still deletes before setting; two independent barriers.

## Message payload

The browser gets the texts as files, not inside the pages. `NextIntlClientProvider` serialises whatever `messages` it
is given into the RSC payload, so until December 2026 every page, and every `router.refresh()`, carried ~120 kB of
gzipped texts it had already sent. Now `src/i18n/ZoneIntlProvider.tsx` puts only an address into the page
(`/bff/messages/{locale}/{zone}?v={hash}`, `src/app/bff/messages/`) with a `preload` for it, and its client half
(`ZoneMessages.tsx`) reads the file. The hash is of the content, so the browser keeps a file for good and downloads it
again only after a release that changed its texts. A page is visible at once and comes alive when both its scripts and
its texts are here; a failed download is repeated until it succeeds.

The root layout loads `root` on every page, and a zone's file holds only what `root` does not:

| File | gzip `ru` | gzip `en` |
| --- | --- | --- |
| `root` | 67 kB | 52 kB |
| `web` | 54 kB | 42 kB |
| `admin` | 151 kB | 116 kB |
| `tools` | 52 kB | 41 kB |
| `cast` | 24 kB | 19 kB |

`src/i18n/zones.test.ts` holds a limit for each file. Over it, split a namespace (`SPLIT`, below) or raise the limit
knowingly.

**The bundle is mounted by the layout that owns the zone**, not chosen from the request path.
`src/i18n/ZoneIntlProvider.tsx` takes a zone; `app/layout.tsx` mounts `root` for the chrome it renders
outside `{children}` (auth modal, account settings, cookie notice, toaster) and `app/(site)`, `app/admin`, `app/balancer` and `app/(site)/draft` each
mount their own inside it: the draft room stands in the site's shell, which keeps the `web` bundle,
and reads `tools` below it. Rule Z5 of the gate checks that every zone does.

This is not a style preference. A client-side navigation re-renders only the segments below the
deepest *shared* layout, so the first version — one provider in the root layout, fed by an
`x-owt-zone` header the proxy set from the pathname — kept whatever bundle the first page
load picked, for the life of the tab. Clicking through from a tournament page to its draft room
rendered 20 raw `draftRedesign.*` keys, because the root layout never re-rendered and the tab
was still holding the `web` bundle. A zone's own layout re-renders exactly when its zone is
entered, which is exactly when the bundle must change. `src/i18n/request.ts` returns the
whole tree: server rendering pays no payload for a message it does not render.

`use-intl`'s `IntlProvider` replaces `messages` rather than merging with the parent, so `ZoneMessages`
merges a zone's file over what the providers above it have loaded.

`src/i18n/zone-namespaces.json` is **generated**: `bun run lint:zones --write-i18n` walks the
import graph from each zone's route entries and collects every namespace any reachable module
could address. Rule Z4 of the gate recomputes it and fails on drift, so the map cannot rot as
code moves. A directory import (`@/components/x` → `…/index`) resolves to its index file; before
it did, the edge dangled and the modules behind it were invisible to Z4. The one namespace not in
`en.json` is `adminKit`, the table and form kit's own strings, merged in by `i18n/dictionary.ts`: any
module importing `@craazzzyyfoxx/admin-kit/*` brings it into its zone.

The collection is deliberately over-inclusive. The dominant call-site idiom is a bare
`useTranslations()` plus absolute dotted keys — `t("users.profile.title")` — and some of those
keys are built from template literals, so no analysis can *prove* which namespaces a module
needs. An extra namespace in a bundle costs payload; a missing one renders the raw dotted key
to a user. Only the safe direction of that error is acceptable, which is also why
`request.ts` now warns on `MISSING_MESSAGE` outside production instead of swallowing it.

Two refinements narrow it where the cost was real. Query-key factories (`*/query-keys.ts`) are
not scanned: `["teams", id]` is a cache key, not the `teams` namespace. And a namespace listed in
the generator's `SPLIT` (`pickBan`, ~33 kB of constructor and room copy; `balancerTool`; `cast`) ships by subtree:
a module's dotted literal (`"pickBan.rules.preset"`, or the static head of
`` `pickBan.room.${key}` ``) is what it needs, a zone ships the union of its modules' subtrees,
and the whole namespace only when one of them names it bare. A dotted literal with no message under
it is another vocabulary (`"cast.control"` is a permission) and ships nothing. `zoneMessages` projects a dotted
entry into fresh nodes under the same key path, so `useTranslations("pickBan.rules.preset")`
reads it unchanged. That keeps the mix settings in the root chrome and the mix header in `tools`
to the preset names and two labels.
