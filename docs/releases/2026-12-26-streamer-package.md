# The package for streamers: release note

A streamer drags one link into OBS and gets the whole broadcast: every scene, the transitions between them and a ready
look. It builds on [tournament broadcasts in OBS](2026-12-24-obs-cast.md) and
[the transition between scenes](2026-12-25-scene-transitions.md). The guide for organizers and casters is
`/docs/organizers/broadcast`.

| What | Where |
| --- | --- |
| One layer for OBS, `/cast/{workspace_id}/live`: it changes the scenes and plays the transition itself, without a permission of OBS and without a file. The first time an OBS opens it, it shows a sample broadcast until a scene is chosen or OBS goes on air | caster's panel, "OBS setup" |
| Three themes, `sunset`, `poster` and `arena`: ten scenes each, a background that moves, a font and a transition of its own, in the community's colour. Without a brand colour it is taken from the logo | "OBS setup", the tournament's settings, a new style |
| Three scenes: "Starting soon" with a clock to the first match, "Casters", "Teams". Portraits in "Rosters" | the panel, the style editor |
| The autopilot presses the scenes of the match on air. Off until the caster turns it on | the big button of the panel |
| The page writes the line into the game's settings file itself; it needs Chrome or Edge | "OBS setup" |

The scenes as separate OBS sources, their file and the video of the transition work as before. A style keeps its look:
the new scenes in it are the platform's own until somebody edits them. A style made from a theme stores only the scenes
that were changed, so the rest follow the theme from release to release.

## Deploy

Release as usual, all services from one tag. `cast04` adds `stream.cast_state.casters` and
`stream.cast_tournament_style.theme` with a check that a tournament has a style or a theme, not both. Both are tiny
tables, and nothing is rewritten.

If the migration ends with `canceling statement due to lock timeout`, something held one of the two tables for more than
three seconds. Nothing has changed, run the deploy again.

A panel that stayed open during the deploy has to be reloaded once, and so does an OBS with our scenes: a page from
before the deploy does not tell the panel about the layer beside it.

## After the deploy

No automated test covers OBS itself. On a Windows computer, with an OBS that does not run as administrator:

1. Open the panel of a community in Chrome and drag the button of "OBS setup" onto a scene with a game. A browser source
   called **Kacheli** appears, as large as the canvas, and the sample broadcast starts. The panel says that the layer is
   connected.
2. Start a stream or a recording while the sample runs: it is gone at once, without a transition.
3. Press the scenes one after another. The transition closes, the scene changes while it is shut, the texts come in when
   it opens. **Clear the screen** leaves the game alone.
4. Watch the load of the graphics card with a game running and "Rosters" on: the background draws 30 pictures a second.
5. Close Overwatch, press "Move the interface down" and choose `Settings_v0.ini`. In the game the spectator bar is lower.

## Rollback

The older release has no page for the layer: it stays see-through in OBS, and casters go back to the scene file from
"OBS setup". Its `stream-svc` refuses a style with a theme or a new layer, so take the database back first, with the
image of this release. Stop `stream-svc` before that: it would go on saving what the older one cannot read.

```sh
alembic downgrade finish01
```

It removes the new scenes, layers and fields from the saved styles for good. A scene that a style left to its theme
becomes an empty one, and a tournament that wore a theme gets the platform's sample. Then deploy the previous tag.
