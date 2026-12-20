import type {
  RecapCatalog,
  RecapCommunity,
  RecapCommunityStory,
  RecapPlayer,
  RecapStats,
  RecapStory
} from "@/types/recap.types";

const STAT_KEYS = [
  "tournaments",
  "podiums",
  "gold",
  "silver",
  "bronze",
  "series",
  "wins",
  "draws",
  "losses",
  "mixes",
  "rounds",
  "mix_wins",
  "mix_draws",
  "maps",
  "seconds",
  "teammates",
  "opponents",
  "heroes",
  "mvp",
  "hero_damage_dealt",
  "final_blows",
  "eliminations",
  "healing_dealt",
  "damage_blocked",
  "defensive_assists"
] as const;

export const stats = (overrides: Partial<RecapStats> = {}): RecapStats =>
  ({ ...Object.fromEntries(STAT_KEYS.map((key) => [key, 0])), ...overrides }) as RecapStats;

export const player = (overrides: Partial<RecapPlayer> = {}): RecapPlayer => ({
  id: "1",
  name: "Тестовый Игрок",
  role: "support",
  title: { name: "Опора команды", detail: "Лечил больше всех" },
  awards: [],
  facts: [],
  heroes: [],
  arenas: [],
  stats: stats(),
  partner: null,
  rival: null,
  bestMatch: null,
  bestArena: null,
  comparison: null,
  ...overrides
});

export const story = (overrides: Partial<RecapPlayer> = {}): RecapStory => ({
  year: 2026,
  asOf: "2026-12-13",
  phase: "open",
  scope: { id: "all", name: "Все сообщества" },
  player: player(overrides),
  shares: {}
});

export const richPlayer = (): Partial<RecapPlayer> => ({
  stats: stats({
    tournaments: 3,
    series: 10,
    wins: 6,
    draws: 1,
    losses: 3,
    gold: 1,
    seconds: 7300,
    maps: 24,
    rounds: 40
  }),
  heroes: [
    { name: "Ана", seconds: 3600, image: null },
    { name: "Мерси", seconds: 7200, image: null }
  ],
  awards: [
    { name: "Золотой щит", detail: "Первое место", recipients: 3, rarity: "Легендарная" },
    { name: "Участник", detail: "Был здесь", recipients: 90, rarity: "Обычная" }
  ],
  partner: { id: "2", name: "Напарник", count: 12, wins: 8 },
  facts: [
    { name: "Серия", value: "5 побед", detail: "Подряд" },
    { name: "Ночь", value: "3 часа", detail: "Без перерыва" },
    { name: "Карта", value: "Ирис", detail: "Любимая" },
    { name: "Соперник", value: "4", detail: "Встречи в финале" }
  ]
});

export const catalog = (overrides: Partial<RecapCatalog> = {}): RecapCatalog => ({
  years: [
    {
      year: 2026,
      asOf: "2026-12-13",
      phase: "open",
      personal: true,
      scopes: [
        { id: "all", name: "Все сообщества", personal: true },
        { id: "1", name: "Anak", personal: false }
      ]
    }
  ],
  authenticated: true,
  admin: false,
  ...overrides
});

export const community = (overrides: Partial<RecapCommunity> = {}): RecapCommunity => ({
  players: 120,
  tournaments: 9,
  mixes: 14,
  maps: 300,
  hero: { name: "Лусио", seconds: 360000, image: null },
  arena: { name: "Ирис", count: 41, image: null },
  records: [{ name: "Больше всего лечения", player: "Хиллер", value: "123 456" }],
  final: { id: "77", name: "Гранд-финал", score: "3:2", home: "Север", away: "Юг" },
  rare: [{ name: "Бессмертный", recipients: 2, rarity: "Мифическая" }],
  ...overrides
});

export const communityStory = (overrides: Partial<RecapCommunity> = {}): RecapCommunityStory => ({
  year: 2026,
  asOf: "2026-12-13",
  phase: "open",
  scope: { id: "all", name: "Все сообщества" },
  community: community(overrides)
});
