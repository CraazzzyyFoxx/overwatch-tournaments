"""Human-readable docs (summary + description) for stream-service RPC subjects,
merged into the gateway's OpenAPI by the export script. Keyed by RPC subject.
Prose only — types live in openapi_schemas.py. The gateway appends the RPC subject
footer itself.
"""

from __future__ import annotations

DOCS: dict[str, dict] = {
    "rpc.stream.tournament_streams": {
        "summary": "Get tournament streams",
        "description": (
            "Permission: public; no authentication required (identity is optional and only used for "
            "visibility). Returns the tournament's stream block: official broadcast links from its typed links "
            "(included whether or not they are on air) and the participant channels that are live "
            "right now. A hidden tournament answers 404 for an ineligible viewer. Twitch "
            "channels report live true/false; YouTube and other hosts report live null, meaning "
            "there is no live detection for them rather than offline. A participant entry carries "
            "the player behind the channel together with the team they play for in this tournament; "
            "that team is null until rosters are drafted, and the player itself is null on an "
            "official broadcast, which belongs to the organizer rather than to any participant. `cast` names the "
            "matches the community's own broadcast has on air and up next, and is null when it shows none of this "
            "tournament's."
        ),
    },
    "rpc.stream.cast_state": {
        "summary": "Get a community's broadcast",
        "description": (
            "Permission: public. What the community's OBS scenes show right now: the tournament, the match on air "
            "and the next one, the scene last asked for, the break, the sides, the maps the caster or the game's "
            "log scored, the plate over the scenes, who casts and the style, or the theme a tournament without a style "
            "of its own wears. `banner` is null once its `until` has passed; "
            "`replay_command` grows with every request to save OBS's replay buffer. The teams of a picked match wait for the caster until `lobby` names their match or `wait_until` "
            "passes; for the next match that time counts only while nothing is on air. Revision 0 means nobody has "
            "run a broadcast yet. A hidden tournament reads as if none was chosen. An unknown or switched-off "
            "community is a 404. Every change is also sent whole as `cast.updated` on the realtime topic "
            "`workspace:{id}:cast`; keep the state with the highest revision."
        ),
    },
    "rpc.stream.cast_obs": {
        "summary": "Report what OBS shows",
        "description": (
            "Permission: public. A scene page reports the OBS it runs in: the current scene, which of our "
            "scenes exist, whether it is streaming, the page's permission level and whether it is the one layer that "
            "changes the scenes itself (`live`). The report is kept for 60 "
            "seconds, so send it more often than that. `cast.obs` is announced on `workspace:{id}:cast` only when "
            "something in it changed. Over 30 reports per community in 10 seconds the rest are ignored, as is a "
            "community that has no broadcast or is switched off; none of these is an error."
        ),
    },
    "rpc.stream.cast_control": {
        "summary": "Get the caster's panel",
        "description": (
            "Permission: workspace `cast.control`. The public broadcast state, whom the teams are told to invite, "
            "the last OBS report (`obs` is null when no scene page has reported for 60 seconds) and the tournament's "
            "matches that have been on air, in that order. While `caster_hosts` is on, `players` lists both rosters "
            "of the match on air, else of the next one, with the BattleTags to invite. `crew` lists the accounts that "
            "hold `cast.control` in the community, by name, at most 50: whom the caster can name as casting."
        ),
    },
    "rpc.stream.cast_invite": {
        "summary": "Get whom to invite to the lobby",
        "description": (
            "Permission: a signed-in player of either team of the match (403 for anyone else). The BattleTag, or "
            "whatever the caster typed instead, that the teams invite to their game lobby; null when he has not "
            "said. 404 when the community's broadcast neither shows this match nor shows it next."
        ),
    },
    "rpc.stream.cast_update": {
        "summary": "Control the broadcast",
        "description": (
            "Permission: workspace `cast.control`. Changes only the fields that are sent; null clears. Another "
            "tournament takes the matches, marks, sides and break off; putting a match on air resets its marks "
            "and sides and is logged with its time. A match must belong to the chosen tournament (404) and "
            "have two known teams (409 `cast_match_not_ready`); without a tournament the answer is 409 "
            "`cast_no_tournament`, and a hidden one is 409 `cast_tournament_hidden`. Choosing the next match "
            "notifies both teams, once per match. A map's winner must be one of the two teams on air (422 "
            "`cast_mark_team`), and a mark for a match no longer on air is 409 `cast_match_changed`. Marks never "
            "touch the official result. `lobby` answers the teams that wait: the caster is in their game lobby, or "
            "they start without him; a match that is neither on air nor next is 409 `cast_match_changed`. The first "
            "match picked fills an empty `invite_tag` with the caster's own BattleTag. `banner` puts a plate over the "
            "scenes for 10 seconds; its team must be one of the two on air (422 `cast_banner_team`). `moment` "
            "remembers this second of the match and raises `replay_command`; for a match no longer on air it is 409 "
            "`cast_match_changed`. The break runs for `pause_minutes` from now or until `pause_until`, one or the "
            "other; `pause_until` must be in the future and within 24 hours (422 `cast_pause_until`). `casters` "
            "names at most four people who cast: one of the crew by `user_id` (422 `cast_caster_unknown` for "
            "anyone else) or a guest by `name`. They stay when the tournament or the match changes, and are public "
            "even while the tournament is hidden. With `seen_encounter_id`, the match the caster had on air when he pressed, any "
            "press is 409 `cast_match_changed` once another one is on air."
        ),
    },
    "rpc.stream.cast_live": {
        "summary": "Report the game's log",
        "description": (
            "Permission: a captain of the match, or workspace `log.create` or `cast.control` (403 for anyone else). "
            "What the Workshop log of the map in play has just told: a kill streak, which puts a plate over "
            "the scenes for 8 seconds and is kept as a moment, a win, which marks the map, or the state of the map "
            "(`state`), which the match page shows after the delay. The team is found by "
            "its players' names, and `opponents` must be the other team; any other report changes nothing. A streak is "
            "told apart by its log, player and `at`: the same one again is ignored, a longer one replaces it. A "
            "player nobody on the team answers to gets no plate. One log file is one map of the series. A mark already there, an official result and a plate the caster put up all stay. 409 "
            "`cast_match_changed` when the match is not on air, except for a state: it is taken of any match of the "
            "community's tournaments (404 for another's). Over 30 reports per match in 10 seconds the "
            "rest are ignored."
        ),
    },
    "rpc.stream.tournament_vods": {
        "summary": "Get tournament POV VODs",
        "description": (
            "Permission: public; no authentication required (identity is optional and only used for "
            "visibility). Returns the past Twitch broadcasts (VODs) of the tournament's participants' own POV "
            "streams, newest first, each with its chapters: the matches of the streamer's team that the "
            "broadcast shows and how many seconds into the VOD each starts, the tournament's stream delay already "
            "applied. A map chapter starts at the match log's own time, else at the time in the log's file name "
            "(the host PC's clock, its UTC offset chosen from the pre-game room and the reported results), else at "
            "the moment the pre-game room finished that map's bans. An encounter with no map timed gets one series "
            "chapter, from the pre-game room's opening or the organizer's start; a VOD with no chapter is not listed. "
            "Only broadcasts the poller saw live are known, a VOD Twitch no longer has is omitted, and a player "
            "who no longer consents to being broadcast disappears from past broadcasts too. Official casts are "
            "not included. A hidden tournament answers 404 for an ineligible viewer."
        ),
    },
    "rpc.stream.encounter_vods": {
        "summary": "Get encounter VODs",
        "description": (
            "Permission: public; no authentication required (identity is optional and only used for "
            "visibility). First the tournament's own recordings that show the encounter (`player` is null): when "
            "it went on air, its maps and the moments marked in it. A platform that is not polled has no `vod_id`, "
            "only the channel and the times. Then the tournament POV VOD list narrowed to this encounter: only VODs "
            "that show it, each with only its chapters, ordered by team name, player name and broadcast start, so "
            "both teams' perspectives of the match sit side by side. An unknown encounter answers 404, as does one "
            "whose tournament is hidden from the viewer; a mix encounter, which belongs to no tournament, "
            "answers an empty list."
        ),
    },
    "rpc.stream.encounter_live": {
        "summary": "Get the map in play",
        "description": (
            "Permission: public; no authentication required (identity is optional and only used for "
            "visibility). Where the map of the encounter stood `delay_s` seconds ago, as the game's log told it: map, "
            "round, score, kills, who had a full ultimate, the last 8 kills. The delay is 120 seconds, or the "
            "tournament's stream delay when that is longer, and it is the same for everybody, captains and organizers "
            "included. `silent_s` says how long the lobby had told nothing by then. `state` is null while no report is "
            "old enough, and again 16 minutes after the last one. Both sides are team ids; a player the rosters do not "
            "know is left out, and a map the catalog does not know is null. An unknown encounter answers 404, as does "
            "one whose tournament is hidden from the viewer; a mix encounter never has a state."
        ),
    },
    "rpc.stream.repoll": {
        "summary": "Re-poll tournament streams",
        "description": (
            "Permission: workspace `stream.update` on the workspace that owns the tournament. "
            "Clears the live-status poll cursor so the next scheduler heartbeat polls immediately "
            "(202 Accepted — no poll runs inline). The call is recorded in the audit log. "
            "Metered: it consumes quota against the caller's workspace/API-key limits and "
            "answers 429 `quota_exceeded` with a `Retry-After` header once they are spent, "
            "because the extra Helix traffic it triggers comes out of the 800-points/min app "
            "bucket shared with OAuth sign-ins."
        ),
    },
    "rpc.stream.health": {
        "summary": "Stream poller health",
        "description": (
            "Permission: global `stream.read`. Outcome of the last Twitch live-status poll tick next to the "
            "config that produced it: status, when it ran, how many tournaments and channels it covered, how "
            "many channels were live, and Twitch's remaining rate-limit budget. Exists because the tick "
            "swallows every Helix failure by design so an outage cannot kill the scheduler — without this a "
            "poller rejected by Twitch is indistinguishable from a working one. A null status means "
            "no tick has been recorded yet, which is not the same as a recorded failure. The grant is "
            "global rather than workspace-scoped because there is one poller for the whole platform, so the "
            "numbers carry no workspace dimension and a workspace-scoped grant is not enough."
        ),
    },
    "rpc.stream.ticks": {
        "summary": "Stream poller tick history",
        "description": (
            "Permission: global `stream.read`. The recorded outcome of each of the last 200 Twitch live-status "
            "poll ticks, newest first: status, when it ran, tournaments and channels covered, live channels and "
            "Twitch's remaining rate-limit budget. Shows when polling started failing and whether it recovered, "
            "where the health read only names the latest tick. A disabled poller records no ticks."
        ),
    },
    "rpc.stream.cast_current_style": {
        "summary": "Get the broadcast style on air",
        "description": (
            "Permission: public; no authentication required. Returns the style document the community's OBS scenes "
            "draw right now, with the uploaded files it uses: the style of the tournament its broadcast is set to, or of "
            "`tournament_id` when it is given. A tournament that wears a theme as it is answers with `id` and "
            "`revision` 0, the theme's name and a document of the theme alone. "
            "Null means the platform's own template: no tournament is chosen, it or the community is hidden, or neither "
            "it nor an earlier tournament of the community chose a style. An unknown or inactive workspace "
            "answers 404, as does a `tournament_id` that is hidden, unknown or of another community."
        ),
    },
    "rpc.stream.cast_styles": {
        "summary": "List broadcast styles",
        "description": (
            "Permission: workspace `cast.style`. The community's styles, last changed first, without their "
            "documents: the tournaments each was chosen for (newest first) and whether the tournament on air "
            "renders it, chosen or inherited."
        ),
    },
    "rpc.stream.cast_style_create": {
        "summary": "Create a broadcast style",
        "description": (
            "Permission: workspace `cast.style`. Stores a new style document. A scene it leaves out is drawn as its "
            "`theme` has it, and without a theme as the platform's template has it. Every uploaded file it names must be "
            "a file of this community of the right kind (a picture or a loop for a media layer, a picture for a match card, a font for text), "
            "else 422 `cast_style_file`; a document over 256 KB is 422 `cast_style_too_large`."
        ),
    },
    "rpc.stream.cast_style": {
        "summary": "Get a broadcast style",
        "description": (
            "Permission: workspace `cast.style`. One style with its document and the uploaded files it uses. A style "
            "of another community answers 404."
        ),
    },
    "rpc.stream.cast_style_update": {
        "summary": "Update a broadcast style",
        "description": (
            "Permission: workspace `cast.style`. Replaces the name, the document or both; every save is a new "
            "revision. `revision` is the one the edit started from: if the stored style has moved on, the answer is "
            "409 `cast_style_changed` and nothing is saved. The document is checked as on creation. When the "
            "tournament on air renders this style, open scenes are told to redraw."
        ),
    },
    "rpc.stream.cast_style_delete": {
        "summary": "Delete a broadcast style",
        "description": (
            "Permission: workspace `cast.style`. Deletes the style. Tournaments it was chosen for inherit the style "
            "of the community's previous tournament again."
        ),
    },
    "rpc.stream.cast_assets": {
        "summary": "List broadcast files",
        "description": (
            "Permission: workspace `cast.style`. The pictures, loops and fonts the community uploaded for its "
            "styles, newest first, with their public URLs."
        ),
    },
    "rpc.stream.cast_asset_upload": {
        "summary": "Upload a broadcast file",
        "description": (
            "Permission: workspace `cast.style`. Uploads a PNG, JPEG, GIF, WebP, WebM, WOFF2, TTF or OTF file. The "
            "type is read from the file's contents, not from what the client declares; anything else, SVG included, "
            "is 422 `cast_file_type`. A file over 10 MB is 422 `cast_file_too_large`; one that would take the "
            "community past 500 MB is 409 `cast_storage_full`. Uploading the same file again returns the one "
            "already stored. Without file storage the answer is 503."
        ),
    },
    "rpc.stream.cast_asset_delete": {
        "summary": "Delete a broadcast file",
        "description": (
            "Permission: workspace `cast.style`. Deletes an uploaded file. While any of the community's styles uses "
            "it the answer is 409 `cast_asset_in_use`, one detail per style with the style's name in `field`."
        ),
    },
    "rpc.stream.cast_tournament_style": {
        "summary": "Get a tournament's broadcast style",
        "description": (
            "Permission: workspace `cast.style`. What was chosen for the tournament (`inherit`, `template`, `theme` "
            "or `style`) and the style or the theme its scenes render as a result; with both null it is the "
            "platform's template."
        ),
    },
    "rpc.stream.cast_tournament_style_set": {
        "summary": "Choose a tournament's broadcast style",
        "description": (
            "Permission: workspace `cast.style`. `style` picks one of the community's styles by `style_id`, `theme` "
            "one of the platform's themes by `theme`, `template` the "
            "platform's own look, and `inherit` drops the choice, so the tournament follows the nearest previous "
            "one that has a choice. Later tournaments that inherit change with it; when the one on air does, open "
            "scenes are told to redraw."
        ),
    },
}
