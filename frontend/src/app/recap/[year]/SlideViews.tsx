"use client";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { ChevronRight, ExternalLink, Gift, RotateCcw, Trophy } from "lucide-react";
import Link from "next/link";
import { useState, type CSSProperties, type ReactNode } from "react";

import RecapCards from "@/components/recap/RecapCards";
import { useFormatter } from "@/lib/datetime/client";
import { getPlayerSlug } from "@/lib/player";
import type { RecapCommunity, RecapPlayer, RecapStory } from "@/types/recap.types";

import { Collectible, Picture, RoleGlyph } from "./Art";
import Counter from "./Counter";
import RareReveal from "./RareReveal";
import ShareLink from "./ShareLink";
import { copy, countOf, heroTime, roleLabel, stories, word } from "./copy";
import { formatInt, rarityTier } from "./format";
import s from "./recap.module.css";
import {
  COMBAT_LEAD,
  communityArenas,
  communityHeroes,
  rarestAward,
  sortedHeroes,
  type Slide,
  type StatKey
} from "./slides";

function Frame({
  kicker,
  title,
  lead,
  actions,
  children
}: Readonly<{
  kicker?: string;
  title: ReactNode;
  lead?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}>) {
  return (
    <div className={s.scene}>
      <div className={s.copy}>
        {kicker && <p className={s.kicker}>{kicker}</p>}
        <h2 className={s.headline}>{title}</h2>
        {lead && <p className={s.lead}>{lead}</p>}
        {actions}
      </div>
      <div className={s.visual}>{children}</div>
    </div>
  );
}

function Cover({
  kicker,
  name,
  lead,
  onStart,
  children,
  short
}: Readonly<{
  kicker: string;
  name: string;
  lead: ReactNode;
  onStart: () => void;
  children: ReactNode;
  short?: boolean;
}>) {
  return (
    <Frame
      kicker={kicker}
      title={
        <span
          className={s.name}
          style={{ "--chars": Math.max(9, Array.from(name).length) } as CSSProperties}
        >
          {name}
        </span>
      }
      lead={lead}
      actions={
        <>
          {short && <p className={s.muted}>Записей пока немного, поэтому история короткая.</p>}
          <Button variant="ghost" className={s.cta} data-primary onClick={onStart}>
            Открыть историю <ChevronRight aria-hidden />
          </Button>
        </>
      }
    >
      {children}
    </Frame>
  );
}

function Spark() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3l2.2 6.3L21 12l-6.8 2.7L12 21l-2.2-6.3L3 12l6.8-2.7z" />
    </svg>
  );
}

function Facts({
  player,
  showMap
}: Readonly<{ player: RecapPlayer; showMap: (image?: string | null) => void }>) {
  const [index, setIndex] = useState(0);
  const match = player.bestMatch;
  const items = match
    ? [
        ...player.facts,
        {
          name: stories.personal.match,
          value: match.value,
          detail: `${match.metric}. ${match.detail}`,
          map: match.arena
        }
      ]
    : player.facts;
  const item = items[index]!;
  const imageFor = (name?: string) =>
    name ? player.arenas.find((arena) => arena.name === name)?.image : null;
  const image = imageFor(item.map);
  return (
    <Frame
      title={
        <>
          Что <em>запомнилось</em>
        </>
      }
      actions={
        <section className={s.highlight} aria-live="polite">
          {image && (
            <div className={s.mapart} role="img" aria-label={`Карта: ${item.map}`}>
              <Picture src={image} sizes="(max-width:860px) 90vw, 550px" />
            </div>
          )}
          <p className={s.kicker}>{item.name}</p>
          <strong>{item.value}</strong>
          <p className={s.detail}>{item.detail}</p>
          {item.map && !image && <small>Карта: {item.map}</small>}
          {match && index === player.facts.length && (
            <Link className={s.cta} href={`/matches/${match.id}`} prefetch={false}>
              <ExternalLink aria-hidden />
              {copy.openMatch}
            </Link>
          )}
        </section>
      }
    >
      <h3>Выберите факт</h3>
      <ol className={s.picks}>
        {items.map((entry, i) => (
          <li key={entry.name}>
            <Button
              className={s.pick}
              variant="ghost"
              aria-pressed={i === index}
              onClick={() => {
                setIndex(i);
                showMap(imageFor(entry.map));
              }}
            >
              <b>{i + 1}</b>
              <span>{entry.name}</span>
              <strong>{entry.value}</strong>
            </Button>
          </li>
        ))}
      </ol>
    </Frame>
  );
}

function Awards({ story, onRelease }: Readonly<{ story: RecapStory; onRelease: () => void }>) {
  const { awards } = story.player;
  const rare = rarestAward(awards);
  const [opened, setOpened] = useState(false);
  const [index, setIndex] = useState(() => awards.findIndex((a) => a !== rare));
  const award = awards[index];
  const t = stories.personal;
  return (
    <Frame
      title={
        <>
          <em>Номинации</em> года
        </>
      }
      actions={
        award ? (
          <section
            key={award.name}
            className={s.highlight}
            aria-live="polite"
            data-tier={rarityTier(award.rarity)}
            data-unsealed={award === rare || undefined}
          >
            <span className={s.rarity}>
              <Spark />
              {award.rarity}
            </span>
            <strong>{award.name}</strong>
            <p className={s.detail}>{award.detail}</p>
            {award.recipients > 0 && (
              <small>
                {award === rare && !story.playerCount
                  ? t.rareRecipients(award.recipients)
                  : t.awardRecipients(award.recipients, story.playerCount)}
              </small>
            )}
          </section>
        ) : (
          <div className={s.medallion}>
            <Spark />
            <span>{t.rare}</span>
          </div>
        )
      }
    >
      <h3>Чем вы запомнились</h3>
      <ol className={s.picks}>
        {awards.map((entry, i) => {
          const sealed = entry === rare && !opened;
          return (
            <li key={entry.name} data-tier={rarityTier(entry.rarity)}>
              <Button
                className={s.pick}
                variant="ghost"
                aria-pressed={index === i}
                data-sealed={sealed || undefined}
                onClick={() => {
                  setIndex(i);
                  if (sealed) {
                    setOpened(true);
                    onRelease();
                  }
                }}
              >
                {sealed ? (
                  <>
                    <Gift aria-hidden />
                    <span>
                      {t.rare}
                      <small>{copy.rareHint}</small>
                    </span>
                  </>
                ) : (
                  <>
                    <span className={s.gem} />
                    <span>
                      {entry.name}
                      <small>{entry.rarity}</small>
                    </span>
                  </>
                )}
              </Button>
            </li>
          );
        })}
      </ol>
    </Frame>
  );
}

function Ranking({
  items,
  total,
  hero = false
}: Readonly<{
  items: RecapPlayer["heroes"] | RecapPlayer["arenas"];
  total: number;
  hero?: boolean;
}>) {
  const [expanded, setExpanded] = useState(false);
  const remaining = items.length - 6;
  const valueOf = (item: (typeof items)[number]) => ("seconds" in item ? item.seconds : item.count);
  // Bars compare with the leader so the top of a long list reads full; the label keeps the share of the total.
  const peak = Math.max(0, ...items.map(valueOf));
  return (
    <div className={s.ranking}>
      <ol className={s.bars}>
        {(expanded ? items : items.slice(0, 6)).map((item) => {
          const value = valueOf(item);
          const pct = total > 0 ? (100 * value) / total : 0;
          return (
            <li key={item.name}>
              <div className={s.thumb} data-hero={hero || undefined}>
                <Picture src={item.image} sizes="96px" />
              </div>
              <div>
                {item.name}
                <span className={s.barTrack} aria-hidden="true">
                  <span
                    className={s.barFill}
                    style={{ width: `${peak > 0 ? (100 * value) / peak : 0}%` }}
                  />
                </span>
              </div>
              <div>
                {hero ? heroTime(value) : formatInt(value)}
                {(!hero || total > 0) && (
                  <small>
                    {hero ? `${pct < 1 ? "<1" : Math.round(pct)}%` : word(value, "map")}
                  </small>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {remaining > 0 && (
        <Button
          variant="ghost"
          className={s.more}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Свернуть" : `Ещё ${remaining} ${word(remaining, hero ? "hero" : "map")}`}
        </Button>
      )}
    </div>
  );
}

/**
 * One number of the year. `value` drives the counter and the zero check; `text` replaces it when set.
 * `note` is a small line under a big-row tile.
 */
type Stat = { key: string; label: string; value: number; text?: string; note?: string };
type Outcome = { key: "win" | "draw" | "loss"; label: string; value: number };
type StatSection = { label: string; stats: Stat[]; outcomes?: Outcome[]; extra?: ReactNode };

const stat = (key: string, value: number | undefined, label: string, text?: string): Stat => ({
  key,
  value: value ?? 0,
  label,
  text
});

const outcomes = (wins: number, draws: number, losses: number): Outcome[] => [
  { key: "win", label: "Победы", value: wins },
  { key: "draw", label: "Ничьи", value: draws },
  { key: "loss", label: "Поражения", value: Math.max(0, losses) }
];

/** Hours alone once the total is large: "2 918 ч" reads faster than "2 917 ч 31 мин". */
const timeText = (seconds: number) =>
  seconds >= 100 * 3600 ? `${formatInt(Math.round(seconds / 3600))} ч` : heroTime(seconds);

/** "11 333", "16,9", "2": whole numbers once a rate is large, one decimal below that. */
const rateText = (rate: number) =>
  rate >= 100 ? formatInt(rate) : String(Math.round(rate * 10) / 10).replace(".", ",");

const percent = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((100 * part) / whole)}%` : undefined;

function Tiles({ items }: Readonly<{ items: Stat[] }>) {
  return (
    <ul className={s.tiles} data-count={items.length}>
      {items.map((item, i) => (
        <li key={item.key} className={s.tile}>
          {item.text ? (
            <span className={s.tileValue} data-text="">
              {item.text}
            </span>
          ) : (
            <Counter value={item.value} delay={250 + i * 120} className={s.tileValue} />
          )}
          <span className={s.tileLabel}>{item.label}</span>
          {item.note && <span className={s.tileNote}>{item.note}</span>}
        </li>
      ))}
    </ul>
  );
}

function Outcomes({ items }: Readonly<{ items: Outcome[] }>) {
  if (!items.some((o) => o.value > 0)) return null;
  return (
    <>
      <div className={s.stack} aria-hidden="true">
        {items.map(
          (o) => o.value > 0 && <span key={o.key} data-kind={o.key} style={{ flexGrow: o.value }} />
        )}
      </div>
      <ul className={s.legend}>
        {items.map((o) => (
          <li key={o.key} data-kind={o.key}>
            {o.label} <strong>{formatInt(o.value)}</strong>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * "Year in numbers" for a player or a community: the first four non-zero `lead` stats become the big row,
 * every other stat stays in its section, so nothing is shown twice.
 */
function StatSheet({
  title,
  lead,
  sections
}: Readonly<{ title: ReactNode; lead: Stat[]; sections: StatSection[] }>) {
  const top = lead.filter((stat) => stat.value > 0).slice(0, 4);
  const shown = new Set(top.map((stat) => stat.key));
  const rest = sections
    .map((section) => ({
      ...section,
      stats: section.stats.filter((stat) => stat.value > 0 && !shown.has(stat.key))
    }))
    .filter(
      (section) => section.stats.length || section.extra || section.outcomes?.some((o) => o.value)
    );
  return (
    <div className={s.numbers}>
      <h2 className={s.headline}>{title}</h2>
      {top.length > 0 && <Tiles items={top} />}
      {rest.length > 0 && (
        <div className={s.groups} data-count={rest.length}>
          {rest.map((section) => (
            <section key={section.label}>
              <h3>{section.label}</h3>
              {section.stats.length > 0 && (
                <dl>
                  {section.stats.map((stat) => (
                    <div key={stat.key}>
                      <dt>{stat.label}</dt>
                      <dd>{stat.text ?? formatInt(stat.value)}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {section.outcomes && <Outcomes items={section.outcomes} />}
              {section.extra}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function Comparison({
  comparison: c
}: Readonly<{ comparison: NonNullable<RecapPlayer["comparison"]> }>) {
  const format = useFormatter();
  const t = stories.personal;
  const max = Math.max(c.player, c.average);
  return (
    <div className={s.compare}>
      <p>{t.comparison(c.metric, c.role, c.peers)}</p>
      {[
        { key: "you", label: t.comparisonYou, value: c.player },
        { key: "avg", label: t.comparisonAverage, value: c.average }
      ].map((row) => (
        <div className={s.compareRow} key={row.key} data-kind={row.key}>
          <span>{row.label}</span>
          <span className={s.barTrack}>
            <span
              className={s.barFill}
              style={{ width: `${max > 0 ? (row.value / max) * 100 : 0}%` }}
            />
          </span>
          <strong>{format.number(row.value)}</strong>
        </div>
      ))}
    </div>
  );
}

function YearNumbers({ player }: Readonly<{ player: RecapPlayer }>) {
  const { stats } = player;
  const days = stats.days ?? 0;
  const tournaments = stat("tournaments", stats.tournaments, word(stats.tournaments, "tournament"));
  const series = stat("series", stats.series, word(stats.series, "series"));
  const mixes = stat("mixes", stats.mixes, word(stats.mixes, "mix"));
  const rounds = stat("rounds", stats.rounds, `${word(stats.rounds, "round")} в миксах`);
  const active = stat("days", days, word(days, "day"));
  const podiums = stat("podiums", stats.podiums, word(stats.podiums, "podium"));
  return (
    <StatSheet
      title={
        <>
          Год <em>в цифрах</em>
        </>
      }
      lead={[tournaments, series, mixes, active, rounds, podiums]}
      sections={[
        {
          label: "Турниры",
          stats: [
            { ...tournaments, label: "Турниров" },
            { ...series, label: "Серий сыграно" },
            { ...podiums, label: "Подиумов" },
            stat("gold", stats.gold, copy.medalGold),
            stat("silver", stats.silver, copy.medalSilver),
            stat("bronze", stats.bronze, copy.medalBronze),
            stat("top5", stats.top5, "Мест в топ-5")
          ],
          outcomes: outcomes(stats.wins, stats.draws, stats.losses)
        },
        {
          label: "Форма",
          stats: [
            // Keyed by games played, not wins: a winless year still shows its 0%.
            stat("win_pct", stats.series, "Побед в сериях", percent(stats.wins, stats.series)),
            stat("streak", stats.streak, "Побед подряд"),
            stat("sweeps", stats.sweeps, "Побед всухую"),
            stat("comebacks", stats.comebacks, "Камбэков")
          ]
        },
        {
          label: "Миксы",
          stats: [
            { ...mixes, label: "Миксов" },
            { ...rounds, label: "Раундов" },
            stat("mix_pct", stats.rounds, "Побед в раундах", percent(stats.mix_wins, stats.rounds)),
            stat("mix_streak", stats.mix_streak, "Побед подряд")
          ],
          outcomes: outcomes(
            stats.mix_wins,
            stats.mix_draws,
            stats.rounds - stats.mix_wins - stats.mix_draws
          )
        },
        {
          label: "Активность",
          stats: [
            { ...active, label: "Игровых дней" },
            stat("months", stats.months, "Месяцев с играми", `${stats.months ?? 0} из 12`),
            stat("mix_day", (stats.mix_day ?? 0) >= 2 ? stats.mix_day : 0, "Миксов за один день")
          ]
        }
      ]}
    />
  );
}

/** The combat slide: the role's own big numbers with a rate per 10 minutes, then the ledgers and records. */
function CombatNumbers({ player }: Readonly<{ player: RecapPlayer }>) {
  const { stats } = player;
  const t = stories.personal;
  const minutes10 = stats.seconds / 600;
  const value = (key: StatKey) => stats[key] ?? 0;
  const row = (key: StatKey) => stat(key, value(key), t.stat[key] ?? key);
  const deaths = value("deaths");
  const kd = deaths > 0 ? stats.eliminations / deaths : 0;
  const lead = COMBAT_LEAD[player.role].map((key) => ({
    ...stat(key, value(key), t.lead(key, value(key))),
    note: minutes10 > 0 ? t.per10(rateText(value(key) / minutes10)) : undefined
  }));
  return (
    <StatSheet
      title={
        <>
          Год <em>в бою</em>
        </>
      }
      lead={[...lead, stat("kd", kd, t.kd, rateText(kd))]}
      sections={[
        {
          label: "Игра",
          stats: [
            stat("maps", stats.maps, "Карт с логами"),
            stat("seconds", stats.seconds, "На героях", timeText(stats.seconds)),
            stat("heroes", stats.heroes, "Героев"),
            stat("mvp", stats.mvp, "MVP карты")
          ]
        },
        {
          label: "Атака",
          stats: (
            [
              "hero_damage_dealt",
              "eliminations",
              "final_blows",
              "solo_kills",
              "objective_kills",
              "multikills",
              "first_picks"
            ] as const
          ).map(row)
        },
        {
          label: "Команда",
          stats: (
            [
              "healing_dealt",
              "damage_blocked",
              "assists",
              "defensive_assists",
              "ultimates_used",
              "deaths"
            ] as const
          ).map(row)
        },
        {
          label: "Рекорды за карту",
          stats: (
            [
              "best_hero_damage_dealt",
              "best_healing_dealt",
              "best_damage_blocked",
              "best_eliminations",
              "best_final_blows",
              "best_multikill"
            ] as const
          ).map(row)
        },
        {
          label: t.comparisonTitle,
          stats: [],
          extra: player.comparison && <Comparison comparison={player.comparison} />
        }
      ]}
    />
  );
}

function CommunityNumbers({ community: c }: Readonly<{ community: RecapCommunity }>) {
  const seconds = c.seconds ?? 0;
  const players = stat("players", c.players, word(c.players, "player"));
  const tournaments = stat("tournaments", c.tournaments, word(c.tournaments, "tournament"));
  const series = stat("series", c.series, word(c.series ?? 0, "series"));
  const time = stat("seconds", seconds, "на героях", timeText(seconds));
  const mixes = stat("mixes", c.mixes, word(c.mixes, "mix"));
  const rounds = stat("rounds", c.rounds, "Раундов");
  const maps = stat("maps", c.maps, `${word(c.maps, "map")} с логами`);
  const combat = c.combat ?? {};
  return (
    <StatSheet
      title={
        <>
          Год <em>в цифрах</em>
        </>
      }
      lead={[players, tournaments, series, time, mixes, maps]}
      sections={[
        {
          label: "Турниры",
          stats: [
            { ...tournaments, label: "Турниров" },
            { ...series, label: "Серий сыграно" }
          ]
        },
        { label: "Миксы", stats: [{ ...mixes, label: "Миксов" }, rounds] },
        {
          label: "Игра",
          stats: [
            { ...maps, label: "Карт с логами" },
            { ...time, label: "На героях" },
            stat("heroes", c.heroes, "Героев сыграно"),
            stat("mvp", c.mvp, "MVP карты")
          ]
        },
        {
          label: "В бою",
          stats: (
            [
              "hero_damage_dealt",
              "healing_dealt",
              "damage_blocked",
              "eliminations",
              "deaths",
              "ultimates_used"
            ] as const
          ).map((key) => stat(key, combat[key], stories.personal.stat[key] ?? key))
        }
      ]}
    />
  );
}

export type FinaleProps = {
  /** `null` while the recap is a superuser preview: nothing is shareable yet. */
  sharePath: string | null;
  canPublish: boolean;
  /** Offers "community" from the personal finale and "mine" from the community one; `null` hides it. */
  switchTo: { label: string; run: () => void } | null;
  onReplay: () => void;
};

type PersonalProps = {
  story: RecapStory;
  onSharesChange: (shares: RecapStory["shares"]) => void;
  slide: Slide;
  finale: FinaleProps;
  onRelease: () => void;
  onStart: () => void;
  showMap: (image?: string | null) => void;
  short: boolean;
};

export function PersonalSlide({
  story,
  slide,
  finale,
  onRelease,
  onStart,
  onSharesChange,
  showMap,
  short
}: Readonly<PersonalProps>) {
  const { player } = story;
  const { stats, partner, rival } = player;
  const t = stories.personal;
  switch (slide.kind) {
    case "intro":
      return (
        <Cover
          short={short}
          kicker={t.introKicker(story.year)}
          name={player.name}
          onStart={onStart}
          lead={
            <>
              Титул года: <strong>{player.title.name}</strong>
            </>
          }
        >
          <Collectible
            name={player.name}
            subtitle={player.title.name}
            hero={sortedHeroes(player.heroes).find((h) => h.image)?.image}
            role={roleLabel[player.role]}
          />
        </Cover>
      );
    case "title":
      return (
        <Frame
          kicker={t.title}
          title={<em>{player.title.name}</em>}
          lead={player.title.detail}
          actions={<p className={s.muted}>{t.roleNote[player.role]}</p>}
        >
          <div className={s.medallion} aria-hidden="true">
            <Spark />
            <span>Титул</span>
          </div>
        </Frame>
      );
    case "fact":
      return <Facts player={player} showMap={showMap} />;
    case "awards":
      return <Awards story={story} onRelease={onRelease} />;
    case "hero": {
      const heroes = sortedHeroes(player.heroes);
      const top = heroes[0]!;
      const total = heroes.reduce((sum, item) => sum + item.seconds, 0);
      return (
        <Frame
          kicker={roleLabel[player.role]}
          title={
            <>
              Герои <em>года</em>
            </>
          }
          lead={
            <>
              Больше всего времени: <strong>{top.name}</strong> — {heroTime(top.seconds)}
              {total > 0 &&
                `, ${Math.round((100 * top.seconds) / total)}% от всех записанных часов`}
              .
            </>
          }
          actions={<p className={s.muted}>{t.roleNote[player.role]}</p>}
        >
          <Ranking hero items={heroes} total={total} />
        </Frame>
      );
    }
    case "arena": {
      const arenas = [...player.arenas].sort((a, b) => b.count - a.count);
      const top = arenas[0],
        best = player.bestArena;
      return (
        <Frame
          title={
            <>
              Карты <em>года</em>
            </>
          }
          lead={
            top && (
              <>
                Больше всего карт — на <strong>{top.name}</strong>: {formatInt(top.count)}{" "}
                {word(top.count, "map")}.
              </>
            )
          }
          actions={
            best && <p className={s.muted}>{t.arenaBest(best.name, best.wins, best.played)}</p>
          }
        >
          {top ? (
            <Ranking items={arenas} total={top.count} />
          ) : (
            <RoleGlyph role={player.role} className={s.emblem} />
          )}
        </Frame>
      );
    }
    case "numbers":
      return <YearNumbers player={player} />;
    case "combat":
      return <CombatNumbers player={player} />;
    case "people":
      return (
        <Frame
          title={
            <>
              Не <em>в одиночку</em>
            </>
          }
          lead={t.peopleLead(stats.teammates, stats.opponents)}
        >
          {partner || rival ? (
            <div className={s.persons}>
              {partner && (
                <Person
                  kind="partner"
                  label={t.partner}
                  name={partner.name}
                  line={t.partnerLine(partner.count, partner.wins)}
                  share={partner.count > 0 ? partner.wins / partner.count : 0}
                  href={`/users/${getPlayerSlug(partner.name)}`}
                />
              )}
              {rival && (
                <Person
                  kind="rival"
                  label={t.rival}
                  name={rival.name}
                  line={t.rivalLine(rival.count, rival.wins)}
                  share={rival.count > 0 ? rival.wins / rival.count : 0}
                />
              )}
            </div>
          ) : (
            <dl className={s.people}>
              {stats.teammates > 0 && (
                <div>
                  <dt>Напарников</dt>
                  <dd>{formatInt(stats.teammates)}</dd>
                </div>
              )}
              {stats.opponents > 0 && (
                <div>
                  <dt>Соперников</dt>
                  <dd>{formatInt(stats.opponents)}</dd>
                </div>
              )}
            </dl>
          )}
        </Frame>
      );
    case "finale":
      return (
        <RecapCards story={story} canPublish={finale.canPublish} onSharesChange={onSharesChange}>
          <FinaleActions finale={finale} />
          {finale.sharePath ? (
            <details className={s.communityShare}>
              <summary>{copy.shareTitle}</summary>
              <ShareLink
                path={finale.sharePath}
                title={`${copy.brand} ${story.year}: ${story.scope.name}`}
              />
            </details>
          ) : (
            <p className={s.muted}>{copy.sharePreview}</p>
          )}
        </RecapCards>
      );
    default:
      return null;
  }
}

/** A partner or rival of the year: initial, name, the head-to-head line and a win bar. */
function Person({
  kind,
  label,
  name,
  line,
  share,
  href
}: Readonly<{
  kind: "partner" | "rival";
  label: string;
  name: string;
  line: string;
  share: number;
  href?: string;
}>) {
  return (
    <article className={s.person} data-kind={kind}>
      <small>{label}</small>
      <div className={s.personHead}>
        <span className={s.avatar} aria-hidden="true">
          {Array.from(name)[0]?.toUpperCase()}
        </span>
        <strong>{name}</strong>
      </div>
      <p>{line}</p>
      <span className={s.barTrack} aria-hidden="true">
        <span className={s.barFill} style={{ width: `${Math.round(share * 100)}%` }} />
      </span>
      {href && (
        <Link className={s.personLink} prefetch={false} href={href}>
          {copy.openProfile}
          <ChevronRight aria-hidden="true" />
        </Link>
      )}
    </article>
  );
}

function FinaleActions({ finale }: Readonly<{ finale: FinaleProps }>) {
  return (
    <div className={s.actions} data-nav-ignore>
      {finale.switchTo ? (
        <Button variant="ghost" className={s.cta} onClick={finale.switchTo.run}>
          {finale.switchTo.label}
        </Button>
      ) : null}
      <Button variant="ghost" className={s.cta} onClick={finale.onReplay}>
        <RotateCcw aria-hidden="true" />
        {copy.replay}
      </Button>
    </div>
  );
}

export function CommunitySlide({
  community,
  slide,
  year,
  scopeName,
  onStart,
  finale,
  onRelease
}: Readonly<{
  community: RecapCommunity;
  slide: Slide;
  year: number;
  scopeName: string;
  onStart: () => void;
  finale: FinaleProps;
  onRelease: () => void;
}>) {
  const t = stories.community;

  switch (slide.kind) {
    case "c-intro":
      return (
        <Cover kicker={t.introKicker(year)} name={scopeName} lead={t.introLead} onStart={onStart}>
          <Collectible
            name={scopeName}
            subtitle={`${copy.brand} · ${year}`}
            hero={communityHeroes(community).find((h) => h.image)?.image}
          />
        </Cover>
      );
    case "c-numbers":
      return <CommunityNumbers community={community} />;

    case "c-hero": {
      const heroes = communityHeroes(community);
      // A snapshot from before the rankings has the leader alone: no total, so no shares and no hero count.
      const ranked = community.topHeroes !== undefined;
      const total = ranked ? (community.seconds ?? 0) : 0;
      const top = community.hero;
      return (
        <Frame
          kicker={ranked ? t.heroKicker(heroes.length) : undefined}
          title={
            <>
              Герои <em>года</em>
            </>
          }
          lead={
            top && (
              <>
                Больше всего времени: <strong>{top.name}</strong> — {heroTime(top.seconds)}
                {total > 0 && `, ${Math.round((100 * top.seconds) / total)}% всех часов сообщества`}
                .
              </>
            )
          }
        >
          <Ranking hero items={heroes} total={total} />
        </Frame>
      );
    }

    case "c-arena": {
      const arenas = communityArenas(community);
      const top = community.arena;
      return (
        <Frame
          kicker={community.topArenas ? t.arenaKicker(arenas.length) : undefined}
          title={
            <>
              Карты <em>года</em>
            </>
          }
          lead={
            top && (
              <>
                Чаще всего играли на <strong>{top.name}</strong>: {countOf(top.count, "map")}.
              </>
            )
          }
        >
          <Ranking items={arenas} total={arenas[0]?.count ?? 0} />
        </Frame>
      );
    }

    case "c-records":
      return (
        <Frame
          title={
            <>
              Рекорды <em>года</em>
            </>
          }
          lead={t.recordsLead}
        >
          <ul className={s.records} data-count={community.records.length}>
            {community.records.map((record) => (
              <li key={`${record.name}-${record.player}`}>
                <small>{record.name}</small>
                <strong>{record.value}</strong>
                <span>{record.player}</span>
              </li>
            ))}
          </ul>
        </Frame>
      );

    case "c-final": {
      const final = community.final;
      if (!final) return null;
      const [home = 0, away = 0] = final.score.split(":").map(Number);
      const side = (won: boolean, name: string) => (
        <span className={s.side} data-winner={won || undefined}>
          {won && <Trophy aria-hidden="true" />}
          {name}
        </span>
      );
      return (
        <Frame kicker={t.finalLead} title={t.final} lead={final.name}>
          <div className={s.scoreboard}>
            {side(home > away, final.home)}
            <strong>{final.score}</strong>
            {side(away > home, final.away)}
          </div>
          <Link className={s.cta} href={`/encounters/${final.id}`} prefetch={false}>
            <ExternalLink aria-hidden="true" />
            {copy.openFinal}
          </Link>
        </Frame>
      );
    }

    case "c-rare": {
      const award = rarestAward(community.rare);
      if (!award) return null;
      const others = community.rare.filter((a) => a !== award).slice(0, 3);
      return (
        <Frame title={t.rare}>
          <div>
            <RareReveal
              award={{
                name: award.name,
                rarity: award.rarity,
                caption: t.rareRecipients(award.recipients)
              }}
              onOpened={onRelease}
            />
          </div>
          {others.length > 0 ? (
            <ul className={s.chips}>
              {others.map((a) => (
                <li key={a.name} data-tier={rarityTier(a.rarity)}>
                  {a.name} <strong>{formatInt(a.recipients)}</strong>
                </li>
              ))}
            </ul>
          ) : null}
        </Frame>
      );
    }

    case "c-finale":
      return (
        <Frame
          title={t.finale}
          lead={finale.sharePath ? t.finaleLead : copy.sharePreview}
          actions={
            <>
              {finale.sharePath && (
                <ShareLink path={finale.sharePath} title={`${copy.brand} ${year}: ${scopeName}`} />
              )}
              <FinaleActions finale={finale} />
            </>
          }
        >
          <Collectible
            name={scopeName}
            subtitle={`${copy.brand} · ${year}`}
            hero={communityHeroes(community).find((h) => h.image)?.image}
          />
        </Frame>
      );

    default:
      return null;
  }
}
