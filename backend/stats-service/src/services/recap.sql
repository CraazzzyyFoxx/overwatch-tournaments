-- psql -XqAt -v year=2026 -f src/services/recap.sql | python generate_recap.py --output /private/viewer
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'Europe/Moscow';
SET LOCAL jit = off;
SELECT json_build_array('year', :'year'::int, current_date);

WITH bounds AS (
    SELECT make_date(:'year'::int, 1, 1) AS lo,
           least(make_date(:'year'::int + 1, 1, 1)::timestamptz, current_timestamp) AS hi
), public_spaces AS MATERIALIZED (
    SELECT id, name FROM workspace WHERE is_active AND NOT is_hidden
), events AS MATERIALIZED (
    SELECT t.id, t.workspace_id, t.start_date, t.name
    FROM tournament.tournament t JOIN public_spaces w ON w.id = t.workspace_id CROSS JOIN bounds
    WHERE t.discipline = 'overwatch' AND NOT t.is_hidden AND t.status = 'completed'
      AND t.start_date >= lo AND t.start_date < hi
), games AS MATERIALIZED (
    SELECT e.id, e.workspace_id, e.tournament_id AS tid, e.custom_game_id AS mix,
           coalesce(e.started_at, e.scheduled_at, e.created_at) AS played
    FROM encounter.encounter e JOIN public_spaces w ON w.id = e.workspace_id
    LEFT JOIN events t ON t.id = e.tournament_id AND t.workspace_id = e.workspace_id
    LEFT JOIN mix.custom_game c ON c.id = e.custom_game_id AND c.workspace_id = e.workspace_id
    CROSS JOIN bounds
    WHERE e.result_status = 'confirmed' AND e.discipline = 'overwatch' AND (
        t.id IS NOT NULL OR (e.tournament_id IS NULL AND c.status = 'completed' AND c.discipline = 'overwatch'
        AND e.created_at >= lo AND e.created_at < hi)
    )
), finals AS (
    -- The last playoff stage decides. Its top non-bronze card without a winner link is the final, and
    -- it counts only when that very card is confirmed. A semifinal always feeds a later card.
    SELECT b.encounter_id AS id, t.workspace_id, t.id AS tid, t.name, s."order" AS stage_order, b.round
    FROM events t JOIN tournament.bracket_encounter b ON b.tournament_id = t.id
    JOIN tournament.stage s ON s.id = b.stage_id AND s.tournament_id = t.id
    WHERE s.stage_type IN ('single_elimination', 'double_elimination') AND b.round > 0
      AND NOT EXISTS (SELECT 1 FROM tournament.encounter_link o
                      WHERE o.source_encounter_id = b.encounter_id AND o.source_position = 1)
      AND (NOT EXISTS (SELECT 1 FROM tournament.encounter_link i WHERE i.target_encounter_id = b.encounter_id)
           OR EXISTS (SELECT 1 FROM tournament.encounter_link i
                      WHERE i.target_encounter_id = b.encounter_id AND i.source_position <= 1))
), members AS NOT MATERIALIZED (
    SELECT wm.id, wm.workspace_id, u.id AS pid, split_part(u.name, '#', 1) AS nick
    FROM workspace_member wm JOIN players."user" u ON u.id = wm.player_id
    JOIN public_spaces w ON w.id = wm.workspace_id
), metrics AS MATERIALIZED (
    SELECT slot, code FROM stats.stat_def WHERE discipline = 'overwatch' AND code IN (
        'hero_time_played', 'hero_damage_dealt', 'damage_blocked', 'damage_taken', 'healing_dealt',
        'defensive_assists', 'offensive_assists', 'assists', 'eliminations', 'final_blows', 'deaths',
        'solo_kills', 'multikills', 'multikill_best', 'objective_kills', 'critical_hits', 'ultimates_used',
        'barrier_damage_dealt', 'environmental_kills', 'first_picks', 'support_kills', 'ultimate_kills'
    )
), metadata AS (
-- Player identities and match totals come from the same PostgreSQL snapshot.
SELECT 1 AS priority, w.id AS space_key, 0::bigint AS item_key, 0::bigint AS sub_key,
       json_build_array('workspace', w.id, w.name) AS payload
FROM public_spaces w
WHERE EXISTS (SELECT 1 FROM events t WHERE t.workspace_id = w.id)
   OR EXISTS (SELECT 1 FROM games g WHERE g.workspace_id = w.id)
UNION ALL
SELECT 1, t.workspace_id, t.id, p.pid, json_build_array('placement', t.workspace_id, p.pid, p.nick, t.id, r.placement)
FROM events t JOIN tournament.participant_result r ON r.tournament_id = t.id
JOIN members p ON p.id = r.workspace_member_id AND p.workspace_id = t.workspace_id
UNION ALL
SELECT 1, g.workspace_id, g.id, 0, json_build_array('game', g.workspace_id, g.id, g.tid, g.mix, g.played::timestamp, c.name,
    ARRAY(SELECT json_build_array(et.score,
        ARRAY(SELECT gt.score FROM encounter.game first_map
              JOIN encounter.game_team gt ON gt.game_id = first_map.id AND gt.encounter_team_id = et.id
              WHERE first_map.encounter_id = g.id AND first_map.position = 1 AND first_map.state = 'confirmed'),
        ARRAY(SELECT json_build_array(p.pid, p.nick) FROM encounter.team_member tm
              JOIN members p ON p.id = tm.workspace_member_id AND p.workspace_id = g.workspace_id
              WHERE tm.encounter_team_id = et.id AND tm.active AND tm.encounter_id = g.id))
        FROM encounter.team et WHERE et.encounter_id = g.id AND et.active AND et.score IS NOT NULL ORDER BY et.id),
    c.image_path)
FROM games g
LEFT JOIN encounter.game m ON m.encounter_id = g.id AND m.position = 1 AND m.state = 'confirmed' AND g.mix IS NOT NULL
LEFT JOIN catalog.entity c ON c.id = m.map_id
UNION ALL
SELECT 1, f.workspace_id, f.id, 0, json_build_array('final', f.workspace_id, f.id, f.tid, f.name, g.played::timestamp,
    ARRAY(SELECT json_build_array(et.name, et.score) FROM encounter.team et
          WHERE et.encounter_id = g.id AND et.active ORDER BY et.slot), f.stage_order, f.round)
FROM finals f LEFT JOIN games g ON g.id = f.id AND g.tid = f.tid
UNION ALL
-- One row per tournament map and player: the whole-match totals, the heroes with playtime and the map result
-- (sign of the player's score against the best other team's, NULL without a confirmed score).
SELECT 2, g.workspace_id, m.id, mp.workspace_member_id, json_build_array('log', g.workspace_id, p.pid, p.nick, g.tid,
    m.id, coalesce(m.played_at, g.played), c.name, t.totals, h.times, c.image_path,
    CASE WHEN o.best IS NOT NULL THEN sign(me.score - o.best)::int END)
FROM games g JOIN stats.match m ON m.encounter_id = g.id AND m.workspace_id = g.workspace_id
JOIN catalog.entity c ON c.id = m.map_entity_id
JOIN stats.match_player mp ON mp.match_id = m.id
JOIN members p ON p.id = mp.workspace_member_id AND p.workspace_id = g.workspace_id
LEFT JOIN encounter.game eg ON eg.id = m.encounter_game_id AND eg.state = 'confirmed'
LEFT JOIN encounter.game_team me ON me.game_id = eg.id AND me.encounter_team_id = mp.encounter_team_id
LEFT JOIN LATERAL (SELECT max(op.score) AS best FROM encounter.game_team op
                   WHERE op.game_id = me.game_id AND op.encounter_team_id <> me.encounter_team_id
                     AND op.score IS NOT NULL) o ON true
CROSS JOIN LATERAL (SELECT json_object_agg(d.code, l.values[d.slot]) AS totals
                    FROM stats.match_line l JOIN metrics d ON l.values[d.slot] IS NOT NULL
                    WHERE l.match_id = m.id AND l.workspace_member_id = mp.workspace_member_id
                      AND l.entity_id IS NULL) t
CROSS JOIN LATERAL (SELECT coalesce(json_agg(json_build_array(e.name, e.attrs->>'class', l.values[d.slot], e.image_path)
                                             ORDER BY l.entity_id), '[]') AS times
                    FROM stats.match_line l JOIN metrics d ON d.code = 'hero_time_played'
                    JOIN catalog.entity e ON e.id = l.entity_id AND e.discipline = 'overwatch' AND e.kind = 'character'
                    WHERE l.match_id = m.id AND l.workspace_member_id = mp.workspace_member_id
                      AND l.values[d.slot] > 0) h
WHERE g.tid IS NOT NULL AND m.discipline = 'overwatch' AND t.totals IS NOT NULL
UNION ALL
SELECT 1, t.workspace_id, p.pid, 0, json_build_array('mvp', t.workspace_id, p.pid)
FROM achievements.evaluation_result a JOIN achievements.rule r ON r.id = a.achievement_rule_id
JOIN events t ON t.id = a.tournament_id AND t.workspace_id = r.workspace_id
JOIN members p ON p.id = a.workspace_member_id AND p.workspace_id = t.workspace_id
WHERE r.name = 'MVP карты'
)
-- Player logs last: their order is the first-seen tie break of heroes and arenas.
SELECT payload FROM metadata ORDER BY priority, space_key, item_key, sub_key;
SELECT json_build_array('end');
COMMIT;
