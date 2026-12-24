# Maps and bans: release note

The organizer's pre-game editor (scope tree, pool, steps, sides) is replaced by one page, **Settings → Maps and bans**.
It asks how maps are picked and how heroes are banned, and shows how a match goes by the answers. No migration ships.
Existing rules open in the new page as they are.

## What organizers see

- **Ready-made formats.** Maps: by round, loser picks, bans from a shared list, none. Heroes: taking turns, blind,
  against one-tricks, with protection, none. A game's own presets are cards too. Anything else is **Your own order**,
  laid out move by move; its JSON can still be copied and pasted.
- **Maps of every round** in one table: filled automatically, pasted from a rules document or chosen by hand.
- **One set of rules per tournament**, with separate rules for a stage or a round where they are needed. The whole page
  is saved at once.
- **An example match** beside the rules, and a **trial match** on the captains' own screen, played for both teams.
  Nothing of either is saved.
- **Rules in words**: the whole tournament's rules as text to paste into Discord, separate rules and maps included.
- **Rules of a past tournament** of the same workspace and game can be taken over.
- **A readiness line** names the rounds whose room would not open or would run out of maps. The tournament checklist has
  the same item, **Maps and bans**, for the saved rules.

A room that is already open keeps the rules it was opened with. The map room and the hero room open separately: a match
whose hero bans have not opened yet takes the new hero rules.

A reserve map can no longer be set on the page. Reserves saved earlier are kept.

## API changes

Paths are under `/api/v1/admin/tournaments/{id}` unless written in full.

| Route | Change |
| --- | --- |
| `PUT /pick-ban-rules` | New. `{configs, revision}` replaces the tournament's whole rule set in one transaction; configs not listed are deleted. Answers `{configs, revision, sources}`. 409 `pick_ban_rules_changed` when the rules changed since `revision` was read, 422 `duplicate_scope` for two entries at one level, 422 `pick_ban_rules_tournament_only` for the tournament that holds scrims. Accepts an unfinished pool. At most 500 configs |
| `GET /pick-ban-configs` | Adds `revision` and `sources`, the tournaments whose rules can be copied |
| `POST /pick-ban-rules/preview` | **Breaking: new body and answer.** `{configs, rounds, trial}` → `{problems, trial}` instead of one ruleset and a per-map summary. The `pool_exhausted` issue is gone, `maps_short` and `no_maps_left` say it |
| `GET /readiness` | Adds `pregame_configured` and `pregame_rounds_blocked` |
| `GET /api/v1/pick-ban-rules/catalog` | Presets carry `mix_only`. The Overwatch preset `map_veto_loser_new_mode` is now `map_loser_new_mode`, and its map 1 is picked by the opening side instead of banned down. New condition `group_banned_by` |

`PUT /pick-ban-configs`, `DELETE /api/v1/admin/pick-ban-configs/{config_id}` and `POST /pick-ban-rules/validate` stay.

**Size limits.** A phase holds at most 60 steps, conditions and constraints together, a ruleset 1,000
(`phase_too_large`, `ruleset_too_large`; both replace `condition_too_large`). The largest saved phase has about 20.

**Closed rows.** A config with `phases: []` and no pool used to be refused. Now it means "nothing is picked here on
purpose": wider configs do not apply to it, the room answers `not_configured`, and logs of any map are accepted.

## Deploy

1. Deploy the **gateway and the backend together**, from one revision. The new route and its RabbitMQ subject
   `rpc.tournament.admin_pick_ban_rules_save` ship in both. All backend services go: `stats-svc` and `stats-worker` read
   the same config cascade when they accept a log.
2. Deploy the **frontend** after them. The new page needs the new save and preview. Between the two steps the old editor
   still saves, only its series preview fails.

There is no migration, no queue to drain and no data step.

## Rollback

Roll the frontend back first, then the gateway and the backend. Before the backend goes back, look for rules it does not
know:

```sql
SELECT tournament_id, id, kind, stage_id, round
FROM tournament.pick_ban_config
WHERE json_array_length(ruleset_json -> 'phases') = 0
   OR ruleset_json::text LIKE '%group_banned_by%';
```

The old backend reads a closed row as a template, so a round meant to play without picks gets the wider rules. A room
whose rules use `group_banned_by` ("Teams ban different roles") fails on it. Change those rules while the new page is
still up. An open room carries its own copy of the rules, so let such matches finish first.
