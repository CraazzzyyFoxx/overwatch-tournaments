# Users, players, and workspace membership

The canonical OWT identity reference: who a "user" is, how `auth.user` differs from `players.user`, what a virtual player and an auth-player are, how a person enters a workspace, and how an account is linked to a game profile.

State: the current code after the identity/workspace refactor and the rank rework (`balancer.member_rank`). This document describes *how it is*; §4 records why.

**Related documents**

- System overview: [`docs/architecture.md`](./architecture.md)
- ERD: [`docs/database_erd.md`](./database_erd.md)

**Reading paths**

| Who | What to read |
|---|---|
| New developer | §1 → §2 → §3 → §8 |
| Architect / reviewer | §1 → §2 → §4 → §7 |
| Touching login / OAuth / link | §5 → §6 → §10 |
| Touching registration / roster / achievements | §3.3 → §8.3 → §9 |
| Touching balancer / custom games / ranks | §3.4 → §3.5 → §8.3 |
| Operations / support | §10 → §11 → glossary |

---

## 1. Executive summary

There is no single "user" entity in the system. There are **four independent layers** that sometimes converge on one person and sometimes live apart for years.

| Layer | Table | Question it answers |
|---|---|---|
| Login | `auth.user` | Who can sign in, and what may this session do? |
| Game identity | `players.user` | Who is this person across tournaments, logs, and statistics? |
| Tenant membership | `public.workspace_member` | Does this player exist *in this* workspace? The mix roster is the same set of rows. |
| Ranks | `balancer.member_rank` + `registration_role.rank_value` | What SR does a member have in a role: author book, workspace canon, registration, OW snapshot. |

The invariant all of this separation exists for:

> A player can exist without an account. An account without a player is a hole: you cannot hang a `workspace_member` on it. That is why every signup immediately creates a bare `players.user`.

The account-to-player link is a **1:0..1 bijection**:

```
auth.user  1 ────── 0..1  players.user
                          ▲
                          │ auth_user_id UNIQUE NULL
```

- `players.user.auth_user_id IS NULL` — a **virtual player**: an identity from match logs, CSV, a sheet import, or being added to the mix roster. Cannot sign in.
- `players.user.auth_user_id = N` — an **auth-player**: the same game profile, owned by a specific `auth.user`. An account cannot have two players.

`workspace_member` is anchored on `player_id`, not on `auth_user_id`. That is why a virtual player can sit in a roster and carry registrations and achievements without ever logging in. RBAC (`user_roles`) stays on `auth.user`: permissions appear only after linking.

The mix roster is not a separate table. An organizer adds a BattleTag through `workspace_roster.ensure_member_for_battle_tag`: a virtual `players.user` plus a `workspace_member`. No RBAC is granted (there is no `auth_user_id`).

---

## 2. Architecture overview

```mermaid
flowchart TB
  subgraph login["Layer 0 — login"]
    AU["auth.user\nemail / username / password"]
    OC["auth.oauth_connections\nprovider + provider_user_id"]
    UR["auth.user_roles\nRBAC grants"]
    DENY["auth.user_permission_deny\nglobal or workspace"]
    AU --> OC
    AU --> UR
    AU --> DENY
  end

  subgraph game["Layer 1 — game identity"]
    PU["players.user\nname UNIQUE\nauth_user_id?"]
    SA["players.social_account\nbattlenet / discord / twitch / …"]
    PU --> SA
  end

  subgraph tenant["Layer 2 — tenant"]
    WM["workspace_member\nworkspace_id + player_id"]
  end

  subgraph mix["Layer 3 — pool and ranks"]
    MR["member_rank\ncanon: author IS NULL\nbook: author_user_id"]
    CG["custom_game_player\nno rank of its own"]
  end

  subgraph domain["Layer 4 — domain"]
    REG["registration.registration\nregistration.role.rank_value"]
    TP["tournament.player"]
    ACH["achievements.*"]
    DRAFT["draft.*"]
    OW["rank.rank_snapshot"]
  end

  AU -.->|"1:0..1 auth_user_id"| PU
  PU --> WM
  WM --> MR
  WM --> CG
  WM --> REG
  WM --> TP
  WM --> ACH
  WM --> DRAFT
  PU --> OW
  REG --> WM
```

**Ownership boundaries**

Every service below writes identity tables, but only through one writer module per table (`backend/ARCHITECTURE.md`, "Cross-service data access", guarded by `backend/tests/test_identity_write_ownership.py`): a player row is born in `UserRepository.create_player` / `ensure_for_auth_user` and linked in `UserRepository.link_auth_user`, social accounts go through `SocialIdentityService`, workspace role grants through `shared/rbac/bootstrap.py`.

| Service | What it writes |
|---|---|
| `identity-service` | `auth.user`, OAuth, RBAC, self-service / admin player link, signup provisioning of `players.user`, the account's avatar (on its player) |
| `app-service` | CRUD for `players.user` and social accounts, user merge (including its `auth.*` half, `shared/repository/auth_merge.py`), `workspace.add_member` |
| `tournament-service` | `ensure_player_identity`, `get_or_create_workspace_member` on registration, scrim captains' players, tournament rank resolution |
| `stats-service` | Creating / reusing `players.user` from match logs, anchoring the roster through `workspace_member` |
| `balancer-service` | Workspace roster (including new virtual players), `member_rank`, custom games |

One PostgreSQL, one SQLAlchemy metadata. Schemas: `auth`, `players`, `public` (`workspace` / `workspace_member`), `balancer`.

---

## 3. Mental model

"Virtual player" and "auth-player" are not class names in the code. They are conversational labels on top of columns. The canonical vocabulary follows.

### 3.1. `players.user` — the global backbone

Model: `backend/shared/models/identity/user.py`. Table `players.user`.

```
id              BigInteger PK
name            UNIQUE          — display name; at signup = username/email
avatar_url                      — the only avatar: the public profile's and the account's (/me, header, chat)
stream_visible  bool default true
auth_user_id    UNIQUE NULL FK auth.user(id) ON DELETE SET NULL
```

This is **not** an account. This is the person as a platform player: social handles, match statistics, OpenSkill, and the public profile `/users/:id` all hang off it.

| State | Name used in this document | How it appears |
|---|---|---|
| `auth_user_id IS NULL` | **virtual player** | CSV, sheet, log parser, admin-created profile, a non-primary link carried over from `auth.user_player` during migration |
| `auth_user_id = N` | **auth-player** | Signup (`ensure_player`), OAuth reconciliation onto an existing virtual player, self-service / admin link |

Invariants:

1. One `auth.user` owns **at most one** `players.user` (`UNIQUE(auth_user_id)`).
2. One `players.user` belongs to **at most one** account.
3. Deleting an account does **not** delete the player: `ON DELETE SET NULL` turns the player virtual and the history survives.
4. `name` is globally unique. `UserRepository.create_player` is the only place a row is born; on collision it suffixes the name with the auth id (born linked) or with `provider:hash` of the handle it is named after, instead of failing.
5. The avatar lives here only. The ORM no longer maps `auth.user.avatar_url` (`authavatar01` copied it onto the players; the column is dropped one release later, because migrations run while the old identity-service still selects it); identity-service reads and writes the linked player's.

### 3.2. `auth.user` — the login

Model: `backend/shared/models/identity/auth_user.py`. Table `auth.user`.

```
id, email UNIQUE, username UNIQUE
hashed_password     NULL for pure OAuth accounts
is_active, is_superuser, is_verified
first_name, last_name
```

Relationships:

- `player: User | None` — `uselist=False`, the reverse side of `players.user.auth_user_id`
- `oauth_connections` — proven external subjects
- `roles` through `auth.user_roles` — grants, not membership
- `refresh_tokens`

JWT issuance and `/validate` put an RBAC cache on the instance (`set_rbac_cache`): roles, permissions, workspaces, workspace_rbac, denies. `has_workspace_permission`, `can_capability`, and `is_denied` read that cache, not the ORM.

`is_workspace_member(workspace_id)` means superuser **or** the workspace id is present in the role cache. That is **not** the same as having a `workspace_member` row. A virtual tournament participant is "not a member" in this sense.

### 3.3. `workspace_member` — the anchor for entering a workspace

Model: `backend/shared/models/tenancy/workspace.py`. Table `public.workspace_member`.

```
id
workspace_id   FK workspace.id CASCADE
player_id      FK players.user.id CASCADE
display_name   NULL = fall back to players.user.name
UNIQUE (workspace_id, player_id)
UNIQUE (id, workspace_id)          — for composite FKs from the domain
```

There are **no** `auth_user_id` and `role` columns. The role lives in `auth.user_roles`. Membership is the fact that "this `players.user` exists in this workspace".

`workspace_member.id` is referenced by:

| Table | NULL? | Meaning |
|---|---|---|
| `registration.registration.workspace_member_id` | yes | NULL = sheet/CSV without an identity, or a main+smurf collision |
| `balancer.member_rank.workspace_member_id` | no | Workspace canon and the host's personal book |
| `mix.player.workspace_member_id` | no | Mix lineup; carries no rank of its own |
| `tournament.player.workspace_member_id` | no | A roster slot always belongs to a member |
| `draft.team` / `draft.player` / `draft.pick` | — | Draft |
| `achievements.evaluation_result` / `override` | no | Achievements are scoped to a member, not to a global player |

Created **idempotently** through `get_or_create_workspace_member` (`INSERT … ON CONFLICT DO NOTHING` on `uq_workspace_member_workspace_player`). Concurrent registrations do not catch `IntegrityError`.

On a **real INSERT**, if the `player` already has an `auth_user_id`, the system role `player` is granted automatically — but only if the account has no role at all in that workspace yet (`assign_default_member_role_if_roleless`). This is additive: `admin` / custom roles are never downgraded.

The admin member list (`list_by_workspace`) filters on `auth_user_id IS NOT NULL`. A virtual `workspace_member` exists but is **not visible** as an RBAC member and is not manageable through auth-keyed `get_member`.

### 3.4. The mix roster is the same `workspace_member`

There is no separate `workspace_player` table. The balancer roster is `workspace_member` + the owner's
`identity: {provider, handle} | null` + `display_name`; the requested discipline selects its provider.

`POST /api/v1/balancer/workspaces/{workspace_id}/players` accepts exactly
`{discipline, identity: {provider, handle}, display_name?}`. Unknown keys (including `battle_tag`) are 422.
`ensure_member_for_identity` (`backend/balancer-service/src/services/workspace_roster.py`) validates the enabled discipline,
its declared provider (422 `identity.provider_mismatch`) and provider grammar before any mutation. Matching
uses the provider-normalized **exact handle**, never the display name or a BattleTag prefix:

1. No owner creates an unlinked `players.user` and an unverified social account, without an OAuth subject.
2. One owner reuses that real player, preserving existing verification, subject and auth linkage.
3. Several distinct owners return 409 `identity_conflict` without changing either person.
4. `get_or_create_workspace_member` performs real admission: an observation-only anchor becomes a member;
   roster reads and counts exclude observation-only anchors until that admission.
5. **Account holders (P8 R5).** When the one owner is an auth-linked player who is not an admitted member (no
   row, a removed row or an observation-only anchor), admission would hand them the baseline `player` role, so it
   needs `workspace_member.create` (the RPC passes `admit_account_holders`); otherwise 403 `forbidden` (field
   `identity.handle`, "This player has an account; only a member manager can add them to the workspace") before
   any player, social account, member or role row is written. An admitted member is an idempotent hit for anyone;
   unlinked and new players are unchanged.

A mix host (`custom_game.create`) may add players (unlinked handles, or account holders already admitted), but
changing `display_name` still needs `team.create`; an account holder outside the workspace needs a member manager.
Commits and realtime/outbox writes remain caller-owned. The response is exactly one `players.list` row;
both rank layers remain separate. Reads select only that provider's primary account (`is_primary DESC, id ASC`)
and search handles with the same provider normalizer. Missing provider identity stays null.

The handle is the **owner game's** identity: the tournament's or mix's discipline selects the provider (`battlenet`
for Overwatch; `riot` for League of Legends and VALORANT: `Name#TAG`, internal spaces kept; `steam` for Deadlock:
the decimal SteamID3 account id; `marvel_rivals` for Marvel Rivals: a UID of 1–20 ASCII digits). A handle is never
an authentication or ownership proof. Identical handle text under two
providers is two people. Registration identity conflicts are 409 `game_identity_conflict` with the provider's field
(`identity_riot`, `identity_steam`, `identity_marvel_rivals`, section 7.4); roster conflicts are 409
`identity_conflict` (several owners) or 422 `identity.provider_mismatch` / the provider's handle-format code.

Registration approval/rejection/rank-check events likewise carry `identity` (never `battle_tag`): position zero
of the owning tournament's provider. The OW collector converts only a `battlenet` identity to its native
`fallback_battle_tag`. Actual OAuth, OW collection payloads and rank histories retain their native vocabulary.

### 3.5. Ranks

A single table, `balancer.member_rank`, replaced `workspace_player_rank`, `host_player_rank`, and the per-game pin on `custom_game_player`. The subject is a `workspace_member`, not a separate "roster row".

Model: `backend/shared/models/member_rank/member_rank.py`.

```
workspace_id
workspace_member_id     FK workspace_member CASCADE
author_user_id          NULL = workspace canon; otherwise the personal book of an auth.user
role                    tank / damage / support
rank_value              NOT NULL
```

Two partial unique indexes (Postgres treats NULLs in a unique index as distinct, so a plain constraint would allow two canons):

- `uq_member_rank_canon` — `(workspace, member, role) WHERE author_user_id IS NULL`
- `uq_member_rank_author` — `(workspace, author, member, role) WHERE author_user_id IS NOT NULL`

There is no `scope` column: the discriminator is the nullable `author_user_id`. A second source of truth is forbidden.

The fourth layer is **not** in this table:

| Layer (`RankScope`) | Where it lives | Who sees it |
|---|---|---|
| `author` | `member_rank.author_user_id = this account` | Only this host's mixes |
| `workspace` | `member_rank.author_user_id IS NULL` | Everyone in the workspace |
| `registration` | `registration_role.rank_value` | This tournament |
| `ow` | `rank.rank_snapshot` (the game's `discipline`) on `players.user`, read through the module's `native_ranks` | Fallback, normalized into the DivisionGrid |

Resolver: `pick_rank(layers)` (`backend/shared/domain/member_rank.py`). The first layer holding a **number** wins. `None` or a missing row falls through to the next layer. That is why "follow the canon" is the **absence** of a row, not a copy of the value. `clear` on a record **deletes** the role, it does not write 0.

The order is chosen by the caller — the two contexts disagree:

| Context | Order | Why |
|---|---|---|
| Mix (`MIX_ORDER`) | `author → workspace → ow` | Balance on the *host's reading*, not on the official canon |
| Tournament (`TOURNAMENT_ORDER`) | `registration → workspace → ow` | The number the organizer put on the registration |


```mermaid
flowchart TD
  START["resolve(member, role, ctx)"] --> S1{"context"}
  S1 -->|mix| M1{"author book?"}
  M1 -->|yes| R1["author"]
  M1 -->|no| W1{"workspace canon?"}
  W1 -->|yes| R2["workspace"]
  W1 -->|no| O1{"OW snapshot?"}
  O1 -->|yes| R3["ow"]
  O1 -->|no| N1["none"]
  S1 -->|tournament| T1{"registration_role.rank_value?"}
  T1 -->|yes| R4["registration"]
  T1 -->|no| W2{"workspace canon?"}
  W2 -->|yes| R5["workspace"]
  W2 -->|no| O2{"OW snapshot?"}
  O2 -->|yes| R6["ow"]
  O2 -->|no| N2["none"]
```
An empty `registration_role.rank_value` **inherits** the canon/OW value. It used to read as unranked and dropped the player out of the balancer pool.

`custom_game_player` stores no rank. A host's correction goes into their `member_rank` layer and outlives the game.

Writing: `MemberRankService.set_ranks(..., author_user_id=)`. `author_user_id=None` writes the canon; anything else writes that account's book. The RPC `players.set_ranks` takes the author **only** from the actor: you cannot rewrite someone else's book over the wire. Reading someone else's book is allowed (`author_user_id` in the query) — it is the "what the host thinks" column.

Tournament entry point: `RosterEngine` (`backend/shared/services/roster.py`) calls `MemberRankService.resolve` (`backend/shared/services/member_rank.py`) with `order=TOURNAMENT_ORDER`. Without a `workspace_member_id` or without a `workspace_id` only the registration layer answers — guessing the tenant is worse than not inheriting.

OW is pulled in only where the cheaper layers left a hole. Snapshots collapse into the best rank per role on `players.user`, then (if a grid was passed) are normalized into the DivisionGrid.

### 3.6. The name a surface shows

`players.user.name` stays the one canonical, unique name: profile URLs (`/users/<slug>`), `users.by_name` and search
key on it, and cross-game surfaces show it (the profile header with "all games", mixed lists such as teammates or a
profile's tournament history, platform-wide leaderboards, search results).

A surface owned by one game (a tournament, its encounters and matches, a mix lobby, a draft, that game's stats and
leaderboards) shows `display: PersonDisplayRead` (`backend/shared/schemas/identity.py`), built by
`PersonDisplayRead.build`. Every game works the same way with its own `identity_provider` (Overwatch `battlenet`,
League of Legends and VALORANT `riot`, Deadlock `steam`, Marvel Rivals `marvel_rivals`). The game handle is the account of that provider that is
**visible** in the surface's scope (a `social_account_visibility` row with `workspace_id IS NULL` or the surface's
workspace), ordered `is_verified DESC, is_primary DESC, id ASC`; a Steam account shows its persona `display_name`,
never the account id, and an account with nothing to show is skipped (`backend/shared/services/person_display.py`:
`game_handle` for Core selects, `pick_game_handle` over loaded accounts). The first non-empty of:

1. the game handle **when its account is verified** (ownership proven by OAuth): it outranks everything, the
   organizer's name included;
2. the row's `workspace_member.display_name` (an organizer's deliberate override);
3. the game handle of an unverified account;
4. the event's snapshot (roster `tournament.player.name`, `display_name_snapshot`, stats `handle_snapshot`,
   registration `primary_handle`);
5. `players.user.name`.

A hidden account counts as absent, verified or not. The profile header's per-game handle line picks its account the
same way (verified first, then the primary).

The shown text is split at its last `#` into `name` + `tag` (a Steam persona is never split). `canonical` is
`players.user.name` and is the only thing a profile link is built from; `snapshot` is set only when it differs from
the shown text. The handle is display only: identity resolution (rank lookups, log matching, `main_handle`) keeps
using the unfiltered primary handle. Frontend: `PlayerName` / `PersonLabel` (`frontend/src/components/PlayerName.tsx`)
render a `display` (tag muted, hidden in dense cells and OG images; admin adds the canonical name), and
`canonicalDisplay(name)` renders a canonical name on cross-game surfaces.

Names inside cached reads follow the existing rule for other people's cosmetic data: a changed account or
`display_name` reaches them when the cache TTL runs out.

The Discord bot follows the same rule, always without the `#tag` (a card or a picture cannot mute it). The mix signup
card's players and host, the lineup picture and the host's voice-move report are re-resolved on every render
(balancer-service `CustomGameService._seat_names`, `hosts_by_user_id(provider=…)`); a seat whose member has left the
roster keeps the name its balance stored, and a host off the workspace roster keeps the plain name (workspace name,
canonical name, then account username). The `team_invite.answered` DM computes `responder_name` once, when it is
queued (tournament-service `person_names.account_display_name`).


## 4. Design decisions

| Decision | Rejected | Why |
|---|---|---|
| Bijection `players.user.auth_user_id` | M2M `auth.user_player` + `is_primary` | The code already forbade "two players per account". The M2M was a dead crutch. |
| `workspace_member` on `player_id` | Anchoring on `auth_user_id` | Virtual players must appear in rosters and analytics without a login. |
| The role is not denormalized into `workspace_member` | A `role: str` column | It would drift from RBAC. The source of permissions is `user_roles`. |
| Signup creates `players.user` immediately | Lazy creation on the first registration | Otherwise `add_member` / `workspace_member.player_id NOT NULL` break for an organizer with no tournament history. |
| OAuth reuse only by `provider_user_id` | Matching by email | Email is not proof of ownership → account takeover. |
| Handle matching only against an **unowned** virtual player | Auto-linking any player by battletag/discord | A handle is attacker-controllable. Someone else's auth-linked player is a conflict for merge, not a case for a silent overwrite. |
| Identity collapse on registration ≠ full merge | Automatic `user_merge` on a tag collision | The virtual player's stats and achievements stay on the old id. A full transfer is a deliberate admin action. |
| Pool = `workspace_member`, ranks in `member_rank` | `workspace_player` + host book + per-game pin | One anchor shared with registration; mix and tournament impose different layer orders |
| An empty `registration_role.rank_value` inherits | An empty cell = unranked | Otherwise canon-ranked players fell out of the balancer pool |
| Unlink is blocked by staff roles, not by the baseline `player` role | Blocking on any membership | `player` is the role every participant gets. Otherwise you could not unlink a profile while an old registration is still around. |

---

## 5. Data models — details

### 5.1. Social identity

`players.social_account` (`backend/shared/models/identity/social.py`) replaced the separate battle_tag / discord / twitch / external_account tables.

```
user_id                 FK players.user CASCADE
provider                battlenet | riot | steam | marvel_rivals | discord | twitch | boosty | vk | youtube | …
username / username_normalized
url
display_name            provider display name where the handle is an opaque id (Steam persona name); NULL until fetched
provider_user_id        NULL until proven by an OAuth subject (Riot Sign-On: the PUUID; Steam OpenID: the account id)
is_verified             true after a completed OAuth flow
is_primary
```

A `marvel_rivals` UID is self-declared. The provider has no OAuth link, so the UID is never verified.
The collector can look up its rank, but a successful lookup does not prove ownership. Marvel Rivals mix signup
requires only a Discord link.

A `steam` handle is always stored as the decimal SteamID3 account id (1..4294967295, deadlock-api's `account_id`).
Input may be that id, a 17-digit SteamID64, `[U:1:N]`, `STEAM_X:Y:Z` (account = Z·2 + Y) or
`https://steamcommunity.com/profiles/<SteamID64>`; all normalize to the account id. A vanity `/id/<name>` link
cannot be resolved offline and is refused (`identity.steam.format`). The persona name is kept beside it in
`display_name` by identity-service (`src/services/steam_profiles.py`): on OAuth sign-in, on `SteamAccountChangedEvent`
(a Steam account created or re-pointed by any writer; a re-pointed account drops the old name at once) and daily.
Profiles show `display_name` and fall back to the id.

Uniqueness:

- `(user_id, provider, username_normalized)` — one handle per player
- partial unique `(provider, provider_user_id) WHERE provider_user_id IS NOT NULL` — one external subject across the whole platform
- partial unique on `lower(btrim(username))` when `username_normalized IS NULL` — closes the NULL bypass

`social_account_visibility`: the presence of a row means visible in that scope. `workspace_id IS NULL` means the global profile; otherwise it is a specific workspace surface.

Normalization and upsert live in `backend/shared/services/social_identity.py`. A handle conflict raises `SocialHandleConflict`.

### 5.2. OAuth connection vs social account

Two tables about "an external account", with different owners:

| | `auth.oauth_connections` | `players.social_account` |
|---|---|---|
| Owner | `auth.user` | `players.user` |
| Key | `(provider, provider_user_id)` unique | handle + optional subject |
| Purpose | Sign in / attach a provider to the session | Show the battletag on the profile, match log rows |
| Tokens | yes | no |

OAuth does **not** treat a handle as sufficient proof. Player auto-link on login:

1. `find_player_by_subject(provider, provider_user_id)` — a cryptographically confirmed subject.
2. Otherwise `_find_unowned_player_by_handle` — exactly one `players.user` with that handle **and** `auth_user_id IS NULL`.
3. Otherwise a new `auth.user` plus a bare `ensure_player`.

Email plays **no part** in reuse (fail-closed, review C1/C2).

One account may link **several** accounts of the same provider (two Battle.net accounts). There is no `(auth_user_id, provider)` uniqueness. The only thing blocked is "this `provider_user_id` already sits on another `auth.user`".

### 5.3. RBAC next to identity

Workspace system roles (`WORKSPACE_SYSTEM_ROLE_NAMES`): `owner`, `admin`, `referee`, `host`, `caster`, `player`.

| Role | Permissions | How it appears | Blocks player unlink? |
|---|---|---|---|
| `player` | player read catalog | self-service registration / mix self-join (`assign_workspace_system_role(..., "player")`), `add_member` default, autofill when an auth-linked `workspace_member` is created | no |
| `host` | player catalog + full `custom_game` CRUD | explicit assignment (mix creators: membership alone no longer opens mixes, see `_require_mix`) | yes |
| `caster` | player catalog + `match.read` + `cast.control` (runs the community's broadcast; no admin panel) | explicit assignment | yes |
| `referee` | player catalog + the organizer's reads + match results + registration queue | explicit assignment | yes |
| `admin` / `owner` | catalog | explicit assignment | yes |
| custom | its own | admin | yes |

`registration.self_register` is an allow-by-default capability. A workspace ban is `user_permission_deny(user_id, permission=self_register, workspace_id=…)`. A global deny (`workspace_id IS NULL`) cuts everywhere.

A deny beats even the superuser/admin bypass for *that* `(resource, action)`.

The JWT carries denies. A legacy token whose deny entry has no `workspace_id` is treated as a global deny.

### 5.4. Other entities tied to auth, not to the player

These stay on `auth.user.id` because they belong to a session or an operator, not to a game identity:

- `auth.api_key` — `(auth_user_id, workspace_id)`
- `auth.refresh_token`
- `subscriptions.entitlement`
- `tournament.preview_access`, `scrim_room.created_by_auth_user_id`
- `draft_session.captain_auth_user_id`, audit `actor_auth_user_id`
- `favorite_player` — `(auth_user_id, player_id)`: an account bookmarks someone else's game profile
- `encounter_saved_view`
- `tournament.prediction`: when two accounts that predicted one tournament merge, the surviving account's prediction wins whole; the first and the second prediction (`round`) are compared apart

`rank.rank_snapshot` stays on `players.user.id` (it is a fact about a game account — a BattleTag, a Riot ID or a Steam account — not about membership). It is the resolver's `ow` layer, not the workspace canon.

---

## 6. Linking an account to a player

The only storage for the link is the `players.user.auth_user_id` column. The `auth.user_player` table is gone. The `is_primary` parameter on the RPC is a shim: always `true`, ignored.

Service: `backend/identity-service/src/services/players.py` (`PlayerLinkService`).

### 6.1. Provisioning at account creation

**Password signup** (`AuthUserService.register`, `backend/identity-service/src/services/auth_users.py`):

1. Create the `auth.user`.
2. Grant the global role `user` if it exists in this deployment.
3. `ensure_player` → `UserRepository.ensure_for_auth_user(name_hint=username|email)`.
4. There is no battletag yet. Reconciliation happens on the first registration or on an OAuth link.

**OAuth signup** (`OAuthAccountService.find_or_create_user`):

```
oauth_connections(provider, subject) exists?
  → sign in to that auth.user, refresh tokens, _attach_verified_social_account
otherwise _find_existing_auth_user:
  1. player by verified provider_user_id
  2. otherwise exactly one unowned player by handle
  → if the player already has an auth_user_id — reuse that account
  → if the player has no owner — create an AuthUser and _link_player_if_unowned
    (its other handles are unproven text and never point at an account)
otherwise create an AuthUser + ensure_player (bare)
create oauth_connections
```

`_link_player_if_unowned` **never** overwrites someone else's `auth_user_id`. A conflict is left to an admin merge.

### 6.2. Self-service link

RPC: the user is already signed in and picks an existing `players.user`.

Preconditions:

1. The account has an OAuth Discord, Battle.net, Riot **or** Steam connection. Otherwise 400: *"Link Discord, Battle.net, Riot or Steam OAuth account before linking a player"*.
2. Ownership: a normalized intersection between the OAuth connection's handles and the player's `social_account` handles (discord username/global_name/email, battletag, Riot ID **or** Steam account id). Otherwise 403: *"Discord, Battle.net, Riot or Steam account does not match selected player"*. A Steam connection offers only its account id: the persona name is display text and never matches a handle.
3. The player is free or already belongs to this account. Another owner → 409.

After a successful `UPDATE players.user SET auth_user_id = …`:

- `_autofill_member_roles`: in every workspace that already has a `workspace_member` for this player, grant `player` if there are no roles yet. Tournament participation that happened *before* the account becomes a visible RBAC member.

### 6.3. Admin link / unlink

`admin_link` / `admin_unlink` skip the ownership check. They go through the same `_link_to_auth_user` / `_unlink_from_auth_user`. The `auth_user_id` in the unlink signature is compatibility ballast; what actually gets cleared is the player's column.

### 6.4. Unlink

Idempotent if the column is already `NULL`.

Blocked (409 plus a list of workspace names) if the account holds any role **other than** `player` (`workspace_names_blocking_player_unlink`). The reason: the `workspace_member` would stay, `list_by_workspace` would hide it (`auth_user_id IS NOT NULL`), and auth-keyed management would break.

The baseline `player` role does **not** block unlink: it is what every participant holds.

After unlink the player is virtual again. History, roster slots, and registrations stay on `player_id`. Its social accounts keep their handles and lose the verified mark and the `provider_user_id` pin, as on account deletion: a proof left behind would hand the player to whoever signs in with that provider next.

### 6.5. Authenticated OAuth link (attaching a provider)

Not to be confused with a player link. `OAuthAccountService.link_to_user` attaches `oauth_connections` to an already known `auth.user`.

- Same subject on the same account → refresh the tokens.
- Same subject on another account → 409, and the UI offers no way out: sign in with that provider, remove the connection in settings, link again.
- New subject → insert plus `_attach_verified_social_account(..., claim_subject=True)`.

`claim_subject=True` releases a stale verification/pin from a *different* `players.user` (a deleted account, an admin unlink, an unmerged profile) and attaches the verified social account to *this* auth user's player. Without that release the link "succeeds" while the linker's profile stays empty.

On a custom domain the link is not performed in the apex callback: a one-time ticket is issued and redeemed on the workspace's own domain from *its* session (`OAuthService.link` / `link_complete`). Only the domain of a `verified` or `trusted` workspace gets a ticket. Otherwise the apex cookie and the custom-domain cookie are two different people.

### 6.6. What a link does **not** do

- It does not merge statistics, achievements, or past registrations. That is `UserMergeService` (`backend/app-service/src/services/admin/user_merge.py`).
- It does not create a `workspace_member`. Membership comes from a registration, `add_member`, or a roster import.
- It does not write `member_rank`. The canon and the host book go through the separate RPC `players.set_ranks`.

---

## 7. How the entities of joining a workspace fit together

"Joining a workspace" is not a single operation. There are three independent entry points that converge on `workspace_member`.

```mermaid
flowchart LR
  subgraph entries["Entry points"]
    REG["Self-service tournament\nregistration"]
    ADM["Admin add_member"]
    IMP["Roster / parser / sheet"]
  end

  subgraph resolve["Identity resolution"]
    EP["ensure_player_identity\nor ensure_for_auth_user"]
  end

  subgraph anchor["Anchor"]
    GOC["get_or_create_workspace_member\n(workspace_id, player_id)"]
  end

  subgraph rbac["Permissions — only if auth exists"]
    PL["role player"]
    MB["role member"]
  end

  REG --> EP --> GOC
  ADM --> EP --> GOC
  IMP --> EP --> GOC
  REG --> PL
  ADM --> MB
  GOC -.->|insert + auth_user_id| MB
```

### 7.1. Self-service tournament registration

`RegistrationService.create_registration` (`backend/tournament-service/src/services/registration/service.py`).

1. Capability `registration.self_register` in this workspace. A deny → 403.
2. Create the `registration.registration` (the row carries no `auth_user_id` / `workspace_id`).
3. `ensure_player_identity(..., auth_user_id, workspace_id)`:
   - resolves the `players.user`;
   - `get_or_create_workspace_member`;
   - writes `registration.workspace_member_id`.
4. `assign_workspace_system_role(..., "player")` — idempotent.
5. The registration is anchored on the `workspace_member`. Registration ranks live in `registration_role.rank_value` (empty = inherit the canon/OW).
6. Commit. A "this member already has a live registration in this tournament" collision hits the unique index → 409.

Without a handle for the tournament's identity provider, `ensure_player_identity` may return `None` (except when anchoring an owned player). In that case the `player` role auto-enroll is skipped.

### 7.2. An admin adds a member

`WorkspaceService.add_member(workspace_id, auth_user_id)` (`backend/app-service/src/services/workspace/service.py`).

The signature still takes an `auth_user_id`. Internally:

1. `ensure_for_auth_user` — in case of a legacy account with no player.
2. `get_or_create_workspace_member`.
3. On INSERT of an auth-linked player — the `player` role.

`add_member_with_roles` then calls `replace_user_workspace_roles`. The last `owner` cannot be removed.

`get_member_auth_user_id` is the bridge back: a member only has a `player_id`, while RBAC lives on auth. If the player is virtual → 500: that row cannot be managed as an account.

### 7.3. Sheet / parser / admin roster

There is no player session. `ensure_player_identity` is called with `auth_user_id=None`:

- dedup by the normalized handle of the tournament's identity provider;
- otherwise a new virtual `players.user(name=<primary handle>)`;
- anchor a `workspace_member`;
- on a member collision inside the same tournament (main + smurf) the anchor is **skipped** with a warning — one broken row does not fail the whole sync (`defer_member_collision_to_db=False`).

The parser and admin player CRUD use `resolve_workspace_member_id(tournament_id, player_id)`: the workspace comes from the tournament, then the same `get_or_create`.

### 7.4. `ensure_player_identity` — resolution priority

Source: `backend/tournament-service/src/services/registration/service.py`.

```
provider = identity_provider(tournament.discipline)   # the OWNING game's provider
1. registration.workspace_member_id is already set
     → that player_id. Do not replay.
2. The registering auth_user already has a players.user
     → take it.
     If ANOTHER player owns one of this registration's `provider` handles
       → _move_game_identity — only with ownership proof: the shadow has no auth
         account AND the registering player already holds that very handle
         verified with a provider subject (OAuth). Then just the shadow's
         unverified duplicate of that one handle is dropped.
         Anything else → 409 `game_identity_conflict` and nothing is written
         (the admin user-merge is the path). Stats/achievements never move.
3. Otherwise find a player by a `provider` handle (primary first, then extras).
4. Otherwise create User(name=<primary `provider` handle>, auth_user_id=?).
Then upsert every handle of the registration: the `provider` ones, and other
providers' handles only when no OTHER player owns that normalized handle
(skipped with a warning, never moved).
Then anchor the workspace_member if it is not the right one yet.
```

Another game's handle never finds, creates or names a player: a registration with
no `provider` handle and no owned player resolves to `None`. `primary_game_identity(provider=...)`
is likewise the primary of that provider only — a League tournament never names its
rows after a BattleTag.

`known_handles` is the sheet-sync cache: if the anchor exists and every tag is already known for this player, **zero** queries (`session.get` hits the identity map). Do not replace it with a repository get.

### 7.5. Registration and the mix roster

Registration no longer creates a separate roster row. The identity already sits on `workspace_member`. The effective rank of a cell comes from `MemberRankService.resolve` under `TOURNAMENT_ORDER`.

---

## 8. End-to-end flows

### 8.1. A new person signs up with a password and enters a tournament

```mermaid
sequenceDiagram
  actor H as Person
  participant ID as identity-svc
  participant AU as auth.user
  participant PU as players.user
  participant TS as tournament-svc
  participant WM as workspace_member
  participant REG as registration

  H->>ID: register(email, username, password)
  ID->>AU: INSERT
  ID->>PU: ensure_player(name=username)
  Note over PU: auth-player without a battletag
  H->>TS: create_registration(Name#1234)
  TS->>TS: can_capability(self_register)
  TS->>PU: reuse owned player, attach battlenet social
  TS->>WM: get_or_create(ws, player)
  TS->>REG: workspace_member_id
  TS->>ID: role player
  Note over REG: rank_value empty → inherit workspace/OW
```

Result: one `auth.user`, one `players.user`, one `workspace_member`, the `player` role, and a registration anchored on the member.

### 8.2. A virtual player from the logs later signs in with Battle.net

```mermaid
sequenceDiagram
  participant Parser as stats-svc
  participant PU as players.user virtual
  participant SA as social_account
  actor H as Same person
  participant OAuth as OAuthAccountService

  Parser->>PU: User(name=Name#1234)
  Parser->>SA: battlenet Name#1234 unverified
  H->>OAuth: Battle.net callback
  OAuth->>SA: find unowned by handle
  OAuth->>OAuth: create auth.user
  OAuth->>PU: auth_user_id = new
  OAuth->>SA: provider_user_id + is_verified
```

The next sign-in goes through `oauth_connections` / the verified subject — the fast path. Handle matching is no longer needed.

If someone has already linked that virtual player to a different account, the new OAuth flow does **not** steal the player: a second `auth.user` plus a bare `ensure_player` is created. The person is then asked in the bell whether the other profile is theirs too (`OAuthAccountService._ask_about_duplicates`, `SocialAccountRepository.unproven_twins`); a "yes" (`rpc.identity.player.request_merge`) only notifies the superusers, and when that profile has an account of its own, only after this account has said yes as well (`profile.merge_confirm`; the answer names the notification, so a "yes" to one account is never taken for another that holds the profile since). An admin merge takes it from there.

### 8.3. An organizer adds a player to the pool, who later registers

```mermaid
sequenceDiagram
  actor Org as Organizer
  participant Roster as workspace_roster
  participant PU as players.user virtual
  participant WM as workspace_member
  participant MR as member_rank
  actor P as Player
  participant REG as registration

  Org->>Roster: ensure Name#1234
  Roster->>PU: find-or-create virtual + battlenet social
  Roster->>WM: get_or_create
  Org->>MR: set_ranks canon tank=3200 author=NULL
  P->>REG: registration Name#1234
  REG->>PU: same handle / owned player
  REG->>WM: same member
  Note over REG: rank_value empty → 3200 from the workspace
```

Two registrations or two tags for the same `player_id` in the same workspace converge on one `workspace_member` (`UNIQUE(workspace_id, player_id)`). There is no separate roster merge.

### 8.4. An admin merges two `players.user` rows

`UserMergeService` repoints references from source to target:

- In each workspace, an existing target member survives; if none exists, the source member keeps its ID and changes `player_id`. A merge does not fabricate a replacement membership.
- `tournament.player`, achievements, and `registration.registration` move through `workspace_member_id`, not through the old `user_id`.
- Everything else that names the person moves too: rank history, streams, recaps, other people's bookmarks, team captaincy, uploaded logs, match reports and confirmations, and, where both are members of one workspace, mix rosters, ranks, hidden mix ratings, individual stage standings, tournament results and draft seats. Where both players have a row under one unique key, the survivor's stays and the source's goes; of two reads of one game account the later stays, above all whether its career is open. What belongs to a game account the operator left unticked is deleted with the source, and the preview and the audit count its rank records apart from the moved ones (`rank.rank_snapshot.discarded`). Play sessions and broadcasts either player had hidden stay hidden on the survivor. The lists with each collision rule are `PLAYER_REFERENCES` and `MEMBER_REFERENCES`; a foreign key to a player or a member that no list names fails `app-service/tests/test_user_merge_coverage.py`. Hidden mix ratings are derived: the moved ones are approximate until the workspace's next rebuild.
- A selected source game account that the survivor also has is dropped as a duplicate, and its rank history, career and play sessions move onto the survivor's account. A source account the operator did not select is deleted with everything collected for it.
- The stored lineup of a mix lobby names members by id, so the survivor takes the source's seat in it. Both players in the lobbies of one running mix, in a stored lineup or in a running draft, is refused with 409 `merge_mix_seat_conflict`, both in one running draft with `merge_draft_seat_conflict`; both on a mix's roster alone collapse into the survivor's row. A finished mix that seated both keeps its lineup as played.
- The survivor keeps their own community nickname and takes the source's when they have none. An admitted source member makes the survivor's removed or observation-only row a real membership.
- Native observations use workspace-member identities, not legacy statistics/kill-feed user columns.
- Before mutation, overlapping `stats.match_player` history is reported in preview and refused with HTTP 409 `stats_member_history_conflict`; facts are never summed or deduplicated. Disjoint history inserts target match-player rows, repoints facts and both event endpoints, then removes source match-player rows, preserving historical handles, roles, teams and values.
- The source's observed matches are locked, and both players' observations in them (participants, stat lines, events) are counted before the move and on the survivor after it; a different count rolls the merge back. The survivor's other matches are no part of that count. A log or match of the source that is being processed meanwhile refuses the merge with 409 `merge_logs_busy`; the same preview can be executed again a moment later. The whole lock order is in `UserMergeService._lock_for_merge`.
- `UserMergeAudit.preview_snapshot_json` keeps both players as they were and, in `members`, which member each of the source's became (itself where the survivor had none).

Both profiles may have an auth account. The superuser previews an explicit `auth_policy`:

- `surviving_auth_user_id` chooses the account linked to the target player; the other account is kept unlinked or deleted.
- `oauth_destinations` selects an owner for each real OAuth connection independently of the player’s selected social accounts. A connection cannot remain on an account being deleted.
- Keeping an account requires a usable login and cannot strand an operational workspace role.
- Deletion transfers subscriptions, authored/subject ranks, favorites, saved encounter views, balancer settings, notification preferences, recap notices and published recap cards, resource access and ownership, roles and explicit denies. Colliding values require `conflict_choices`; `source` means incoming from the transferring account, `target` means existing on the surviving account. Subscription verdicts and roster shapes are selected as whole records, not synthesized.
- Passwords, email, active status and the superuser flag remain those of the selected account. Roles do not remove denies; a merge cannot delete the current operator or last active platform superuser, or leave workspace ownership incapable of administration. Unsupported mapped cascade-owned data blocks account deletion.
- Sign-in/account changes, auth deletion and permission/access changes require independent acknowledgements, in addition to confirmation of deleting the source player. Moving OAuth sign-in access also requires permission review. Editing the dialog plan clears all acknowledgements.

Execute rechecks a fingerprint of the auth/resource state under ordered locks. A merge opened from the players' request (`profile.merge_requested`) sends its notification as `request_id`: preview and execute, the latter under the same locks, refuse it with 409 `merge_request_void` unless it is the operator's own, about this source and target, and both still have the accounts that agreed. The request is part of the fingerprint. Player references, auth ownership, resource transfers and `UserMergeAudit` commit in one PostgreSQL transaction. The audit records the reviewed policy, acknowledgements, affected auth IDs and revoked session IDs; secret credentials and session IDs are not returned by the public merge DTO.

Before commit, app-service requires identity-service to blacklist both accounts’ existing session IDs for the access-token lifetime and invalidate their RBAC caches using a strict Redis transaction. An unavailable identity/Redis finalizer rolls back the database merge. A later database commit failure may still leave old sessions revoked; the accounts must sign in again. Refresh tokens and API keys for both accounts are deleted, never transferred. App-service clears RBAC/profile caches again after commit. Authorization propagation remains bounded by the gateway’s existing short credential cache; subsequent Redis outages retain the platform’s existing fail-soft token-validation policy.

The identity threat boundary remains server-side: only a superuser can execute a merge, the preview is revalidated under locks, and every native member rewrite stays within its original workspace. Failure—including history overlap or unavailable identity finalization—rolls everything back. Ordinary user deletion does not bypass the played-member foreign-key guard. Raw downloads resolve the stored ingest job's `raw_ref`, authorize the bound encounter's tournament before accessing storage, and use the sanitized filename only for presentation, never to reconstruct an object key.

This is the only legitimate way to say "these two people turned out to be one". Auto-link and identity collapse on registration **deliberately** do not do this.

---

## 9. Integrations and API shapes

### 9.1. Token / `/me`

The access token still returns `linked_players` as an array of length 0 or 1 (`LinkedPlayer`: `player_id`, `player_name`, `is_primary=true`, `linked_at`). The `is_primary` field and the list shape are frontend compatibility until the multi-link UI is removed.

`WorkspaceMembership` in the token: `workspace_id`, `slug`, `rbac_roles`, `rbac_permissions`. There is no `role` row in the database any more; where the contract still returns a single name, it is **derived** from the role set rather than read from `workspace_member`.

### 9.2. Workspace members (app-service)

`WorkspaceMemberRead`: `auth_user_id`, username, avatar, `rbac_roles`. `email`, `first_name` and `last_name` are null unless the caller holds the global `auth_user.read`: whoever runs a workspace adds any account to it by id, without asking that person. The same holds for the workspace owner (`WorkspaceOwnerRead`) and for identity's account list read with one workspace's grant. Virtual rows never reach this read model.

`WorkspaceMemberCreate`: `auth_user_id` plus an optional `role` (`owner|admin|member`) or `role_ids`.

### 9.3. Public player (app-service identity, stats-service statistics)

`UserRead` = `players.user` plus social accounts (plus visibility in the admin UI), served by app-service
(`rpc.app.users.{list,search,by_name}`). This is the `/users/:id` page, not the account.

Profile, hero, map and tournament-stat readers (stats-service, `rpc.stats.users.*` and `rpc.stats.statistics.*`)
consume native observations (`stats.match_line`) through the match's
workspace member and bound encounter game. Removed memberships and inactive historical game participants retain
their observations; no current-roster activation is required to read a recorded fact. OW statistics explicitly
select the Overwatch discipline, and workspace-scoped aggregates cannot combine another membership's facts.
Hidden-tournament policies are endpoint-specific; the overview's has-logs indicator is
explicitly global over its scoped candidate players.

A hidden workspace's tournaments and achievements count in no all-workspaces read about a player, whoever asks. A
read scoped to that workspace answers its members and superusers; everybody else gets a 404.

The players directory (`/users/overview*`) with every workspace leaves out who plays in hidden workspaces alone. Scoped
to a hidden workspace it is empty for everyone but its members and superusers.

Hero qualification remains strictly over 60 seconds per match/member/character. Profile and comparison per-10
rates use match duration, while hero leaderboards use character playtime and require at least 600 seconds.
MVP placement is the `ImpactRank` fact (absent for an unscored player, never 0); the API key is `impact_rank`. Global hero records read
`stats.mv_entity_global_stats`; an unpopulated view is an operational error, not an empty profile.

Public profile and achievement match expansions derive home/away teams and observed scores from the historical
game's slots 1/2, not today's encounter seats or the log's source order. `map_index` is the bound game's position.
Match `source`/`code` fields are removed; replay codes remain a separate encounter-game feature.

### 9.4. Gateway

`gateway/internal/auth` resolves a JWT or an API key into an `AuthUser`. An API key is scoped to `(auth_user_id, workspace_id)`. Domain services receive an already rehydrated auth user with its RBAC cache.

An API key may carry the `stats.ingest` scope (a normal catalog permission, `resource.action` like every other scope).
It is grantable only while its owner holds `stats.ingest` in that workspace, and an owner deny or role change removes
it from the key's effective permission on the next validation. `POST /api/v1/stats/matches` and
`GET /api/v1/stats/ingest-jobs/{id}` require a real key, the literal scope **and** the effective permission, and always
act in the key's own workspace: sessions, service tokens and a superuser bypass are not enough, and nothing in the
request body selects a workspace or key.

---

## 10. Security model

| Threat | Defense |
|---|---|
| Taking over an account through the same email on OAuth | Email is not used for reuse. Only `provider_user_id` or an explicit authenticated link. |
| Taking over someone's auth-player through a matching discord/battletag | Auto-link on login only for `auth_user_id IS NULL`. Another account's link is never overwritten. |
| Self-service link to someone else's profile | Requires OAuth Discord/BN/Riot/Steam **and** an intersection of handles. Otherwise 403. |
| Two accounts, one Battle.net subject | Unique `(provider, provider_user_id)` on `oauth_connections` and on the verified social subject. |
| A custom-domain OAuth link binding the apex session | The ticket carries only the provider identity; it is redeemed on the domain from that domain's cookie. |
| A registration ban | `user_permission_deny` + `can_capability`; a deny beats a grant. |
| Unlink leaving a "ghost" RBAC member | 409 while `member+` roles are still held. Leave first. |
| A mix host enrolling an account holder to hand them workspace read access | `ensure_member_for_identity` refuses (403) an auth-linked non-member unless the actor holds `workspace_member.create` |
| Rewriting someone else's rank book | `players.set_ranks` takes `author_user_id` from the actor only, never from the wire |
| A superuser bypassing an avatar/social/self_register deny | No: `is_denied` is checked first. |


---

## 11. Troubleshooting

| Symptom | Where to look |
|---|---|
| A second `/users/id` appeared after login while the old virtual player is still alive | The handle did not match (normalization, or a different tag) **or** the virtual player was already owned. This needs an admin merge, not another login attempt. |
| The registration went through but the person is not in Members | The registration resolved no player (no battle_tag), so no `workspace_member` anchor exists. Add through `add_member`. |
| `Cannot unlink … member of workspace(s): X` | Remove the role (`admin`/`owner`/`referee`/`host`/`caster`/custom) or leave X first. The `player` role is not in the way. |
| OAuth says "account linked" but the profile is empty | A stale verified subject sits on another player. An explicit link now calls `release_foreign_subject`; older login paths without `claim_subject` can swallow the conflict (`SocialHandleConflict` → rollback, the login itself survives). |
| A sheet row without a `workspace_member_id` | Most likely main+smurf: two tags resolve to one player and the second live registration is in the same tournament. Check the `ensure_player_identity` warning in the log. |
| A player with a canon rank dropped out of the tournament pool | An empty `rank_value` is supposed to inherit. Look at `MemberRankService.resolve` / `TOURNAMENT_ORDER`, not at the raw `registration_role`. |
| The host sees a rank other than the canon | A mix reads `author` above `workspace`. The book is only written by that host's own `set_ranks(scope=author)`. |
| 500 `workspace_member N has no linked auth user` | An admin triggered an RBAC operation on a virtual member. Link player↔auth first, roles after. |
| Signup 409 "OAuth email already belongs…" | `auth.user.email` is unique and either the synthetic `id@provider.oauth` or the real email is taken. Sign in to the existing account and link the provider. |
| Two `players.user` rows with the same visible tag | Different `username_normalized`, or one of the tags is a smurf. Dedup looks at the normalized battlenet handle, not at `user.name`. |

Verification SQL (the same invariants as in the design spec):

```sql
-- Bijection: one auth → at most one player
SELECT auth_user_id, COUNT(*) FROM players."user"
WHERE auth_user_id IS NOT NULL
GROUP BY auth_user_id HAVING COUNT(*) > 1;          -- 0 rows

-- A member without an identity
SELECT COUNT(*) FROM workspace_member WHERE player_id IS NULL;  -- 0

-- A roster slot without an anchor
SELECT COUNT(*) FROM tournament.player WHERE workspace_member_id IS NULL;  -- 0

-- Two canons for the same member+role
SELECT workspace_member_id, role, COUNT(*) FROM balancer.member_rank
WHERE author_user_id IS NULL
GROUP BY workspace_member_id, role HAVING COUNT(*) > 1;          -- 0 rows
```

---

## 12. Old names in the code

Names that must not be mistaken for the model:

| Name | Reality |
|---|---|
| `is_primary` on the link RPC | Always true, a no-op |
| `linked_players: list` | 0 or 1 element |
| `User` in shared.models | This is `players.user`, not the account |
| `AuthUserPlayer` / `user_player` | Removed |
| `registration.auth_user_id` / `registration.workspace_id` | Removed |
| `tournament.player.user_id` | Removed, read `workspace_member.player_id` |
| `workspace_player` / `workspace_player_rank` / `host_player_rank` | Removed; the pool is the member, the ranks are `member_rank` |
| `pick_rank(override, host, canon, ow)` | Removed; `pick_rank([(scope, value), …])` |

---

## Appendix A. Glossary

| Term | Definition |
|---|---|
| **Auth user / account** | An `auth.user` row. Session, JWT, RBAC. |
| **Player / `players.user`** | The global game identity. May have no account. |
| **Auth-player** | A `players.user` with `auth_user_id` set. |
| **Virtual player** | A `players.user` without `auth_user_id`. Logs, CSV, imports, being added to the mix roster. |
| **Workspace member** | A `(workspace_id, player_id)` row. The mix pool and the anchor for ranks, registrations, and rosters. |
| **Canon / workspace rank** | A `member_rank` with `author_user_id IS NULL`. Visible to everyone. |
| **Author book / author rank** | A `member_rank` with a concrete `author_user_id`. Only that host's mixes. |
| **`player` role** | The baseline workspace role: read-only player catalog. Granted on self-registration and mix self-join, and autofilled on INSERT of an auth-linked member and on a player link onto already existing anchors. |
| **Social account** | A handle on a `players.user`. Verified means proven by an OAuth subject. |
| **OAuth connection** | A proven external account on an `auth.user`. Required to sign in and for a self-service link to pass the ownership check. |
| **Identity collapse** | Moving the battlenet social account from a virtual player to an owned player during registration. Not a merge. |
| **User merge** | The admin transfer of every domain reference from source to target. |
| **Capability** | An allow-by-default permission (`registration.self_register`, `account.avatar`, `account.social`) that can only be denied. |

In code comments and logs a virtual player is often called a `shadow` player. Same thing, not a second kind.

---

## Appendix B. File map

| Topic | Path |
|---|---|
| `players.user` | `backend/shared/models/identity/user.py` |
| `auth.user` | `backend/shared/models/identity/auth_user.py` |
| Social | `backend/shared/models/identity/social.py`, `backend/shared/services/social_identity.py` |
| OAuth connection | `backend/shared/models/identity/oauth.py` |
| `workspace_member` | `backend/shared/models/tenancy/workspace.py` |
| `get_or_create_workspace_member` | `backend/shared/repository/workspace.py` |
| Workspace roster | `backend/balancer-service/src/services/workspace_roster.py` |
| Ranks (model) | `backend/shared/models/member_rank/member_rank.py` |
| Ranks (resolver) | `backend/shared/domain/member_rank.py`, `backend/shared/services/member_rank.py` |
| Tournament ranks | `backend/shared/services/roster.py` (`RosterEngine`) |
| Player link | `backend/identity-service/src/services/players.py` |
| Signup + `ensure_player` | `backend/identity-service/src/services/auth_users.py` |
| OAuth match / link | `backend/identity-service/src/services/oauth_accounts.py` |
| OAuth HTTP/state/tickets | `backend/identity-service/src/services/oauth.py` |
| Registration + identity | `backend/tournament-service/src/services/registration/service.py` |
| `add_member` | `backend/app-service/src/services/workspace/service.py` |
| User merge | `backend/app-service/src/services/admin/user_merge.py` |
| RBAC catalog / autofill / unlink guard | `backend/shared/rbac/catalog.py`, `backend/shared/rbac/bootstrap.py` |
| Link tests | `backend/identity-service/tests/test_player_link_service.py` |
| OAuth match tests | `backend/identity-service/tests/test_oauth_account_matching.py` |
| Registration reconciliation tests | `backend/tournament-service/tests/test_ensure_player_identity_reconciliation.py` |
| Member anchor tests | `backend/shared/tests/test_workspace_member_player_anchor.py` |
| Rank resolution tests | `backend/balancer-service/tests/test_member_rank_resolve.py`, `backend/tournament-service/tests/test_registration_rank_layers.py` |

---

## Appendix C. Invariants that must not be "simplified"

1. **Two User layers.** `auth.user` and `players.user` cannot be collapsed: a virtual player's history and the public profile outlive account deletion.
2. **Member on the player, RBAC on auth.** Any code that writes `workspace_member.auth_user_id` or reads `member.role` is looking at a schema that no longer exists.
3. **Do not match logins by email and do not auto-link an owned player by handle.** Both paths are takeover.
4. **Do not replace identity collapse with a full merge** on the hot registration path. A silent stats transfer is irreversible and breaks other people's tournament pages.
5. **Do not anchor a registration directly on `players.user.id`.** The only identity column on a registration is `workspace_member_id`.
6. **No rank row means inherit.** Do not write 0 "to clear it". `clear` deletes the layer. Do not hardcode `override > host > canon > ow`.
7. **One writer module per identity table.** Do not build `models.User(...)`, assign `player.auth_user_id`, or construct a social account outside `UserRepository` / `SocialIdentityService`: three services once had three name-collision rules, and two more had none, so a taken name hit the unique index.
8. **One avatar.** Do not re-add an avatar to `auth.user`; mirroring two columns is how the header and the public profile drifted apart.
