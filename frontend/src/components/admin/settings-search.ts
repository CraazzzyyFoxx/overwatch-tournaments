import type { SettingsTab } from "@/stores/account-settings-modal.store";
import {
  allowedSettingsSection,
  allowedTab,
  type SettingsSection,
  type TabAccess
} from "@/app/admin/tournaments/[id]/tab-guards";
import { FLOW_NODE_PARAM } from "@/hooks/useFlowNodeParam";
import type { AppPermission } from "@/hooks/usePermissions";
import type { SettingAnchor } from "@/lib/reveal-setting";
import { nodesOfKind, registrationNodeConfig } from "@/lib/tournament/flow-nodes";
import type { TournamentFlowNode } from "@/types/flow.types";
import type { Tournament } from "@/types/tournament.types";

interface SettingEntry extends Partial<Pick<SettingAnchor, "group" | "row">> {
  /** Message key of the row's own label, from the root: the palette and the page cannot name it differently. */
  label: string;
  /** Search words in Russian and English, whatever language the page is in. */
  words: string;
}

export interface TournamentSettingEntry extends SettingEntry {
  section: SettingsSection;
  /** The row edits a registration node: any one, or one where captains register whole teams. */
  node?: "any" | "team";
  /** A grant the row needs besides its section's. */
  permission?: AppPermission;
}

export interface AccountSettingEntry extends SettingEntry {
  tab: SettingsTab;
  /** An `account.*` capability an administrator can deny. */
  capability?: string;
  /** The server deletes no superuser, so one is not offered to. */
  notSuperuser?: true;
}

/**
 * The settings rows the admin command palette finds. `group` and `row` are the ids the page gives its `SettingGroup`
 * and `SettingRow`; without a `group` the entry only opens its section. So does a card whose presence depends on data
 * the palette does not hold: the map cards of Maps and bans, and Discord match logs.
 */
export const TOURNAMENT_SETTINGS: readonly TournamentSettingEntry[] = [
  { section: "general", group: "details", row: "settings-name", label: "adminTournament.general.name", words: "название имя турнира name title" },
  { section: "general", group: "details", row: "settings-slug", label: "adminTournament.general.slug", words: "адрес ссылка слаг url slug address" },
  { section: "general", group: "details", row: "settings-description", label: "adminTournament.general.descriptionLabel", words: "описание о турнире description about" },
  { section: "general", group: "format", row: "settings-division-grid-version", label: "adminTournament.general.divisionGrid", words: "шкала дивизионы сетка рангов division grid ranks" },
  { section: "general", group: "results", row: "settings-is-finished", label: "adminTournament.scoring.finished", words: "завершить закончить итоги finish complete" },
  { section: "general", group: "results", row: "settings-logs-official", label: "adminTournament.scoring.logsOfficial", words: "логи результаты официальные match logs official results" },
  { section: "general", group: "images", row: "settings-cover", label: "adminTournament.general.cover", words: "обложка баннер картинка оформление cover banner image branding" },
  { section: "general", group: "images", row: "settings-logo", label: "adminTournament.general.logo", words: "логотип эмблема картинка logo image" },
  { section: "rules", group: "document", label: "adminTournament.rules.label", words: "правила регламент rules regulations" },
  { section: "prizes", group: "prize-pool", row: "settings-prize-amount", label: "adminTournament.prizes.total", words: "призовой фонд деньги награда prize pool money total" },
  { section: "prizes", group: "prize-pool", row: "settings-prize-split", label: "adminTournament.prizes.split", words: "призы за места распределение prizes by place split" },
  { section: "prizes", group: "sponsors", label: "adminTournament.sponsors.title", words: "спонсоры партнёры sponsors partners" },
  { section: "schedule", group: "dates", row: "settings-date-range", label: "adminTournament.schedule.duration", words: "даты начало конец dates start end" },
  { section: "schedule", group: "automation", row: "settings-auto-transitions", label: "adminTournament.schedule.automatic", words: "автоматика фазы сами automatic phases automation" },
  { section: "schedule", group: "phases", label: "adminTournament.schedule.title", words: "расписание фаз время регистрации чек-ина schedule phases registration time" },
  { section: "roster", group: "format", label: "common.roleOntology.formatTitle", words: "состав размер команды роли слоты team size roster roles format" },
  { section: "roster", group: "bench", row: "settings-max-substitutes", label: "registrationFormAdmin.page.team.maxSubstitutes", words: "запасные замены скамейка substitutes bench", node: "team" },
  { section: "registration", group: "status", row: "settings-auto-approve", label: "registrationFormAdmin.status.autoApproveLabel", words: "автоматически одобрять заявки auto approve registrations", node: "any" },
  { section: "registration", group: "status", row: "settings-allow-late", label: "registrationFormAdmin.status.late", words: "поздняя регистрация опоздавшие резерв late registration reserve", node: "any" },
  { section: "registration", group: "status", row: "settings-check-in", label: "registrationFormAdmin.status.checkInLabel", words: "чек-ин подтверждение участия check-in confirm", node: "any" },
  { section: "registration", group: "intake", row: "settings-intake", label: "registrationFormAdmin.page.intake.label", words: "игроки или команды тип заявок solo team entry type", node: "any" },
  { section: "registration", group: "capacity", row: "settings-max-participants", label: "registrationFormAdmin.page.display.maxParticipants", words: "лимит число участников мест capacity limit participants", node: "any" },
  { section: "registration", group: "display", row: "settings-hide-registrations", label: "registrationFormAdmin.page.display.hideRegistrations", words: "скрыть участников список hide participants list" },
  { section: "registration", group: "display", row: "settings-show-ranks", label: "registrationFormAdmin.page.display.showRanks", words: "показывать ранги игроков show player ranks" },
  { section: "registration", label: "registrationFormAdmin.page.questionnaire.title", words: "форма заявки анкета вопросы поля registration form questions fields" },
  { section: "admission", group: "admission", row: "settings-open-profile", label: "registrationFormAdmin.page.admission.requireOpenProfile", words: "открытый профиль допуск open profile admission", node: "any" },
  { section: "admission", group: "subscription", row: "settings-subscription", label: "registrationFormAdmin.page.subscription.require", words: "подписка бусти твич subscription boosty twitch", node: "any" },
  { section: "admission", group: "team", row: "settings-rank-min", label: "registrationFormAdmin.page.team.rankMin", words: "минимальный ранг команды minimum team rank", node: "team" },
  { section: "admission", group: "team", row: "settings-rank-max", label: "registrationFormAdmin.page.team.rankMax", words: "максимальный ранг команды maximum team rank", node: "team" },
  { section: "admission", group: "team", row: "settings-rank-spread", label: "registrationFormAdmin.page.team.rankSpread", words: "разброс рангов разница rank spread difference", node: "team" },
  { section: "admission", group: "team", row: "settings-unique-identity", label: "registrationFormAdmin.page.team.uniqueIdentity", words: "уникальный дискорд повтор аккаунта unique discord duplicate", node: "team" },
  { section: "admission", group: "team", row: "settings-discord-guild", label: "registrationFormAdmin.page.team.requireDiscordGuild", words: "быть на сервере дискорд discord server membership", node: "team" },
  { section: "pre-game", label: "adminTournament.settings.sections.preGame", words: "карты пики баны карт выбор карт раундов список map picks bans veto rounds pool" },
  { section: "pre-game", group: "bans", label: "pickBan.admin.heroes.title", words: "баны героев персонажей hero bans" },
  { section: "report-form", group: "standard-fields", label: "adminTournament.settings.sections.reportForm", words: "отчёт капитана форма результата captain report form result" },
  { section: "links", group: "pov-streams", row: "settings-pov-stream-delay", label: "adminTournament.povStreams.delay", words: "задержка стрима трансляции stream delay pov" },
  { section: "links", group: "cast", row: "settings-cast-style", label: "cast.styles.tournament.label", words: "оформление эфира стиль трансляции broadcast style overlay", permission: "cast.style" },
  { section: "links", label: "adminTournament.settings.sections.links", words: "ссылки стрим эфир дискорд links stream vod" },
  { section: "challonge", group: "sync", label: "adminTournament.challonge.urlOrSlug", words: "челлондж импорт сетки синхронизация challonge import bracket sync" },
  { section: "discord", group: "notifications", row: "settings-discord-broadcasts", label: "adminTournament.discordSettings.announcements", words: "объявления в канал дискорд бот discord announcements channel bot" },
  { section: "discord", group: "notifications", row: "settings-discord-dms", label: "adminTournament.discordSettings.messages", words: "личные сообщения игрокам дискорд discord direct messages dm" },
  { section: "discord", label: "adminTournament.settings.sections.discord", words: "дискорд канал логов match log channel" },
  { section: "discord", group: "voice-channels", label: "adminTournament.voiceSettings.title", words: "голосовые каналы войс дискорд voice channels" },
  { section: "discord", group: "voice-channels", row: "voice-private", label: "adminTournament.voiceSettings.private", words: "закрытые приватные голосовые каналы private voice channels" },
  { section: "discord", group: "voice-channels", row: "voice-category", label: "adminTournament.voiceSettings.category", words: "категория голосовых каналов voice category" },
  { section: "discord", group: "voice-channels", row: "voice-staff-roles", label: "adminTournament.voiceSettings.staffRoles", words: "роли персонала голосовые каналы staff roles voice" },
  { section: "preview", group: "visibility", row: "settings-is-hidden", label: "adminTournament.previewExtra.hidden", words: "публикация опубликовать показать скрыть турнир видимость publish publication visibility hide show" },
  { section: "preview", group: "allowlist", label: "adminTournament.previewExtra.title", words: "кто видит скрытый турнир доступ предпросмотр preview access allowlist" },
  { section: "danger", label: "adminTournament.settings.sections.danger", words: "удалить стереть турнир delete remove tournament" }
];

export const ACCOUNT_SETTINGS: readonly AccountSettingEntry[] = [
  { tab: "profile", group: "account-identity", row: "account-username", label: "accountSettings.name.label", words: "имя ник никнейм username nickname name", capability: "account.rename" },
  { tab: "profile", group: "account-identity", row: "account-avatar", label: "accountSettings.avatar.title", words: "аватар аватарка фото картинка avatar picture photo", capability: "account.avatar" },
  { tab: "profile", group: "account-linked", label: "accountSettings.linked.title", words: "привязка дискорд батлнет твич linked accounts discord battlenet twitch", capability: "account.social" },
  { tab: "privacy", group: "privacy-stream", row: "stream-visibility", label: "accountSettings.stream.toggleLabel", words: "приватность стрим трансляция privacy live stream", capability: "account.social" },
  { tab: "privacy", group: "privacy-sessions", row: "sessions-visibility", label: "accountSettings.sessionsVisibility.toggleLabel", words: "приватность игровые сессии профиль privacy play sessions", capability: "account.social" },
  { tab: "security", group: "security-sessions", label: "accountSettings.sessions.activeTitle", words: "сеансы устройства вход выйти sessions devices sign out" },
  { tab: "security", group: "security-delete", label: "accountSettings.danger.title", words: "удалить аккаунт delete account", notSuperuser: true },
  { tab: "notifications", group: "notifications-discord", row: "dm-tournament", label: "accountSettings.notifications.groups.tournament.label", words: "уведомления о турнирах личные сообщения tournament notifications dm" },
  { tab: "notifications", group: "notifications-discord", row: "dm-matches", label: "accountSettings.notifications.groups.matches.label", words: "уведомления о матчах и миксах match mix notifications dm" },
  { tab: "notifications", group: "notifications-discord", row: "dm-team", label: "accountSettings.notifications.groups.team.label", words: "уведомления о команде team notifications dm" },
  { tab: "notifications", group: "notifications-discord", row: "dm-favorites", label: "accountSettings.notifications.groups.favorites.label", words: "уведомления об избранных favorite favourite players notifications dm" },
  { tab: "notifications", group: "notifications-discord", row: "dm-invites", label: "accountSettings.notifications.groups.invites.label", words: "приглашения уведомления о новых турнирах new tournament invites notifications dm" },
  // The card, not the row: only the server knows who is staff.
  { tab: "notifications", group: "notifications-discord", label: "accountSettings.notifications.groups.staff.label", words: "уведомления организатору staff organizer notifications dm" },
  { tab: "favorites", label: "accountSettings.favorites.title", words: "избранные игроки звезда favorites favourite players star" },
  { tab: "mixes", group: "mixes-balancing", label: "accountSettings.mixBalancer.tilt.label", words: "баланс ранги комфорт роли mix balance role comfort" },
  { tab: "mixes", group: "mixes-balancing", label: "accountSettings.mixBalancer.weights.label", words: "вес ролей линий mix role weights" },
  { tab: "mixes", group: "mixes-balancing", row: "mix-result-variants", label: "accountSettings.mixBalancer.variants.label", words: "варианты баланса mix balance options variants" },
  { tab: "mixes", group: "mixes-balancing", row: "mix-rating-mode", label: "accountSettings.mixBalancer.mode.label", words: "ранкер ранги микса ranker rating mode mix" },
  { tab: "mixes", group: "mixes-balancing", row: "mix-points-per-win", label: "accountSettings.mixBalancer.points.label", words: "очки за победу очки за матч начислять points per win points per match mix" },
  { tab: "mixes", group: "mixes-balancing", row: "mix-lane-enabled", label: "accountSettings.mixBalancer.laneRule.label", words: "линии дедлок deadlock lanes" },
  { tab: "mixes", group: "mixes-defaults", row: "mix-ban-default", label: "accountSettings.mixBalancer.bans.label", words: "баны героев микса mix hero bans default" },
  { tab: "mixes", group: "mixes-defaults", label: "accountSettings.mixBalancer.formation.label", words: "драфт или баланс капитаны mix teams draft captains" },
  { tab: "logs", group: "logs-folder", label: "accountSettings.logDirectory.title", words: "папка логов файлы log folder files" },
  { tab: "logs", group: "logs-auto", row: "log-auto-upload", label: "accountSettings.logDirectory.auto.toggle", words: "автозагрузка логов auto upload logs" }
];

/** The rows of this tournament's settings the reader may open. */
export function visibleTournamentSettings(
  tournament: Tournament,
  access: TabAccess,
  can: (permission: AppPermission) => boolean
): TournamentSettingEntry[] {
  if (!allowedTab("settings", access)) return [];
  const nodes = nodesOfKind(tournament, "registration");
  return TOURNAMENT_SETTINGS.filter(
    (entry) =>
      allowedSettingsSection(entry.section, access) &&
      (!entry.node || nodes.some((node) => fits(entry, node))) &&
      (!entry.permission || can(entry.permission))
  );
}

/** The rows of the account settings this reader has. */
export function visibleAccountSettings(
  isSuperuser: boolean,
  canUse: (capability: string) => boolean
): AccountSettingEntry[] {
  return ACCOUNT_SETTINGS.filter(
    (entry) => (!entry.capability || canUse(entry.capability)) && !(entry.notSuperuser && isSuperuser)
  );
}

const fits = (entry: TournamentSettingEntry, node: TournamentFlowNode) =>
  entry.node !== "team" || registrationNodeConfig(node).intake === "team";

/** The sections `?node=` scopes to one registration node. */
const NODE_SECTIONS: readonly SettingsSection[] = ["roster", "registration", "admission"];

/**
 * Where picking a tournament row leads from the page the reader is on. The address keeps the registration node chosen
 * there unless the row needs another one: a different address would swap the form and ask about unsaved edits.
 */
export function tournamentSettingTarget(
  entry: TournamentSettingEntry,
  tournament: Tournament,
  from: { pathname: string; search: URLSearchParams }
): { href: string; anchor?: SettingAnchor } {
  const { section, group, row } = entry;
  const pathname = `/admin/tournaments/${tournament.id}/settings/${section}`;
  const params = new URLSearchParams(from.pathname === pathname ? from.search : undefined);
  if (NODE_SECTIONS.includes(section)) {
    const nodes = nodesOfKind(tournament, "registration");
    const chosen = nodes.find((node) => node.id === Number(from.search.get(FLOW_NODE_PARAM))) ?? nodes[0];
    const node = chosen && fits(entry, chosen) ? chosen : nodes.find((other) => fits(entry, other));
    if (node && (node !== nodes[0] || params.has(FLOW_NODE_PARAM))) params.set(FLOW_NODE_PARAM, String(node.id));
  }
  const path = params.size > 0 ? `${pathname}?${params}` : pathname;
  return group ? { href: `${path}#${group}`, anchor: { group, row, path } } : { href: path };
}
