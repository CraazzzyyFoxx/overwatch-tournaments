"""Каталог правил номинаций и титулов для годового рекапа.

Правило проверяет словарь числовых показателей игрока (все ключи всегда есть;
боевые суммы без логов равны 0, поэтому пороги у них заведомо высокие).
`title` - короткий позитивный архетип, не совпадающий с названием номинации;
`group` - семья достижений, одинаковая у повторов одной идеи.
Редкость и выбор победителей считает вызывающий код.

Тексты: обращение на «вы», без рода. Сначала число, потом короткая фраза.
Доля или «N из M» - только если ею можно гордиться (больше половины).
У титула своя строка `title_line`: она объясняет титул, а не повторяет номинацию.
"""

from collections.abc import Callable
from dataclasses import dataclass

Stats = dict[str, int | float]
Describe = Callable[[Stats], str]


@dataclass(frozen=True, slots=True)
class Rule:
    key: str
    group: str
    name: str
    title: str | None
    predicate: Callable[[Stats], bool]
    describe: Describe
    title_line: Describe | None = None


def _n(v: float) -> str:
    """Целое с неразрывными пробелами между тысячами: 1 234 567."""
    return f"{round(v):,}".replace(",", "\u00a0")


def _d(v: float) -> str:
    """Дробь с одним знаком и запятой: 2,3."""
    return f"{v:.1f}".replace(".", ",")


def _pl(v: float, one: str, few: str, many: str) -> str:
    """'21 раунд', '22 раунда', '25 раундов', '11 раундов'."""
    n = round(v)
    if 11 <= n % 100 <= 14:
        form = many
    elif n % 10 == 1:
        form = one
    elif 2 <= n % 10 <= 4:
        form = few
    else:
        form = many
    return f"{_n(n)} {form}"


def _hours(seconds: float) -> str:
    h = seconds / 3600
    return f"{_d(h) if h < 10 else _n(h)} ч"


def _join(parts: list[str]) -> str:
    """'a', 'a и b', 'a, b и c'."""
    return parts[0] if len(parts) == 1 else f"{', '.join(parts[:-1])} и {parts[-1]}"


_MEDALS = (
    ("gold", ("золотая медаль", "золотые медали", "золотых медалей")),
    ("silver", ("серебряная медаль", "серебряные медали", "серебряных медалей")),
    ("bronze", ("бронзовая медаль", "бронзовые медали", "бронзовых медалей")),
)


def _medals(s: Stats) -> str:
    return _join([_pl(s[key], *forms) for key, forms in _MEDALS if s[key]])


def _played(s: Stats, with_tournaments: bool = False) -> str:
    parts: list[str] = []
    if with_tournaments and s["tournaments"]:
        parts.append(_pl(s["tournaments"], "турнир", "турнира", "турниров"))
    if s["series"]:
        parts.append(_pl(s["series"], "серия", "серии", "серий"))
    if s["rounds"]:
        parts.append(_pl(s["rounds"], "раунд в миксах", "раунда в миксах", "раундов в миксах"))
    if s["maps"]:
        parts.append(_pl(s["maps"], "карта в логах", "карты в логах", "карт в логах"))
    return _join(parts)


def _share(pct: float, where: str) -> str:
    """'Весь записанный год — на танках.' или '78% игрового времени — на танках.'"""
    return f"Весь записанный год — {where}." if pct >= 99.5 else f"{round(pct)}% игрового времени — {where}."


def _roles(s: Stats) -> str:
    """Только роли с временем: 'Танк 52%, урон 48%'."""
    parts = [
        f"{label} {round(s[key])}%"
        for key, label in (("tank_pct", "танк"), ("damage_pct", "урон"), ("support_pct", "поддержка"))
        if round(s[key])
    ]
    text = ", ".join(parts)
    return text[:1].upper() + text[1:]


def _of_series(s: Stats) -> str:
    """Доля побед только когда она больше половины."""
    return f" Это {round(s['win_pct'])}% всех серий." if s["win_pct"] > 50 else ""


def _of_rounds(s: Stats) -> str:
    return f" Это {round(s['mix_win_pct'])}% всех раундов." if s["mix_win_pct"] > 50 else ""


def _series(v: float) -> str:
    return _pl(v, "серия", "серии", "серий")


def _wins(v: float) -> str:
    return _pl(v, "победа", "победы", "побед")


def _times(v: float) -> str:
    return _pl(v, "раз", "раза", "раз")


RULES: tuple[Rule, ...] = (
    # --- Участие ---
    Rule(
        "participation",
        "participation",
        "Год в игре",
        "Участник года",
        lambda s: s["tournaments"] + s["series"] + s["rounds"] + s["maps"] >= 1,
        lambda s: f"{_played(s, True)} за год. Каждая игра — часть этой истории.",
        title_line=lambda s: f"{_played(s, True)} — ваш вклад в этот сезон.",
    ),
    Rule(
        "first_steps",
        "newcomer",
        "Короткий сезон",
        "Гость на огонёк",
        lambda s: 1 <= s["series"] + s["rounds"] <= 5 and s["days"] <= 3,
        lambda s: f"{_played(s)} за год. Коротко, но в историю сезона вы уже попали.",
        title_line=lambda s: f"Заглянули ненадолго: {_played(s)}. В следующем году ждём на подольше.",
    ),
    # --- Турниры: места ---
    Rule(
        "gold_1",
        "gold",
        "Золотая медаль",
        "Чемпион",
        lambda s: s["gold"] >= 1,
        lambda s: (
            "Один турнир за год — и сразу золото."
            if s["tournaments"] == 1
            else f"{_pl(s['gold'], 'золотая медаль', 'золотые медали', 'золотых медалей')} за год. Выше места нет."
        ),
        title_line=lambda s: (
            "Победа на турнире. Ваше имя — в списке чемпионов года."
            if s["gold"] == 1
            else f"{_wins(s['gold'])} на турнирах. Ваше имя — в списке чемпионов года."
        ),
    ),
    Rule(
        "gold_2",
        "gold",
        "Золотой дубль",
        None,
        lambda s: s["gold"] >= 2,
        lambda s: (
            f"{_pl(s['gold'], 'золотая медаль', 'золотые медали', 'золотых медалей')} за год. Золото — уже привычка."
        ),
    ),
    Rule(
        "prize",
        "podium",
        "На пьедестале",
        "Призёр",
        lambda s: s["podiums"] >= 1 and s["gold"] == 0,
        lambda s: f"{_medals(s)}. Место на пьедестале — ваше.",
        title_line=lambda s: f"{_medals(s)} за год. Пьедестал вас запомнил.",
    ),
    Rule(
        "podium_3",
        "podium",
        "Любимец пьедестала",
        None,
        lambda s: s["podiums"] >= 3,
        lambda s: f"{_pl(s['podiums'], 'призовое место', 'призовых места', 'призовых мест')} за год: {_medals(s)}.",
    ),
    Rule(
        "medal_set",
        "medal_set",
        "Полный комплект медалей",
        "Собиратель наград",
        lambda s: s["gold"] >= 1 and s["silver"] >= 1 and s["bronze"] >= 1,
        lambda s: "Золото, серебро и бронза за один год. Коллекция собрана.",
        title_line=lambda s: f"{_medals(s)}. Все три цвета на одной полке.",
    ),
    Rule(
        "top5_3",
        "top5",
        "Стабильно в пятёрке",
        None,
        lambda s: s["top5"] >= 3,
        lambda s: f"{_times(s['top5'])} в пятёрке лучших на турнире. Вас стабильно видно в верхней части таблицы.",
    ),
    # --- Турниры: серии ---
    Rule(
        "wins_20",
        "series_wins",
        "Двадцать побед",
        "Серийный победитель",
        lambda s: s["wins"] >= 20,
        lambda s: f"{_wins(s['wins'])} в турнирных сериях за год.{_of_series(s)}",
        title_line=lambda s: f"{_wins(s['wins'])} в турнирных сериях. Счёт побед давно перевалил за двадцать.",
    ),
    Rule(
        "unbeaten",
        "unbeaten",
        "Ни одного поражения",
        "Несгибаемый",
        lambda s: s["series"] >= 5 and s["losses"] == 0,
        lambda s: f"{_series(s['series'])} — и ни одного поражения.",
        title_line=lambda s: f"{_series(s['series'])} без единого поражения. Обыграть вас за год не смог никто.",
    ),
    Rule(
        "winrate_70",
        "winrate",
        "Семь из десяти",
        None,
        lambda s: s["series"] >= 10 and s["wins"] * 10 >= s["series"] * 7,
        lambda s: (
            f"{round(s['win_pct'])}% побед: {_n(s['wins'])} из {_series(s['series'])}. "
            "Ставить против вас было рискованно."
        ),
    ),
    Rule(
        "comebacks_2",
        "comebacks",
        "Отыграться можно",
        "Мастер возвращений",
        lambda s: s["comebacks"] >= 2,
        lambda s: f"{_times(s['comebacks'])} проиграли первую карту — и всё равно забрали серию.",
        title_line=lambda s: (
            f"Проигранная первая карта вас не пугает: {_times(s['comebacks'])} вы разворачивали серию в свою пользу."
        ),
    ),
    Rule(
        "streak_6",
        "streak",
        "Победная лента",
        "Неудержимый",
        lambda s: s["streak"] >= 6,
        lambda s: f"{_wins(s['streak'])} подряд на одном турнире.",
        title_line=lambda s: f"{_wins(s['streak'])} подряд на одном турнире. Остановить вас было непросто.",
    ),
    Rule(
        "sweeps_2",
        "sweeps",
        "Победы всухую",
        "Без лишних карт",
        lambda s: s["sweeps"] >= 2,
        lambda s: f"{_series(s['sweeps'])} без единой проигранной карты.",
        title_line=lambda s: f"{_series(s['sweeps'])} — всухую. Соперникам не досталось ни одной карты.",
    ),
    Rule(
        "draws_3",
        "draws",
        "Мастер ничьих",
        None,
        lambda s: s["draws"] >= 3,
        lambda s: f"{_pl(s['draws'], 'ничья', 'ничьи', 'ничьих')} в турнирных сериях. Равный счёт — тоже результат.",
    ),
    # --- Миксы ---
    Rule(
        "mix_only",
        "mix_only",
        "Только миксы",
        "Душа миксов",
        lambda s: s["tournaments"] == 0 and s["series"] == 0 and s["rounds"] >= 3 and s["mixes"] >= 1,
        lambda s: (
            f"{_pl(s['mixes'], 'микс', 'микса', 'миксов')} и {_pl(s['rounds'], 'раунд', 'раунда', 'раундов')}. "
            "Весь год — только миксы."
        ),
        title_line=lambda s: (
            f"Весь ваш год — это миксы: {_pl(s['mixes'], 'микс', 'микса', 'миксов')}, "
            f"{_pl(s['rounds'], 'раунд', 'раунда', 'раундов')}. Турниры подождут."
        ),
    ),
    Rule(
        "mixes_10",
        "mix_events",
        "Десять миксов",
        "Завсегдатай миксов",
        lambda s: s["mixes"] >= 10,
        lambda s: f"{_pl(s['mixes'], 'микс', 'микса', 'миксов')} за год. Без вас лобби было бы пустее.",
        title_line=lambda s: (
            f"{_pl(s['mixes'], 'микс', 'микса', 'миксов')} за год. Если собирается микс, вы уже в лобби."
        ),
    ),
    Rule(
        "mix_rounds_30",
        "mix_rounds",
        "Марафон миксов",
        None,
        lambda s: s["rounds"] >= 30,
        lambda s: f"{_pl(s['rounds'], 'раунд', 'раунда', 'раундов')} в миксах за год. Настоящий марафон.",
    ),
    Rule(
        "mix_wins_15",
        "mix_wins",
        "Хозяин миксов",
        None,
        lambda s: s["mix_wins"] >= 15,
        lambda s: f"{_wins(s['mix_wins'])} в миксовых раундах.{_of_rounds(s)}",
    ),
    Rule(
        "mix_streak_3",
        "mix_streak",
        "Микс на одном дыхании",
        "Хозяин вечера",
        lambda s: s["mix_streak"] >= 3,
        lambda s: f"{_wins(s['mix_streak'])} подряд в одном миксе.",
        title_line=lambda s: f"{_wins(s['mix_streak'])} подряд в одном миксе. В тот вечер всё шло по вашему сценарию.",
    ),
    Rule(
        "mix_day_3",
        "mix_day",
        "Три микса за день",
        None,
        lambda s: s["mix_day"] >= 3,
        lambda s: f"{_pl(s['mix_day'], 'микс', 'микса', 'миксов')} за один день. «Ещё один» оказался не последним.",
    ),
    Rule(
        "mix_winrate_60",
        "mix_winrate",
        "Командный запал",
        "Командный мотор",
        lambda s: s["rounds"] >= 10 and s["mix_wins"] * 100 >= s["rounds"] * 60,
        lambda s: (
            f"{round(s['mix_win_pct'])}% побед в миксах: {_n(s['mix_wins'])} "
            f"из {_pl(s['rounds'], 'раунда', 'раундов', 'раундов')}."
        ),
        title_line=lambda s: (
            f"В миксах ваша команда выигрывала {round(s['mix_win_pct'])}% раундов. Со случайными союзниками это талант."
        ),
    ),
    Rule(
        "mix_draws_3",
        "mix_draws",
        "Мирный раунд",
        None,
        lambda s: s["mix_draws"] >= 3,
        lambda s: f"{_pl(s['mix_draws'], 'ничья', 'ничьи', 'ничьих')} в миксах. Иногда сильнее всех — обе команды.",
    ),
    Rule(
        "both_formats",
        "formats",
        "Два формата",
        "Игрок двух форматов",
        lambda s: s["series"] >= 5 and s["rounds"] >= 10,
        lambda s: (
            f"{_pl(s['series'], 'турнирная серия', 'турнирные серии', 'турнирных серий')} и "
            f"{_pl(s['rounds'], 'раунд', 'раунда', 'раундов')} в миксах. И там, и там как дома."
        ),
        title_line=lambda s: (
            f"И турниры, и миксы: {_series(s['series'])} и {_pl(s['rounds'], 'раунд', 'раунда', 'раундов')}. "
            "Формат не важен, важна игра."
        ),
    ),
    # --- Люди ---
    Rule(
        "teammates_40",
        "teammates",
        "Знакомые лица",
        "Душа компании",
        lambda s: s["teammates"] >= 40,
        lambda s: f"{_pl(s['teammates'], 'напарник', 'напарника', 'напарников')} за год. Вас знают в лицо.",
        title_line=lambda s: (
            f"В одной команде с вами играли {_pl(s['teammates'], 'напарник', 'напарника', 'напарников')}. "
            "С вами хотят играть."
        ),
    ),
    Rule(
        "opponents_60",
        "opponents",
        "Против всех",
        None,
        lambda s: s["opponents"] >= 60,
        lambda s: f"{_pl(s['opponents'], 'соперник', 'соперника', 'соперников')} за год. Почти все знают ваш ник.",
    ),
    Rule(
        "both_sides_20",
        "both_sides",
        "Знаком с двух сторон",
        "Свой среди чужих",
        lambda s: s["both"] >= 20,
        lambda s: (
            f"С {_pl(s['both'], 'игроком', 'игроками', 'игроками')} вы играли и в одной команде, и друг против друга."
        ),
        title_line=lambda s: (
            f"С {_pl(s['both'], 'игроком', 'игроками', 'игроками')} вы успели и дружить, и соперничать. "
            "Свой в любой команде."
        ),
    ),
    Rule(
        "duo_8",
        "duo",
        "Сыгранный дуэт",
        "Верный напарник",
        lambda s: s["duo"] >= 8,
        lambda s: f"{_pl(s['duo'], 'игра', 'игры', 'игр')} в одной команде с одним и тем же напарником.",
        title_line=lambda s: (
            f"{_pl(s['duo'], 'игра', 'игры', 'игр')} плечом к плечу с одним напарником. Такая связка дорогого стоит."
        ),
    ),
    Rule(
        "rival_6",
        "rival",
        "Любимый соперник",
        None,
        lambda s: s["rival"] >= 6,
        lambda s: f"{_pl(s['rival'], 'встреча', 'встречи', 'встреч')} с одним и тем же соперником. Это уже личное.",
    ),
    # --- Активность ---
    Rule(
        "days_20",
        "activity",
        "Частый гость",
        "Сердце сезона",
        lambda s: s["days"] >= 20,
        lambda s: f"{_pl(s['days'], 'игровой день', 'игровых дня', 'игровых дней')} за год.",
        title_line=lambda s: (
            f"{_pl(s['days'], 'игровой день', 'игровых дня', 'игровых дней')} "
            f"в {_pl(s['months'], 'месяце', 'месяцах', 'месяцах')} из 12. "
            "Если собиралась игра — вы уже были в лобби."
        ),
    ),
    Rule(
        "months_6",
        "months",
        "Полгода в игре",
        None,
        lambda s: s["months"] >= 6,
        lambda s: f"{_pl(s['months'], 'месяц', 'месяца', 'месяцев')} из 12 — с играми. Полгода и больше в строю.",
    ),
    Rule(
        "short_streak",
        "streak",
        "С места в карьер",
        "Быстрый старт",
        lambda s: 2 <= s["series"] <= 5 and s["streak"] >= 2,
        lambda s: f"Всего {_series(s['series'])} за год — и уже {_wins(s['streak'])} подряд.",
        title_line=lambda s: f"{_series(s['series'])} и сразу {_wins(s['streak'])} подряд. Хорошее начало.",
    ),
    # --- Роли и герои ---
    Rule(
        "role_tank",
        "role_tank",
        "Танковая душа",
        "Живая стена",
        lambda s: s["tank_pct"] > 60 and s["seconds"] >= 3600,
        lambda s: f"{_share(s['tank_pct'], 'на танках')} Первым на точку шли вы.",
        title_line=lambda s: f"{_share(s['tank_pct'], 'на танках')} Команда шла за вашим щитом.",
    ),
    Rule(
        "role_damage",
        "role_damage",
        "Чистый урон",
        "Огневая мощь",
        lambda s: s["damage_pct"] > 60 and s["seconds"] >= 3600,
        lambda s: f"{_share(s['damage_pct'], 'на героях урона')} Задача была простой: давить.",
        title_line=lambda s: f"{_share(s['damage_pct'], 'на героях урона')} Соперникам было больно.",
    ),
    Rule(
        "role_support",
        "role_support",
        "Забота о команде",
        "Ангел-хранитель",
        lambda s: s["support_pct"] > 60 and s["seconds"] >= 3600,
        lambda s: f"{_share(s['support_pct'], 'на поддержке')} Команда держалась на вашем лечении.",
        title_line=lambda s: f"{_share(s['support_pct'], 'на поддержке')} Без вас команда не дожила бы до точки.",
    ),
    Rule(
        "role_flex",
        "role_flex",
        "На любой роли",
        "Хамелеон",
        lambda s: (
            s["seconds"] >= 7200
            and s["heroes"] >= 4
            and s["tank_pct"] <= 60
            and s["damage_pct"] <= 60
            and s["support_pct"] <= 60
        ),
        lambda s: f"{_roles(s)}. Команде нужен был кто угодно — им были вы.",
        title_line=lambda s: f"{_roles(s)}. Вы закрывали ту роль, которой не хватало.",
    ),
    Rule(
        "heroes_12",
        "hero_pool",
        "Широкий пул",
        "Коллекционер героев",
        lambda s: s["heroes"] >= 12 and s["seconds"] >= 7200,
        lambda s: f"{_pl(s['heroes'], 'герой', 'героя', 'героев')} с игровым временем. Пул шире, чем у многих.",
        title_line=lambda s: f"{_pl(s['heroes'], 'герой', 'героя', 'героев')} в вашем пуле. Контрпик — это про вас.",
    ),
    Rule(
        "main_70",
        "one_hero",
        "Один герой, одна любовь",
        "Однолюб",
        lambda s: s["main_pct"] >= 70 and s["main_seconds"] >= 3600,
        lambda s: (
            f"{round(s['main_pct'])}% времени — на одном герое, {_hours(s['main_seconds'])}. "
            "Это уже не мейн, это судьба."
        ),
        title_line=lambda s: f"{round(s['main_pct'])}% времени — на одном герое. Однолюб в лучшем смысле слова.",
    ),
    Rule(
        "hours_24",
        "hours",
        "Целые сутки в игре",
        None,
        lambda s: s["seconds"] >= 24 * 3600,
        lambda s: f"{_hours(s['seconds'])} в записанных матчах — больше суток чистой игры.",
    ),
    Rule(
        "arenas_15",
        "arenas",
        "Карты на любой вкус",
        None,
        lambda s: s["arenas"] >= 15,
        lambda s: f"{_pl(s['arenas'], 'карта', 'карты', 'карт')} за год. Ни одна карта вас уже не удивит.",
    ),
    Rule(
        "maps_50",
        "maps",
        "Полсотни карт",
        None,
        lambda s: s["maps"] >= 50,
        lambda s: f"{_pl(s['maps'], 'карта', 'карты', 'карт')} с записанной статистикой. Каждая — в этой истории.",
    ),
    Rule(
        "mvp_1",
        "mvp",
        "Лучший на карте",
        "Звезда матча",
        lambda s: s["mvp"] >= 1,
        lambda s: f"{_times(s['mvp'])} — MVP карты.",
        title_line=lambda s: f"MVP карты — {_times(s['mvp'])}. Когда вы в форме, это видно всем.",
    ),
    # --- Бой ---
    Rule(
        "first_picks_15",
        "first_picks",
        "Первая кровь",
        None,
        lambda s: s["first_picks"] >= 15 and s["feed"] >= 5,
        lambda s: f"{_times(s['first_picks'])} открывали бой первым убийством.",
    ),
    Rule(
        "healing_100k",
        "healing",
        "Сто тысяч лечения",
        "Целитель",
        lambda s: s["healing_dealt"] >= 100000,
        lambda s: f"{_n(s['healing_dealt'])} лечения за год. Аптечки на картах могли отдыхать.",
        title_line=lambda s: f"{_n(s['healing_dealt'])} лечения. Ваша команда вставала на ноги снова и снова.",
    ),
    Rule(
        "blocked_200k",
        "blocked",
        "Стена из блоков",
        "Несокрушимый щит",
        lambda s: s["damage_blocked"] >= 200000,
        lambda s: f"{_n(s['damage_blocked'])} заблокированного урона. Райнхардт просит вернуть щит.",
        title_line=lambda s: f"{_n(s['damage_blocked'])} урона остановил ваш щит. За ним команда была в безопасности.",
    ),
    Rule(
        "damage_1m",
        "hero_damage",
        "Миллион урона",
        "Миллионщик урона",
        lambda s: s["hero_damage_dealt"] >= 1000000,
        lambda s: f"{_n(s['hero_damage_dealt'])} урона по героям за год.",
        title_line=lambda s: f"Больше миллиона урона по героям: {_n(s['hero_damage_dealt'])}. Соперники это запомнили.",
    ),
    Rule(
        "elims_800",
        "eliminations",
        "Охотник за элиминациями",
        None,
        lambda s: s["eliminations"] >= 800,
        lambda s: f"{_pl(s['eliminations'], 'устранение', 'устранения', 'устранений')} за год. Работа выполнена.",
    ),
    Rule(
        "final_blows_400",
        "final_blows",
        "Последнее слово",
        None,
        lambda s: s["final_blows"] >= 400,
        lambda s: (
            f"{_pl(s['final_blows'], 'добивание', 'добивания', 'добиваний')}. Последнее слово часто было за вами."
        ),
    ),
    Rule(
        "solo_80",
        "solo_kills",
        "Дуэлянт",
        None,
        lambda s: s["solo_kills"] >= 80,
        lambda s: (
            f"{_pl(s['solo_kills'], 'убийство', 'убийства', 'убийств')} один на один. В дуэль с вами лучше не вступать."
        ),
    ),
    Rule(
        "multikills_25",
        "multikill",
        "Мультикиллы пачками",
        None,
        lambda s: s["multikills"] >= 25,
        lambda s: (
            f"{_pl(s['multikills'], 'мультикилл', 'мультикилла', 'мультикиллов')} за год"
            + (
                f", лучший — {_pl(s['best_multikill'], 'убийство', 'убийства', 'убийств')} за раз."
                if s["best_multikill"] >= 2
                else "."
            )
        ),
    ),
    Rule(
        "multikill_best_5",
        "multikill",
        "Вся команда соперника",
        None,
        lambda s: s["best_multikill"] >= 5,
        lambda s: (
            f"{_pl(s['best_multikill'], 'убийство', 'убийства', 'убийств')} одним заходом. "
            "Соперники возрождались всей командой."
        ),
    ),
    Rule(
        "objective_150",
        "objective",
        "Король точки",
        None,
        lambda s: s["objective_kills"] >= 150,
        lambda s: (
            f"{_pl(s['objective_kills'], 'убийство', 'убийства', 'убийств')} на цели. Точка была вашей территорией."
        ),
    ),
    Rule(
        "ultimates_250",
        "ultimates",
        "Ультимейт по расписанию",
        None,
        lambda s: s["ultimates_used"] >= 250,
        lambda s: (
            f"{_pl(s['ultimates_used'], 'ультимейт', 'ультимейта', 'ультимейтов')} за год. Зарядили — и сразу в ход."
        ),
    ),
    Rule(
        "barrier_100k",
        "barrier",
        "Щиты трещат",
        None,
        lambda s: s["barrier_damage_dealt"] >= 100000,
        lambda s: f"{_n(s['barrier_damage_dealt'])} урона по барьерам. Щиты соперников не выдерживали.",
    ),
    Rule(
        "environment_3",
        "environment",
        "Ландшафт в союзниках",
        None,
        lambda s: s["environmental_kills"] >= 3,
        lambda s: (
            f"{_pl(s['environmental_kills'], 'соперник отправился', 'соперника отправились', 'соперников отправились')}"
            " за край карты с вашей помощью."
        ),
    ),
    Rule(
        "support_kills_80",
        "support_kills",
        "Охотник на хилов",
        None,
        lambda s: s["support_kills"] >= 80,
        lambda s: (
            f"{_pl(s['support_kills'], 'добивание', 'добивания', 'добиваний')} героев поддержки. "
            "Вражеский тыл не был в безопасности."
        ),
    ),
    Rule(
        "kd_2",
        "kd",
        "Двойной перевес",
        None,
        lambda s: s["eliminations"] >= 300 and s["deaths"] > 0 and s["eliminations"] >= 2 * s["deaths"],
        lambda s: (
            f"{_pl(s['eliminations'], 'устранение', 'устранения', 'устранений')} при "
            f"{_pl(s['deaths'], 'смерти', 'смертях', 'смертях')} — {_d(s['kd'])} на каждую."
        ),
    ),
    Rule(
        "medic_with_teeth",
        "hybrid",
        "Лекарь с зубами",
        None,
        lambda s: s["healing_dealt"] >= 30000 and s["hero_damage_dealt"] >= 300000,
        lambda s: (
            f"{_n(s['healing_dealt'])} лечения и {_n(s['hero_damage_dealt'])} урона по героям. "
            "Лечить и наказывать одновременно."
        ),
    ),
    # --- Совпадения ---
    Rule(
        "gold_and_mvp",
        "coincidence",
        "Золото и MVP",
        None,
        lambda s: s["gold"] >= 1 and s["mvp"] >= 1,
        lambda s: (
            f"{_pl(s['gold'], 'золотая медаль', 'золотые медали', 'золотых медалей')} и "
            f"{_pl(s['mvp'], 'награда', 'награды', 'наград')} MVP карты за один год."
        ),
    ),
    Rule(
        "comeback_and_sweep",
        "coincidence",
        "Камбэк и сухая победа",
        None,
        lambda s: s["comebacks"] >= 1 and s["sweeps"] >= 1,
        lambda s: (
            f"{_pl(s['comebacks'], 'камбэк', 'камбэка', 'камбэков')} и {_wins(s['sweeps'])} всухую. "
            "Умеете и отыграться, и закрыть серию без осечки."
        ),
    ),
)
