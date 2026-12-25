# The broadcast follows the game: release note

The caster's panel suggests every next step, the score and the kill streaks come from the log the game writes, and two
scenes are new. It builds on [tournament broadcasts in OBS](2026-12-24-obs-cast.md). The guide for organizers and
casters is `/docs/organizers/broadcast`.

| What | Where |
| --- | --- |
| One main button that offers the next match and the next scene. A human still presses it: nothing on air switches by itself | caster's panel |
| The game log read while the map is played: a finished map scores itself, 3 or more kills in a row put up a plate | the browser of whoever made the lobby: a captain in the match room, or the caster who turned on "I make the lobby" |
| Scenes **Results** (map, series, champion) and **Draft** | `/cast/{workspace id}/result` and `/draft`; casters import the scene file again to get them |
| Facts about the two teams and a text of the caster's own, 10 seconds on screen | caster's panel, layer `banner` in every scene |
| "Save the moment": a chapter in the recording, and a replay in OBS when its buffer is on | caster's panel |
| Broadcast recording with chapters | match page |
| Smooth changes in the scenes, `motion` in the style document | scene editor |
| Table `stream.cast_moment`; columns in `cast_state` and `cast_match`; `stream.session.user_id` may be NULL | migration `cast03` |

The game writes the log only on the computer that made the lobby, so nobody else's browser can read it. Reading a
folder works in Chrome and Edge. Without a log everything works as before: the caster scores the maps by hand.

## API changes

- `POST /api/v1/streams/cast/{workspace_id}/matches/{encounter_id}/live`: one event of the game log, a kill streak or a
  won map. For a captain of the match, `log.create` or `cast.control`; 409 `cast_match_changed` when the match is not
  on air; at most 30 reports per match in 10 seconds count. A report is ignored unless at least two players of each side
  are on the two rosters: a warm-up or a scrim never reaches the broadcast.
- The broadcast state adds `caster_hosts`, `banner` and `replay_command`. `PATCH /control` takes `caster_hosts`,
  `banner`, `moment` and `seen_encounter_id`, the match the caster saw on air: another one there now answers 409
  `cast_match_changed`. `GET /control` adds `aired` and `players`. BattleTags are only in `/control`.
- `POST /obs` takes `replay`.
- Recordings of the tournament's own channel come first in `GET /api/v1/streams/encounter/{encounter_id}/vods`, with
  `player: null` and the chapter kinds `air` and `moment`.
- `cast.control` now allows uploading the log of a match.
- The heroes and MVP maps of `GET /api/v1/users/{id}/draft-card` no longer count hidden tournaments: the panel puts them
  on air.

## Styles saved before this release

They keep working. A style without the scenes **Results** and **Draft** shows the platform's own there until somebody
edits them. Its other scenes show no facts and no kill streaks until the layer **Pop-up banner** is added to them in
the editor. Production had no saved styles on 2026-12-25.

## Deploy

Release as usual, all services from one tag. `cast03` (after `cast02`) only adds columns with constant defaults and a
table, and rewrites nothing.

## Rollback

Downgrade the database to `cast02` with the image of this release, then deploy the previous tag. The older service
cannot read a scene or a style it does not know, so the downgrade puts the scene back to **Match**, takes the new scenes,
layers and `motion` out of the saved styles, and deletes the moments and the recordings of official channels. Styles
drawn with the new layers lose them for good: copy `stream.cast_style` first if there are any.
