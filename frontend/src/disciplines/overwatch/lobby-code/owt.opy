# The lobby code of a tournament match: what the game writes into its log file for our decoder.
#
# LogTime 1.60 by Caldoran (https://workshop.codes/logtime), trimmed, plus rows of our own. LogTime's rules are called "Logs: …"
# and "Initialisation: …", ours "OWT: …". Its settings are gone: what the decoder reads is always written.
#
# After a change: `bun run gen:lobby-code`. The page replaces 1234567 with the number of the match.

settings {
    "main": {
        "description": "Match log for the tournament site.\nBuilt on LogTime 1.60 by Caldoran: workshop.codes/logtime",
        "modeName": "Match log"
    },
    "lobby": {
        "mapRotation": "afterGame",
        "spectatorSlots": 12,
        "pauseGameOnDisconnect": true,
        "returnToLobby": "afterGame"
    },
    "gamemodes": {
        "assault": {
            "enableCompetitiveRules": true
        },
        "clash": {
            "captureSpeed%": 45,
            "enableCompetitiveRules": true
        },
        "control": {
            "enableCompetitiveRules": true
        },
        "escort": {
            "enableCompetitiveRules": true
        },
        "flashpoint": {
            "enableCompetitiveRules": true,
            "scoreToWin": 5
        },
        "hybrid": {
            "enableCompetitiveRules": true
        },
        "push": {
            "enableCompetitiveRules": true
        }
    }
}

# LogTime's steps, in per cent.
macro POINT_STEP = 33.3
macro PAYLOAD_STEP = 10

globalvar Match_CurrentMatchTime
globalvar Logs_CurrentObjectiveIndex
globalvar Logs_CurrentControlScoringTeam
globalvar Logs_PointCaptureProgress
globalvar Logs_PayloadCaptureProgress

playervar Logs_LastHero
playervar Logs_LastHeroTime
playervar Logs_HeroesPlayedTimeArray
playervar Logs_HeroesPlayedArray
playervar Logs_OffensiveAssists
playervar Logs_DefensiveAssists
playervar Logs_CurrentHeroIterator
playervar Logs_CurrentHeroIterated
playervar Logs_UltimateID
playervar Logs_DuplicateID

subroutine CalcHeroPlayedTime

rule "Initialisation: Player":
    @Event eachPlayer
    eventPlayer.Logs_HeroesPlayedArray = []

rule "Logs: Update Match Time":
    Match_CurrentMatchTime = 0
    while true:
        waitUntil(isGameInProgress(), 99999)
        chaseAtRate(Match_CurrentMatchTime, 99999, 1, ChaseRateReeval.NONE)
        waitUntil(not isGameInProgress(), 99999)
        stopChasing(Match_CurrentMatchTime)

rule "Logs: Match Start":
    @Condition getMatchRound() == 1
    logToInspector(",match_start,{0},{1}".format("{0},{1},{2}".format(Match_CurrentMatchTime, __getCurrentMap__(), getCurrentGamemode()), "{0},{1}".format(Team.1, Team.2)))

rule "Logs: Round Start":
    @Condition isInSetup() == true
    Logs_CurrentControlScoringTeam = Team.ALL
    Logs_CurrentObjectiveIndex = getCurrentObjective()
    logToInspector(",round_start,{0},{1},{2}".format("{0},{1},{2}".format(Match_CurrentMatchTime, getMatchRound(), (Team.1 if isTeamOnOffense(Team.1) else Team.2) if getCurrentGamemode() != Gamemode.CONTROL else null), "{0},{1}".format(teamScore(Team.1), teamScore(Team.2)), "{0}".format(getCurrentObjective())))
    waitUntil(isGameInProgress(), 99999)
    logToInspector(",setup_complete,{0}".format("{0},{1},{2}".format(Match_CurrentMatchTime, getMatchRound(), getMatchTime())))

rule "Logs: Round Complete":
    @Condition isMatchBetweenRounds() == true
    logToInspector(",round_end,{0},{1},{2}".format("{0},{1},{2}".format(Match_CurrentMatchTime, getMatchRound(), (Team.1 if isTeamOnOffense(Team.1) else Team.2) if getCurrentGamemode() != Gamemode.CONTROL else null), "{0},{1}".format(teamScore(Team.1), teamScore(Team.2)), "{0},{1},{2}".format(getCurrentObjective(), "{0},{1}".format(getControlScorePercentage(Team.1), getControlScorePercentage(Team.2)), getMatchTime())))

rule "Logs: Match Complete":
    @Condition isMatchComplete() == true
    logToInspector(",match_end,{0},{1},{2}".format("{0},{1}".format(Match_CurrentMatchTime, getMatchRound()), "{0}".format(teamScore(Team.1)), "{0}".format(teamScore(Team.2))))

rule "Logs: Control Point Increment":
    @Condition isGameInProgress() == true
    @Condition getCapturePercentage() >= Logs_PointCaptureProgress + POINT_STEP
    logToInspector(",point_progress,{0},{1}".format("{0},{1}".format(Match_CurrentMatchTime, getMatchRound()), "{0},{1},{2}".format(getOppositeTeam(getControlScoringTeam()) if getCurrentGamemode() == Gamemode.CONTROL else Team.1 if isTeamOnOffense(Team.1) else Team.2, getCurrentObjective(), getCapturePercentage())))
    Logs_PointCaptureProgress += POINT_STEP

rule "Logs: Payload Increment":
    @Condition isGameInProgress() == true
    @Condition getPayloadProgressPercentage() >= Logs_PayloadCaptureProgress + PAYLOAD_STEP
    logToInspector(",payload_progress,{0},{1}".format("{0},{1}".format(Match_CurrentMatchTime, getMatchRound()), "{0},{1},{2}".format(Team.1 if isTeamOnOffense(Team.1) else Team.2, getCurrentObjective(), getPayloadProgressPercentage())))
    Logs_PayloadCaptureProgress += PAYLOAD_STEP

rule "Logs: Reset Control Point Progress":
    @Condition isGameInProgress() == true
    @Condition getCapturePercentage() == 0
    Logs_PointCaptureProgress = 0

rule "Logs: Reset Payload Progress":
    @Condition isGameInProgress() == true
    @Condition getPayloadProgressPercentage() == 0
    Logs_PayloadCaptureProgress = 0

rule "Logs: Objective Updated + Objective Captured (Clash)":
    @Condition Logs_CurrentObjectiveIndex != getCurrentObjective()
    if getCurrentGamemode() == Gamemode.CLASH:
        logToInspector(",objective_captured,{0},{1},{2}".format("{0},{1}".format(Match_CurrentMatchTime, getMatchRound()), "{0},{1}".format(Team.1 if getCurrentObjective() > Logs_CurrentObjectiveIndex else Team.2, getCurrentObjective()), "{0},{1},{2}".format(null, null, getMatchTime())))
    logToInspector(",objective_updated,{0},{1}".format("{0},{1}".format(Match_CurrentMatchTime, getMatchRound()), "{0},{1}".format(Logs_CurrentObjectiveIndex, getCurrentObjective())))
    wait()
    Logs_CurrentObjectiveIndex = getCurrentObjective()

rule "Logs: Objective Captured (Assault/Escort/Hybrid)":
    @Condition isGameInProgress() == true
    @Condition getCurrentGamemode() != Gamemode.CONTROL
    @Condition getCurrentGamemode() != Gamemode.FLASHPOINT
    @Condition getCurrentGamemode() != Gamemode.PUSH
    @Condition getCurrentGamemode() != Gamemode.CLASH
    @Condition isObjectiveComplete(Logs_CurrentObjectiveIndex) == true
    logToInspector(",objective_captured,{0},{1},{2}".format("{0},{1}".format(Match_CurrentMatchTime, getMatchRound()), "{0},{1}".format(Team.1 if isTeamOnOffense(Team.1) else Team.2, getCurrentObjective()), "{0},{1},{2}".format(null, null, getMatchTime())))

rule "Logs: Objective Captured (Control/Flashpoint)":
    @Condition isGameInProgress() == true
    @Condition (getCurrentGamemode() == Gamemode.CONTROL or getCurrentGamemode() == Gamemode.FLASHPOINT) == true
    @Condition getControlScoringTeam() != Logs_CurrentControlScoringTeam
    logToInspector(",objective_captured,{0},{1},{2}".format("{0},{1}".format(Match_CurrentMatchTime, getMatchRound()), "{0},{1}".format(getControlScoringTeam(), getCurrentObjective()), "{0},{1},{2}".format(getControlScorePercentage(Team.1), getControlScorePercentage(Team.2), getMatchTime())))
    Logs_CurrentControlScoringTeam = getControlScoringTeam()

rule "Logs: Kills":
    @Event playerDied
    @Condition isGameInProgress() == true
    logToInspector(",kill,{0},{1}".format(Match_CurrentMatchTime, "{0},{1},{2}".format("{0},{1},{2}".format(attacker.getTeam(), attacker, attacker.getHero()), "{0},{1},{2}".format(victim.getTeam(), victim, victim.getHero()), "{0},{1},{2}".format("{0},{1}".format(eventAbility, eventDamage), eventWasCriticalHit, eventWasEnvironment))))

rule "Logs: Hero Spawn/Swap":
    @Event eachPlayer
    @Condition eventPlayer.getHero() != eventPlayer.Logs_LastHero
    @Condition isMatchComplete() == false
    if eventPlayer.getHero() in getAllHeroes():
        if eventPlayer.Logs_LastHero in getAllHeroes():
            logToInspector(",hero_swap,{0},{1},{2}".format(Match_CurrentMatchTime, "{0},{1}".format(eventPlayer.getTeam(), eventPlayer), "{0},{1},{2}".format(eventPlayer.getHero(), eventPlayer.Logs_LastHero, Match_CurrentMatchTime - eventPlayer.Logs_LastHeroTime)))
        else:
            logToInspector(",hero_spawn,{0},{1},{2}".format(Match_CurrentMatchTime, "{0},{1}".format(eventPlayer.getTeam(), eventPlayer), "{0},{1},{2}".format(eventPlayer.getHero(), eventPlayer.Logs_LastHero, Match_CurrentMatchTime - eventPlayer.Logs_LastHeroTime)))
    if not eventPlayer.getHero() in eventPlayer.Logs_HeroesPlayedArray and eventPlayer.getHero() in getAllHeroes():
        eventPlayer.Logs_HeroesPlayedArray.append(eventPlayer.getHero())
    if eventPlayer.getHero() in getAllHeroes() and eventPlayer.Logs_LastHero in getAllHeroes():
        CalcHeroPlayedTime()
    eventPlayer.Logs_LastHero = eventPlayer.getHero()
    eventPlayer.Logs_LastHeroTime = Match_CurrentMatchTime

def CalcHeroPlayedTime():
    @Name "Logs: Calculate Hero Played Time (Subroutine)"
    eventPlayer.Logs_HeroesPlayedTimeArray[eventPlayer.Logs_HeroesPlayedArray.index(eventPlayer.Logs_LastHero)] += Match_CurrentMatchTime - eventPlayer.Logs_LastHeroTime

rule "Logs: Offensive Assists":
    @Event eachPlayer
    @Condition eventPlayer.Logs_OffensiveAssists < eventPlayer.getStatistic(Stat.OFFENSIVE_ASSISTS)
    @Condition isGameInProgress() == true
    logToInspector(",offensive_assist,{0},{1},{2}".format("{0}".format(Match_CurrentMatchTime), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), "{0}".format(eventPlayer.getHeroOfDuplication())))
    eventPlayer.Logs_OffensiveAssists++
    if ruleCondition:
        loop()

rule "Logs: Defensive Assists":
    @Event eachPlayer
    @Condition eventPlayer.Logs_DefensiveAssists < eventPlayer.getStatistic(Stat.DEFENSIVE_ASSISTS)
    @Condition isGameInProgress() == true
    logToInspector(",defensive_assist,{0},{1},{2}".format("{0}".format(Match_CurrentMatchTime), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), "{0}".format(eventPlayer.getHeroOfDuplication())))
    eventPlayer.Logs_DefensiveAssists++
    if ruleCondition:
        loop()

rule "Logs: Ultimate Charged":
    @Event eachPlayer
    @Condition eventPlayer.getUltCharge() == 100
    @Condition isGameInProgress() == true
    eventPlayer.Logs_UltimateID++
    # Out of the mech D.Va charges a new one, not an ultimate.
    if not (eventPlayer.getHero() == Hero.DVA and eventPlayer.isInAlternateForm()):
        logToInspector(",ultimate_charged,{0},{1},{2}".format("{0}".format(Match_CurrentMatchTime), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), "{0},{1}".format(eventPlayer.getHeroOfDuplication(), eventPlayer.Logs_UltimateID)))

rule "Logs: Ultimate Used":
    @Event eachPlayer
    @Condition eventPlayer.isUsingUltimate() == true
    @Condition eventPlayer.getHero() != Hero.DVA
    @Condition isGameInProgress() == true
    logToInspector(",ultimate_start,{0},{1},{2}".format("{0}".format(Match_CurrentMatchTime), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), "{0},{1}".format(eventPlayer.getHeroOfDuplication(), eventPlayer.Logs_UltimateID)))
    waitUntil(not eventPlayer.isUsingUltimate(), 99999)
    logToInspector(",ultimate_end,{0},{1},{2}".format("{0}".format(Match_CurrentMatchTime), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), "{0},{1}".format(eventPlayer.getHeroOfDuplication(), eventPlayer.Logs_UltimateID)))

rule "Logs: D.Va Self-Destruct Used":
    @Event eachPlayer
    @Condition eventPlayer.isUsingUltimate() == true
    @Condition eventPlayer.getHero() == Hero.DVA
    @Condition isGameInProgress() == true
    wait(1.74)
    # Still in the mech after this long: she called a new one, and that is not an ultimate either.
    if eventPlayer.isInAlternateForm():
        logToInspector(",ultimate_start,{0},{1},{2}".format("{0}".format(Match_CurrentMatchTime), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), "{0},{1}".format(eventPlayer.getHeroOfDuplication(), eventPlayer.Logs_UltimateID)))
        waitUntil(not eventPlayer.isUsingUltimate(), 99999)
        logToInspector(",ultimate_end,{0},{1},{2}".format("{0}".format(Match_CurrentMatchTime), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), "{0},{1}".format(eventPlayer.getHeroOfDuplication(), eventPlayer.Logs_UltimateID)))

rule "Logs: Echo Duplicate":
    @Event eachPlayer
    @Condition isGameInProgress() == true
    @Condition eventPlayer.isDuplicatingAHero() == true
    eventPlayer.Logs_DuplicateID = eventPlayer.Logs_UltimateID
    logToInspector(",echo_duplicate_start,{0},{1},{2}".format(Match_CurrentMatchTime, "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), "{0},{1}".format(eventPlayer.getHeroOfDuplication(), eventPlayer.Logs_DuplicateID)))
    waitUntil(not eventPlayer.isDuplicatingAHero(), 99999)
    logToInspector(",echo_duplicate_end,{0},{1},{2}".format(Match_CurrentMatchTime, "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()), eventPlayer.Logs_DuplicateID))

rule "Logs: Mercy Resurrect":
    @Event eachPlayer
    @Condition isGameInProgress() == true
    @Condition eventPlayer.isDead() == true
    waitUntil(eventPlayer.isAlive(), 99999)
    wait(0.24)
    if not eventPlayer.isInSpawnRoom() and isGameInProgress():
        logToInspector(",mercy_rez,{0},{1}".format(Match_CurrentMatchTime, "{0},{1}".format("{0},{1},{2}".format(eventPlayer.getTeam(), getPlayersOnHero(Hero.MERCY, eventPlayer.getTeam()), Hero.MERCY), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.getHero()))))

rule "Logs: Player Stat Summary":
    @Event eachPlayer
    @Condition isMatchBetweenRounds() == true
    CalcHeroPlayedTime()
    eventPlayer.Logs_LastHero = eventPlayer.getHero()
    eventPlayer.Logs_LastHeroTime = Match_CurrentMatchTime
    for eventPlayer.Logs_CurrentHeroIterator in range(len(eventPlayer.Logs_HeroesPlayedArray)):
        eventPlayer.Logs_CurrentHeroIterated = eventPlayer.Logs_HeroesPlayedArray[eventPlayer.Logs_CurrentHeroIterator]
        logToInspector(",player_stat,{0},{1},{2}".format("{0},{1}".format(Match_CurrentMatchTime, getMatchRound()), "{0},{1},{2}".format(eventPlayer.getTeam(), eventPlayer, eventPlayer.Logs_CurrentHeroIterated), "{0},{1}".format("{0},{1},{2}".format("{0},{1},{2}".format("{0},{1},{2}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.ELIMINATIONS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.FINAL_BLOWS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.DEATHS)), "{0},{1},{2}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.DAMAGE_DEALT), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.BARRIER_DAMAGE_DEALT), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.HERO_DAMAGE_DEALT)), "{0},{1},{2}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.HEALING_DEALT), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.HEALING_RECEIVED), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SELF_HEALING))), "{0},{1},{2}".format("{0},{1}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.DAMAGE_TAKEN), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.DAMAGE_BLOCKED)), "{0},{1}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.DEFENSIVE_ASSISTS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.OFFENSIVE_ASSISTS)), "{0},{1}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.ULTIMATES_EARNED), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.ULTIMATES_USED))), "{0},{1}".format("{0},{1},{2}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.MULTIKILL_BEST), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.MULTIKILLS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SOLO_KILLS)), "{0},{1},{2}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.OBJECTIVE_KILLS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.ENVIRONMENTAL_KILLS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.ENVIRONMENTAL_DEATHS)))), "{0},{1}".format("{0},{1},{2}".format("{0},{1}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.CRITICAL_HITS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.CRITICAL_HIT_ACCURACY)), "{0},{1},{2}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SCOPED_ACCURACY), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SCOPED_CRITICAL_HIT_ACCURACY), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SCOPED_CRITICAL_HIT_KILLS)), "{0},{1},{2}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SHOTS_FIRED), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SHOTS_HIT), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SHOTS_MISSED))), "{0},{1}".format("{0},{1},{2}".format(eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SCOPED_SHOTS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.SCOPED_HITS), eventPlayer.getHeroStatistic(eventPlayer.Logs_CurrentHeroIterated, HeroStat.WEAPON_ACCURACY)), eventPlayer.Logs_HeroesPlayedTimeArray[eventPlayer.Logs_CurrentHeroIterator])))))

# ---------------------------------------------------------------------------------------------------------------------
# Rows of our own.
# STATE, PAIRS, PROBE and QUIET exist for the test builds and go away with the verdict of the test in the game.
macro STATE = true
macro PAIRS = true
macro PROBE = false     # the load every 10 s, so that a build without state rows can be measured too
macro QUIET = false     # the inspector stops recording; whether the log file is still written is what the test finds out
# The load average that brakes the rows of our own, and the one that lets them go again.
macro CALM_LOAD = 65
macro BUSY_LOAD = 80
macro FULL_LOAD = 95
macro HOLD = 120        # a state row waits this long: the file on the host's PC must not be a radar

globalvar level = 0      # 0: everything, 1: calmer, 2: only the game's own events
globalvar calm = 0       # seconds in a row below CALM_LOAD
globalvar peak = 0       # highest load since the last state row
globalvar second = 0
globalvar shot = 0       # when the last state row was taken
globalvar points = 0
globalvar row
globalvar held = []      # state rows waiting to be written, and when each may be
globalvar due = []
globalvar pairs = ""
globalvar turn = 0       # whose pairs go into the row next
globalvar seat
globalvar p
playervar dealt = [0, 0, 0, 0, 0, 0]
playervar healed = [0, 0, 0, 0, 0, 0]

rule "OWT: which match":
    @Event global
    if QUIET:
        disableInspector()
    logToInspector(",owt_match,{},1,1234567".format(Match_CurrentMatchTime))

rule "OWT: the score moves":
    @Event global
    @Condition teamScore(Team.1) * 100 + teamScore(Team.2) != points
    points = teamScore(Team.1) * 100 + teamScore(Team.2)
    logToInspector(",owt_score,{},{},{}".format(Match_CurrentMatchTime, getMatchRound(), "{},{}".format(teamScore(Team.1), teamScore(Team.2))))

# No wait inside: two rules call it and share its variables.
def takeState():
    shot = getTotalTimeElapsed()
    row = ",owt_state,{},{},{},{}".format(Match_CurrentMatchTime, getMatchRound(), getAverageServerLoad(), peak)
    peak = 0
    p = getPlayers(Team.ALL)
    for seat in range(0, len(p)):
        row = "{},{},{}".format(row, p[seat], "{},{},{}".format(p[seat].getPosition(), p[seat].getHealth(), p[seat].getUltCharge()))
    held.append(row)
    due.append(shot + HOLD)

def clearPairs():
    pairs = ""
    turn = 0
    getPlayers(Team.ALL).dealt = [0, 0, 0, 0, 0, 0]
    getPlayers(Team.ALL).healed = [0, 0, 0, 0, 0, 0]

# One player into the row, the last one writes it. Whoever a change of players skips keeps his sums for the next row.
def takePair():
    if turn < len(getPlayers(Team.ALL)):
        p = getPlayers(Team.ALL)[turn]
        pairs = "{},{},{}".format(pairs, p, "{},{},{}".format(p.getSlot(), "{},{},{}".format(p.dealt[0], p.dealt[1], "{},{},{}".format(p.dealt[2], p.dealt[3], "{},{}".format(p.dealt[4], p.dealt[5]))), "{},{},{}".format(p.healed[0], p.healed[1], "{},{},{}".format(p.healed[2], p.healed[3], "{},{}".format(p.healed[4], p.healed[5])))))
        p.dealt = [0, 0, 0, 0, 0, 0]
        p.healed = [0, 0, 0, 0, 0, 0]
        turn += 1
    if turn > 0 and turn >= len(getPlayers(Team.ALL)):
        logToInspector(",owt_pairs,{},{}{}".format(Match_CurrentMatchTime, getMatchRound(), pairs))
        pairs = ""
        turn = 0

def tellLoad():
    calm = 0
    clearPairs()
    logToInspector(",owt_load,{},{},{}".format(Match_CurrentMatchTime, getMatchRound(), "{},{},{}".format(level, getAverageServerLoad(), peak)))

rule "OWT: every second of play":
    @Event global
    @Condition isGameInProgress() == true
    # Healing between rounds belongs to none.
    clearPairs()
    while isGameInProgress():
        # A second, or less when the round ends in it.
        waitUntil(not isGameInProgress(), 1)
        if not isGameInProgress():
            break
        second += 1
        peak = max(peak, getPeakServerLoad())
        calm = calm + 1 if getAverageServerLoad() < CALM_LOAD else 0
        if getAverageServerLoad() >= FULL_LOAD and level < 2:
            level = 2
            tellLoad()
        elif getAverageServerLoad() >= BUSY_LOAD and level < 1:
            level = 1
            tellLoad()
        elif calm >= 30 and level > 0:
            level -= 1
            tellLoad()
        if PROBE and second % 10 == 0:
            logToInspector(",owt_load,{},{},{}".format(Match_CurrentMatchTime, getMatchRound(), "{},{},{}".format(level, getAverageServerLoad(), peak)))
            peak = 0
        if STATE and level < 2 and getTotalTimeElapsed() - shot >= 5 + 5 * level:
            takeState()
        if len(due) > 0 and due[0] <= getTotalTimeElapsed():
            logToInspector(held[0])
            del held[0]
            del due[0]
        # One player a second: 5v5 makes a row in ten.
        if PAIRS and level == 0:
            takePair()
    # The round is over: finish the row and write one more, or its last seconds would count for the next round.
    if PAIRS and level == 0:
        while turn > 0:
            takePair()
        takePair()
        while turn > 0:
            takePair()

rule "OWT: a kill":
    @Event playerDied
    @Condition STATE
    @Condition isGameInProgress() == true
    @Condition level < 2
    @Condition getTotalTimeElapsed() - shot >= 1
    takeState()

rule "OWT: damage by pair":
    @Event playerDealtDamage
    @Condition PAIRS
    @Condition level == 0
    @Condition victim.getTeam() != eventPlayer.getTeam()
    eventPlayer.dealt[victim.getSlot()] += eventDamage

rule "OWT: healing by pair":
    @Event playerDealtHealing
    @Condition PAIRS
    @Condition level == 0
    @Condition eventWasHealthPack == false
    eventPlayer.healed[healee.getSlot()] += eventHealing

rule "OWT: the map is over":
    @Event global
    @Condition isMatchComplete() == true
    # match_end comes first: a host who leaves at once still has a whole log.
    wait(1)
    while len(held) > 0:
        logToInspector(held[0])
        del held[0]
        wait(0.1)
    due = []
