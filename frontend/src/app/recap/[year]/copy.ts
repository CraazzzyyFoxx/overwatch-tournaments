/**
 * Strings of the annual recap, in Russian (the site's default locale). The recap is its own standalone surface with
 * no zone message bundle, so its copy lives next to it instead of in the shared message tree.
 */
import { counted, formatInt, plural, splitDuration } from "./format";

export const copy = {
  brand: "Итоги года",
  back: "На сайт",
  menu: "Настройки итогов",
  menuTitle: "Что показать",
  close: "Закрыть",
  play: "Автопоказ",
  pause: "Остановить показ",
  prev: "Назад",
  next: "Далее",
  replay: "Смотреть сначала",
  progress: (index: number, total: number) => `Слайд ${index} из ${total}`,
  year: "Год",
  scope: "Охват",
  whose: "Чьи итоги",
  mine: "Мои",
  community: "Сообщество",
  preview: "Предпросмотр",
  previewNote: "Предпросмотр: итоги видны только администраторам.",
  viewingOther: "Просмотр чужих итогов: поделиться ими нельзя.",
  asOf: (date: string) => (date ? `Данные на ${date}` : ""),
  viewingTag: "Предпросмотр игрока",
  loading: "Собираем итоги…",
  retry: "Повторить",
  login: "Войти",
  loginToSee: "Войти, чтобы увидеть свои итоги",
  loginTitle: "Войдите, чтобы увидеть свои итоги",
  loginText: "Личные итоги видны только вам. После входа вы вернётесь на эту страницу.",
  seeCommunity: "Итоги сообщества",
  seeMine: "Мои итоги",
  noPersonalTitle: "Личных итогов за этот год нет",
  noPersonalText:
    "У вашего аккаунта нет сыгранных турниров или миксов за этот год. Итоги сообщества открыты для всех.",
  noPersonalScope: "В этом охвате у вас нет личных итогов.",
  forbiddenTitle: "Эти итоги вам недоступны",
  forbiddenText: "У аккаунта нет доступа к этому просмотру.",
  absentTitle: (year: number) => `Итогов за ${year} год нет`,
  absentText: "Итоги появляются после открытия сезона и остаются доступными в следующие годы.",
  absentScope: "В этом охвате итогов нет",
  openLatest: (year: number) => `Открыть итоги ${year}`,
  errorTitle: "Не удалось загрузить итоги",
  errorText: "Проверьте соединение и попробуйте ещё раз.",
  shareTitle: "Ссылка на итоги сообщества",
  shareText: "Ссылка открыта всем, входить не нужно. В Discord она развернётся в карточку.",
  shareCopy: "Скопировать ссылку",
  shareCopied: "Ссылка скопирована",
  shareManual: "Выделите ссылку и скопируйте её вручную",
  shareSend: "Поделиться",
  sharePreview: "Поделиться можно после открытия итогов.",
  rareHint: "Нажмите, чтобы открыть награду",
  openMatch: "Открыть матч",
  openFinal: "Открыть финал",
  openProfile: "Профиль",
  final: "Финал",
  medalGold: "Золото",
  medalSilver: "Серебро",
  medalBronze: "Бронза"
} as const;

export const roleLabel: Record<string, string> = {
  tank: "Танк",
  damage: "Урон",
  support: "Поддержка",
  flex: "Универсал",
  none: "Без боевых логов"
};

const FORMS = {
  tournament: ["турнир", "турнира", "турниров"],
  mix: ["микс", "микса", "миксов"],
  series: ["серия", "серии", "серий"],
  map: ["карта", "карты", "карт"],
  round: ["раунд", "раунда", "раундов"],
  win: ["победа", "победы", "побед"],
  player: ["игрок", "игрока", "игроков"],
  game: ["игра", "игры", "игр"],
  teammate: ["напарник", "напарника", "напарников"],
  opponent: ["соперник", "соперника", "соперников"],
  hero: ["герой", "героя", "героев"],
  hour: ["час", "часа", "часов"],
  minute: ["минута", "минуты", "минут"],
  time: ["раз", "раза", "раз"],
  elimination: ["устранение", "устранения", "устранений"],
  soloKill: ["соло-убийство", "соло-убийства", "соло-убийств"],
  defensiveAssist: ["защитный ассист", "защитных ассиста", "защитных ассистов"],
  day: ["игровой день", "игровых дня", "игровых дней"],
  podium: ["подиум", "подиума", "подиумов"]
} as const;

export type FormKey = keyof typeof FORMS;
export const word = (n: number, key: FormKey) => plural(n, FORMS[key]);
export const countOf = (n: number, key: FormKey) => counted(n, FORMS[key]);

export const heroTime = (seconds: number) => {
  const { hours, minutes } = splitDuration(seconds);
  if (hours === 0) return minutes === 0 ? `${Math.round(seconds)} с` : `${minutes} мин`;
  return minutes === 0 ? `${hours} ч` : `${hours} ч ${minutes} мин`;
};

export const stories = {
  personal: {
    introKicker: (year: number) => `Год в Overwatch · ${year}`,
    roleNote: {
      support: "Больше 60% времени на героях поддержки.",
      tank: "Больше 60% времени на танках.",
      damage: "Больше 60% времени на героях урона.",
      flex: "Ни одна роль не заняла больше 60% игрового времени.",
      none: "Боевых логов нет. Итоги собраны по результатам и составам команд."
    },
    arenaBest: (name: string, wins: number, played: number) =>
      `Лучше всего у вас получалось на карте «${name}»: ${formatInt(wins)} из ${formatInt(played)}.`,
    /** Ledger rows of the combat slide, one label per statistic. */
    stat: {
      hero_damage_dealt: "Урон героям",
      healing_dealt: "Лечение",
      damage_blocked: "Заблокированный урон",
      eliminations: "Устранения",
      final_blows: "Добивания",
      solo_kills: "Соло-убийства",
      objective_kills: "Убийства у цели",
      multikills: "Мультикиллы",
      first_picks: "Первые убийства",
      deaths: "Смерти",
      assists: "Ассисты",
      defensive_assists: "Защитные ассисты",
      ultimates_used: "Ультимейты",
      best_eliminations: "Устранения",
      best_final_blows: "Добивания",
      best_hero_damage_dealt: "Урон героям",
      best_damage_blocked: "Заблокированный урон",
      best_healing_dealt: "Лечение",
      best_multikill: "Мультикилл"
    } as Record<string, string>,
    /** Big-row label of the combat slide: lower case, it follows the number. */
    lead: (key: string, n: number) =>
      (
        ({
          hero_damage_dealt: "урона героям",
          healing_dealt: "лечения",
          damage_blocked: "урона заблокировано",
          eliminations: word(n, "elimination"),
          solo_kills: word(n, "soloKill"),
          defensive_assists: word(n, "defensiveAssist")
        }) as Record<string, string>
      )[key] ?? "",
    kd: "устранений на смерть",
    per10: (value: string) => `${value} за 10 минут`,
    comparison: (metric: string, role: string, peers: number) =>
      `${metric} за 10 минут. В группе «${role}» без вас: ${countOf(peers, "player")}.`,
    comparisonTitle: "Сравнение по роли",
    comparisonYou: "Вы",
    comparisonAverage: "Среднее",
    title: "Главный титул",
    awardRecipients: (n: number, total?: number) =>
      total
        ? `Редкость: ${formatInt(n)} из ${formatInt(total)} игроков выполнили условие. Считаем до отбора номинаций.`
        : `Получили: ${formatInt(n)}`,
    rare: "Редкая находка",
    rareRecipients: (n: number) =>
      n <= 1 ? "Эту награду получили только вы." : `Эту награду получили ${countOf(n, "player")}.`,
    peopleLead: (teammates: number, opponents: number) => {
      const parts = [
        teammates > 0 && `${countOf(teammates, "teammate")} в одной команде`,
        opponents > 0 && `${countOf(opponents, "opponent")} по другую сторону`
      ].filter(Boolean);
      return parts.length ? `За год: ${parts.join(", ")}.` : undefined;
    },
    partner: "Напарник года",
    partnerLine: (count: number, wins: number) =>
      `${countOf(count, "game")} вместе · ${countOf(wins, "win")}` +
      (count > 0 ? ` · ${Math.round((100 * wins) / count)}%` : ""),
    rival: "Главный соперник",
    rivalLine: (count: number, wins: number) =>
      `${countOf(count, "game")} друг против друга · вы выиграли ${formatInt(wins)}`,
    match: "Матч года"
  },
  community: {
    introKicker: (year: number) => `Итоги ${year}`,
    introLead: "Год сообщества в турнирах и миксах.",
    heroKicker: (n: number) => `${countOf(n, "hero")} в матчах сообщества`,
    arenaKicker: (n: number) => `${countOf(n, "map")} в ротации`,
    recordsLead: "Лучшие показатели за одну карту и за один турнир.",
    final: "Самый напряжённый финал",
    finalLead: "Финал с минимальным отрывом",
    rare: "Редкие награды",
    rareRecipients: (n: number) =>
      n <= 1 ? "Получил один игрок." : `Получили ${countOf(n, "player")}.`,
    finale: "Поделитесь итогами",
    finaleLead: "Ссылка на итоги сообщества открыта для всех."
  }
} as const;
