from dataclasses import replace

from shared.domain.objectiveless_maps import AcceptedGame, LoggedMap, Series, resolve_scores

#: Two participations.
FIRST, SECOND = 101, 102
CONTROL, ESCORT, PUSH, CLASH = "control", "escort", "push", "clash"
OBJECTIVELESS = {PUSH, CLASH}


def series(first: int, second: int, *, completed: bool = True) -> Series:
    return Series(
        completed=completed,
        scores={FIRST: float(first), SECOND: float(second)},
    )


def game(number: int, first: int | None, second: int | None) -> AcceptedGame:
    return AcceptedGame(game_id=number, scores={FIRST: first, SECOND: second})


def logged(number: int, mode: str, score: tuple[int, int] = (0, 0), *, flipped: bool = False) -> LoggedMap:
    """The log of game ``number``. ``flipped``: it lists the encounter's second seat first."""
    return LoggedMap(
        match_id=number,
        game_id=number,
        home_seat_id=SECOND if flipped else FIRST,
        home_score=score[0],
        away_score=score[1],
        objectiveless=mode in OBJECTIVELESS,
    )


def test_accepted_game_decides_the_map_in_the_logs_orientation() -> None:
    scores = resolve_scores(
        series(0, 0, completed=False),
        [logged(1, PUSH, flipped=True)],
        [game(1, 1, 0)],
    )
    assert scores == {1: (0, 1)}


def test_last_unknown_map_goes_to_the_side_still_owed_a_win() -> None:
    # Control: first wins. Escort, logged second-first as 3:1: second wins. 1:2 -> Push is second's.
    maps = [logged(1, CONTROL, (2, 0)), logged(2, ESCORT, (3, 1), flipped=True), logged(3, PUSH, flipped=True)]
    assert resolve_scores(series(1, 2), maps, []) == {3: (1, 0)}


def test_wins_that_do_not_add_up_decide_nothing() -> None:
    maps = [logged(1, CONTROL, (2, 0)), logged(2, PUSH)]
    # 2:1 needs three decisive maps; one decisive log is missing.
    assert resolve_scores(series(2, 1), maps, []) == {2: (0, 0)}
    # The second seat is owed nothing and the first already has its one win:
    # Push was a draw or a log is wrong.
    assert resolve_scores(series(1, 0), maps, []) == {2: (0, 0)}


def test_several_unknown_maps_are_decided_only_when_one_side_takes_them_all() -> None:
    maps = [logged(1, CONTROL, (2, 0)), logged(2, PUSH), logged(3, CLASH)]
    assert resolve_scores(series(3, 0), maps, []) == {2: (1, 0), 3: (1, 0)}
    assert resolve_scores(series(2, 1), maps, []) == {2: (0, 0), 3: (0, 0)}


def test_accepted_game_count_must_match_the_logs() -> None:
    # Wins add up (2:0), but three games were played: a drawn map has no log.
    maps = [logged(1, CONTROL, (2, 0)), logged(2, PUSH)]
    games = [game(1, 2, 0), game(2, None, None), game(3, 0, 0)]
    assert resolve_scores(series(2, 0), maps, games) == {2: (0, 0)}
    assert resolve_scores(series(2, 0), maps, games[:2]) == {2: (1, 0)}


def test_the_log_of_a_cancelled_game_never_takes_a_win() -> None:
    # 2:1. The second's win has no log, and the cancelled Push has one: as many logs as games, but not the same games.
    maps = [logged(1, CONTROL, (2, 0)), logged(2, ESCORT, (3, 1)), logged(9, PUSH)]
    games = [game(1, 2, 0), game(2, 3, 1), game(3, 0, 1)]
    assert resolve_scores(series(2, 1), maps, games) == {9: (0, 0)}


def test_a_log_no_game_names_takes_the_win_the_accepted_games_leave() -> None:
    # Reported whole as 2:1 after one accepted game, which has no log: Flashpoint is the first's, so is Push.
    games = [game(1, 0, 2)]
    assert resolve_scores(series(2, 1), [logged(8, CONTROL, (3, 1)), logged(9, PUSH)], games) == {9: (1, 0)}
    # Its Push log alone may be either of the two maps left, both the first's.
    assert resolve_scores(series(2, 1), [logged(9, PUSH)], games) == {9: (0, 0)}
    # The captains' accepted score outranks the log's own.
    assert resolve_scores(series(1, 1), [logged(1, ESCORT, (3, 3)), logged(9, CLASH, flipped=True)], games) == {
        9: (0, 1)
    }


def test_an_annulled_play_takes_no_win_of_the_series() -> None:
    # Played, confirmed and annulled by a reset; the replay was reported whole as 0:2 after one accepted game.
    push, control = (
        replace(logged(number, mode, score), annulled=True)
        for number, mode, score in ((8, PUSH, (0, 0)), (7, CONTROL, (0, 2)))
    )
    games = [game(1, 0, 1)]
    assert resolve_scores(series(0, 2), [push], games) == {8: (0, 0)}
    assert resolve_scores(series(0, 2), [push, control, logged(9, CLASH)], games) == {8: (0, 0), 9: (0, 1)}


def test_open_series_is_never_decided_by_exclusion() -> None:
    assert resolve_scores(series(2, 0, completed=False), [logged(1, CONTROL, (2, 0)), logged(2, PUSH)], []) == {
        2: (0, 0)
    }


def test_each_play_of_a_repeated_map_is_decided_by_its_own_game() -> None:
    games = [game(1, 1, 0), game(2, 0, 1)]
    maps = [logged(1, PUSH), logged(2, PUSH)]
    assert resolve_scores(series(1, 1, completed=False), maps, games) == {1: (1, 0), 2: (0, 1)}


def test_a_game_missing_a_seats_number_decides_nothing() -> None:
    """``game_team.score`` is nullable: a position with no numbers entered for
    one seat is not a result, and must not be read as a 0."""
    assert resolve_scores(series(0, 0, completed=False), [logged(1, PUSH)], [game(1, 1, None)]) == {1: (0, 0)}


def test_a_lobby_is_never_resolved_by_exclusion() -> None:
    """Exclusion is a two-sided argument; three seats have no home/away at all."""
    lobby = Series(
        completed=True,
        scores={FIRST: 1.0, SECOND: 1.0, 103: 1.0},
    )
    assert resolve_scores(lobby, [logged(1, PUSH)], []) == {1: (0, 0)}
