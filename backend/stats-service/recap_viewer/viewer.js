'use strict';
/* Годовой рекап Overwatch: статичный просмотрщик annual.json + art.json. Весь динамический текст идёт через textContent. */

const $ = (s, r = document) => r.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const LIMIT = 60; // строк в списке игроков за раз

const ICONS = {
  snow: 'M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9 4.5l3 2 3-2M9 19.5l3-2 3 2',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  download: 'M12 3v12M7 10l5 5 5-5M4 20h16',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6L6 18',
  spark: 'M12 3l2.2 6.3L21 12l-6.8 2.7L12 21l-2.2-6.3L3 12l6.8-2.7z',
  down: 'M6 9l6 6 6-6',
};

const ROLE = { support: 'Поддержка', tank: 'Танк', damage: 'Урон', flex: 'Универсал', none: 'Без боевых логов' };
const ROLE_NOTE = {
  support: 'Больше 60% времени на героях поддержки.',
  tank: 'Больше 60% времени на танках.',
  damage: 'Больше 60% времени на героях урона.',
  flex: 'Ни одна роль не заняла больше 60% игрового времени.',
  none: 'Боевых логов нет. Итоги собраны по результатам и составам команд.',
};
const RARITY = { 'Мифическая': 'myth', 'Легендарная': 'legend', 'Эпическая': 'epic', 'Редкая': 'rare', 'Обычная': 'common' };
const RARITY_COLOR = { myth: '#ff7ad9', legend: '#ffcf77', epic: '#b99bff', rare: '#6fc3ff', common: '#a9bccb' };
const STAGE_LABEL = {
  cover: 'Обложка', title: 'Титул', facts: 'Факты', awards: 'Номинации', heroes: 'Герои',
  arenas: 'Карты', numbers: 'Цифры', together: 'Рядом', card: 'Карточка',
};

const S = { data: null, art: { heroes: {}, maps: {} }, scope: null, pid: null, player: null, stage: 'cover', stages: [] };

/* ---------- helpers ---------- */

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : String(kid));
  return e;
}
function icon(name) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'i');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name]);
  s.append(p);
  return s;
}
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const fmt = (n) => num(n).toLocaleString('ru-RU');
function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}
function fmtTime(sec) {
  sec = num(sec);
  const m = Math.round(sec / 60);
  if (m >= 60) return `${Math.floor(m / 60)} ч ${m % 60} мин`;
  return m >= 1 ? `${m} мин` : `${Math.round(sec)} с`;
}
function fmtDate(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}
const initial = (name) => (Array.from(String(name || '').trim())[0] || '?').toUpperCase();
function hue(id) {
  let x = 0;
  for (const ch of String(id)) x = (x * 31 + ch.charCodeAt(0)) % 360;
  return x;
}
function artSrc(kind, name) {
  const v = S.art[kind] && S.art[kind][name];
  return typeof v === 'string' && /^data:image\//i.test(v) ? v : null;
}
function portrait(kind, name, cls) {
  const src = artSrc(kind, name);
  return h('span', { class: cls }, src ? h('img', { src, alt: '', loading: 'lazy' }) : initial(name));
}
function avatar(p) {
  return h('span', { class: 'avatar', style: `background:hsl(${hue(p.id)} 45% 30%)`, 'aria-hidden': 'true' }, initial(p.name));
}
let toastTimer = 0;
function say(text) {
  const t = $('#status');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2600);
}
function setNotice(text) {
  const n = $('#notice');
  n.textContent = text || '';
  n.hidden = !text;
}

/* ---------- data / routing ---------- */

function prepare(data) {
  for (const sc of arr(data.scopes)) {
    sc.id = String(sc.id);
    sc.players = arr(sc.players);
    sc.byId = new Map();
    for (const p of sc.players) { p.id = String(p.id); p.name = String(p.name ?? ''); sc.byId.set(p.id, p); }
    sc.index = sc.players
      .map((p) => ({ p, key: p.name.toLowerCase() }))
      .sort((a, b) => a.p.name.localeCompare(b.p.name, 'ru') || a.p.id.localeCompare(b.p.id, undefined, { numeric: true }));
  }
  return data;
}
function defaultScope() {
  return S.data.scopes.find((s) => s.id === 'all') || S.data.scopes[0];
}
function buildUrl(scopeId, pid, stage) {
  const q = new URLSearchParams();
  if (pid) q.set('player', pid);
  q.set('scope', scopeId);
  return `${location.pathname}?${q}${stage && stage !== 'cover' ? `#${stage}` : ''}`;
}
function shareUrl() {
  return new URL(buildUrl(S.scope.id, S.pid), location.href).href;
}
function resolveRoute() {
  const q = new URLSearchParams(location.search);
  const wantScope = q.get('scope');
  let sc = S.data.scopes.find((s) => s.id === wantScope);
  setNotice('');
  if (!sc) {
    sc = defaultScope();
    if (wantScope) setNotice(`Выборки «${wantScope}» нет в данных, открыта «${sc.name}».`);
  }
  S.scope = sc;
  S.pid = q.get('player') || sc.players[0]?.id || null;
  S.player = S.pid ? sc.byId.get(S.pid) || null : null;
  S.stage = location.hash.slice(1);
}
function openPlayer(scopeId, pid, push = true) {
  const url = buildUrl(scopeId, pid);
  history[push ? 'pushState' : 'replaceState'](null, '', url);
  resolveRoute();
  renderAll(true);
}

/* ---------- stages ---------- */

function groups(p) {
  const st = p.stats || {};
  const logs = p.role !== 'none';
  const defs = [
    ['Турниры', [['tournaments', 'Турниров'], ['podiums', 'Подиумов'], ['gold', 'Золото'], ['silver', 'Серебро'], ['bronze', 'Бронза'], ['series', 'Серий сыграно'], ['wins', 'Побед'], ['draws', 'Ничьих'], ['losses', 'Поражений']]],
    ['Миксы', [['mixes', 'Миксов'], ['rounds', 'Раундов'], ['mix_wins', 'Побед в миксах'], ['mix_draws', 'Ничьих в миксах']]],
    ['Игра', [['maps', 'Карт с логами'], ['mvp', 'MVP карты'], ...(logs ? [['seconds', 'На героях', fmtTime], ['heroes', 'Героев']] : [])]],
    ['На картах с логами', logs ? [
      ['hero_damage_dealt', 'Урон героям'], ['eliminations', 'Устранения'], ['final_blows', 'Добивания'],
      ...(p.role !== 'damage' ? [['damage_blocked', 'Заблокировано']] : []),
      ...(['support', 'flex'].includes(p.role) ? [['healing_dealt', 'Лечение'], ['defensive_assists', 'Защитные ассисты']] : []),
    ] : []],
    ['Люди', [['teammates', 'Напарников'], ['opponents', 'Соперников']]],
  ];
  return defs
    .map(([title, keys]) => [title, keys.filter(([k]) => num(st[k]) > 0).map(([k, label, f]) => [label, (f || fmt)(st[k])])])
    .filter(([, items]) => items.length);
}
function stagesFor(p) {
  const st = p.stats || {};
  const out = ['cover'];
  if (p.title && p.title.name) out.push('title');
  if (arr(p.facts).length) out.push('facts');
  if (arr(p.awards).length) out.push('awards');
  if (arr(p.heroes).length) out.push('heroes');
  if (arr(p.arenas).length) out.push('arenas');
  if (groups(p).length) out.push('numbers');
  if (p.partner || num(st.teammates) || num(st.opponents)) out.push('together');
  out.push('card');
  return out;
}
function topHero(p) {
  const hs = arr(p.heroes).slice().sort((a, b) => num(b.seconds) - num(a.seconds));
  return hs.find((x) => artSrc('heroes', x.name)) || null;
}
function defaultMap(p) {
  const f = arr(p.facts).find((x) => x.map && artSrc('maps', x.map));
  if (f) return f.map;
  const a = arr(p.arenas).slice().sort((x, y) => num(y.count) - num(x.count)).find((x) => artSrc('maps', x.name));
  return a ? a.name : null;
}
function setWorld(mapName) {
  const img = $('#world img');
  const src = mapName && artSrc('maps', mapName);
  if (src) { img.src = src; img.hidden = false; } else { img.hidden = true; img.removeAttribute('src'); }
}
function scene(id, cls, ...kids) {
  return h('section', { class: `scene fresh ${cls || ''}`, id }, ...kids);
}
function rarityChip(a) {
  const key = RARITY[a.rarity] || 'common';
  return h('span', { class: `chip rarity r-${key}` }, icon('spark'), a.rarity || 'Обычная');
}

function picker(items, cls, btn, panelFn, onSelect) {
  const panel = h('div', { class: 'panel', id: `panel-${cls}`, 'aria-live': 'polite' });
  const list = h('ul', { class: `picker ${cls}`, 'data-noswipe': '' });
  const btns = [];
  const sel = (i) => {
    btns.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
    panel.replaceChildren(...panelFn(items[i], i).filter(Boolean));
    if (onSelect) onSelect(items[i]);
  };
  items.forEach((it, i) => {
    const b = h('button', { type: 'button', 'aria-pressed': 'false', 'aria-controls': panel.id, onclick: () => sel(i) }, btn(it, i));
    btns.push(b);
    list.append(h('li', { style: it.rarity ? `--rc:${RARITY_COLOR[RARITY[it.rarity] || 'common']}` : null }, b));
  });
  sel(0);
  return [panel, list];
}

const BUILD = {
  cover(p) {
    const hero = topHero(p);
    const image = hero && artSrc('heroes', hero.name);
    const few = S.stages.length <= 4;
    return scene('cover', '',
      h('div', { class: 'copy' },
        h('p', { class: 'eyebrow' }, `Год в Overwatch · ${S.data.year}`),
        h('h1', { class: 'cover-name', tabindex: '-1', style: `--chars:${Math.max(9, Array.from(p.name).length)}` }, p.name || `ID ${p.id}`),
        p.title && p.title.name ? h('p', { class: 'lede' }, 'Титул года: ', h('b', null, p.title.name)) : null,
        few ? h('p', { class: 'muted' }, 'Записей пока немного, поэтому история короткая.') : null,
        h('button', { class: 'primary', type: 'button', id: 'start', onclick: () => step(1) }, 'Открыть историю', icon('right'))),
      h('div', { class: 'visual' },
        h('figure', { class: 'collect', 'aria-hidden': 'true' },
          h('span', { class: 'cloud' }),
          image ? h('img', { src: image, alt: '' }) : h('span', { class: 'big-initial' }, initial(p.name)),
          h('span', { class: 'rolebadge' }, ROLE[p.role] || ROLE.none),
          h('figcaption', null, h('strong', null, p.name), h('small', null, p.title && p.title.name ? p.title.name : `OWT ${S.data.year}`)))));
  },

  title(p) {
    return scene('title', '',
      h('div', { class: 'copy' },
        h('p', { class: 'eyebrow' }, 'Главный титул'),
        h('h1', { tabindex: '-1' }, h('em', null, p.title.name)),
        p.title.detail ? h('p', { class: 'lede' }, p.title.detail) : null,
        h('p', { class: 'muted' }, ROLE_NOTE[p.role] || ROLE_NOTE.none)),
      h('div', { class: 'visual' },
        h('div', { class: 'medal', 'aria-hidden': 'true' }, icon('spark'), h('span', { class: 'medal-text' }, 'Титул'))));
  },

  facts(p) {
    const items = arr(p.facts);
    const [panel, list] = picker(items, 'facts',
      (f, i) => [h('span', { class: 'ord' }, i + 1), h('span', { class: 'txt' }, f.name), h('span', { class: 'val' }, f.value)],
      (f) => {
        const art = f.map && artSrc('maps', f.map);
        return [
          art ? h('img', { class: 'mapart', src: art, alt: `Карта ${f.map}` }) : null,
          h('p', { class: 'eyebrow' }, f.name),
          h('p', { class: 'bigvalue' }, f.value),
          f.detail ? h('p', { class: 'detail' }, f.detail) : null,
          f.map && !art ? h('small', null, `Карта: ${f.map}`) : null,
        ];
      },
      (f) => setWorld(f.map && artSrc('maps', f.map) ? f.map : defaultMap(p)));
    return scene('facts', '',
      h('div', { class: 'copy' }, h('h1', { tabindex: '-1' }, 'Что ', h('em', null, 'запомнилось')), panel),
      h('div', { class: 'visual' }, h('h2', null, 'Выберите факт'), list));
  },

  awards(p, sc) {
    const items = arr(p.awards);
    const [panel, list] = picker(items, 'awards',
      (a) => [h('span', { class: 'pip' }), h('span', { class: 'txt' }, a.name, h('small', null, a.rarity || 'Обычная'))],
      (a) => {
        const key = RARITY[a.rarity] || 'common';
        const n = num(a.recipients);
        return [
          h('div', { class: `r-${key}` }, rarityChip(a)),
          h('p', { class: 'bigvalue', style: `color:${RARITY_COLOR[key]}` }, a.name),
          a.detail ? h('p', { class: 'detail' }, a.detail) : null,
          n > 0 ? h('small', null, `Редкость: ${fmt(n)} из ${fmt(sc.players.length)} игроков выполнили условие. Считаем до отбора номинаций.`) : null,
        ];
      });
    return scene('awards', '',
      h('div', { class: 'copy' }, h('h1', { tabindex: '-1' }, h('em', null, 'Номинации'), ' года'), panel),
      h('div', { class: 'visual' }, h('h2', null, 'Чем отличился'), list));
  },

  heroes(p) {
    const hs = arr(p.heroes).filter((x) => num(x.seconds) > 0).sort((a, b) => num(b.seconds) - num(a.seconds));
    const total = hs.reduce((s, x) => s + num(x.seconds), 0) || 1;
    const top = hs[0];
    const rows = h('div', { class: 'rows' });
    let open = false;
    const draw = () => {
      rows.replaceChildren(...(open ? hs : hs.slice(0, 6)).map((x) => {
        const pct = (num(x.seconds) / total) * 100;
        return h('div', { class: 'row' }, portrait('heroes', x.name, 'portrait'),
          h('div', { class: 'name' }, x.name, h('span', { class: 'track', 'aria-hidden': 'true' }, h('i', { style: `width:${pct.toFixed(1)}%` }))),
          h('div', { class: 'num' }, fmtTime(x.seconds), h('small', null, `${pct < 1 ? '<1' : Math.round(pct)}%`)));
      }));
    };
    draw();
    const more = hs.length > 6 ? h('button', { class: 'more', type: 'button', 'aria-expanded': 'false', onclick: (e) => {
      open = !open; draw();
      e.currentTarget.setAttribute('aria-expanded', String(open));
      e.currentTarget.firstChild.nodeValue = open ? 'Свернуть' : `Ещё ${hs.length - 6} ${plural(hs.length - 6, ['герой', 'героя', 'героев'])}`;
    } }, `Ещё ${hs.length - 6} ${plural(hs.length - 6, ['герой', 'героя', 'героев'])}`) : null;
    return scene('heroes', '',
      h('div', { class: 'copy' },
        h('p', { class: 'eyebrow' }, ROLE[p.role] || ''),
        h('h1', { tabindex: '-1' }, 'Герои ', h('em', null, 'года')),
        top ? h('p', { class: 'lede' }, 'Больше всего времени: ', h('b', null, top.name), ` — ${fmtTime(top.seconds)}, ${Math.round((top.seconds / total) * 100)}% от всех записанных часов.`) : null,
        h('p', { class: 'muted' }, ROLE_NOTE[p.role] || '')),
      h('div', { class: 'visual' }, h('div', { class: 'panel' }, rows, more)));
  },

  arenas(p) {
    const as = arr(p.arenas).filter((x) => num(x.count) > 0).sort((a, b) => num(b.count) - num(a.count));
    const max = num(as[0] && as[0].count) || 1;
    const rows = h('div', { class: 'rows' });
    let open = false;
    const draw = () => rows.replaceChildren(...(open ? as : as.slice(0, 6)).map((x) =>
      h('div', { class: 'row arena' }, portrait('maps', x.name, 'mapthumb'),
        h('div', { class: 'name' }, x.name, h('span', { class: 'track', 'aria-hidden': 'true' }, h('i', { style: `width:${(x.count / max) * 100}%` }))),
        h('div', { class: 'num' }, fmt(x.count), h('small', null, plural(x.count, ['карта', 'карты', 'карт']))))));
    draw();
    const more = as.length > 6 ? h('button', { class: 'more', type: 'button', 'aria-expanded': 'false', onclick: (e) => {
      open = !open; draw();
      e.currentTarget.setAttribute('aria-expanded', String(open));
      e.currentTarget.firstChild.nodeValue = open ? 'Свернуть' : `Ещё ${as.length - 6} ${plural(as.length - 6, ['карта', 'карты', 'карт'])}`;
    } }, `Ещё ${as.length - 6} ${plural(as.length - 6, ['карта', 'карты', 'карт'])}`) : null;
    return scene('arenas', '',
      h('div', { class: 'copy' },
        h('h1', { tabindex: '-1' }, 'Карты ', h('em', null, 'года')),
        h('p', { class: 'lede' }, 'Чаще всего играл на ', h('b', null, as[0].name), ` — ${fmt(as[0].count)} ${plural(as[0].count, ['карта', 'карты', 'карт'])}.`)),
      h('div', { class: 'visual' }, h('div', { class: 'panel' }, rows, more)));
  },

  numbers(p) {
    const st = p.stats || {};
    const gs = groups(p).map(([title, items]) => h('section', { class: 'numgroup' },
      h('h3', null, title),
      h('dl', { class: 'kpis' }, items.map(([label, value]) => h('div', null, h('dt', null, label), h('dd', null, value)))),
      title === 'Турниры' && num(st.series) > 0 ? seriesBar(st) : null));
    return scene('numbers', 'single', h('div', { class: 'copy' }, h('h1', { tabindex: '-1' }, 'Год ', h('em', null, 'в цифрах')), h('div', { class: 'numgroups' }, gs)));
  },

  together(p, sc) {
    const st = p.stats || {};
    const pr = p.partner;
    const open = pr && sc.byId.get(pr.id);
    const kp = [['Напарников', st.teammates], ['Соперников', st.opponents]].filter(([, v]) => num(v) > 0);
    return scene('together', '',
      h('div', { class: 'copy' },
        h('h1', { tabindex: '-1' }, 'Не ', h('em', null, 'в одиночку')),
        pr && pr.name ? h('p', { class: 'lede' }, 'Чаще всего в одной команде с ', h('b', null, pr.name), ` — ${fmt(pr.count)} ${plural(pr.count, ['раз', 'раза', 'раз'])} (серии и миксы вместе).`) : null,
        open ? h('a', { class: 'secondary', href: buildUrl(sc.id, open.id), onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); openPlayer(sc.id, open.id); } }, `Открыть профиль: ${open.name}`) : null),
      h('div', { class: 'visual' }, kp.length ? h('dl', { class: 'kpis' }, kp.map(([l, v]) => h('div', null, h('dt', null, l), h('dd', null, fmt(v))))) : null));
  },

  card(p, sc) {
    const cv = h('canvas', { width: 1080, height: 1350, role: 'img', 'aria-label': `Карточка года: ${p.name}${p.title && p.title.name ? `, титул «${p.title.name}»` : ''}` });
    drawCard(cv, p, sc);
    const url = h('input', { class: 'urlbox', id: 'share-url', type: 'text', readonly: true, value: shareUrl(), 'aria-label': 'Ссылка на этот профиль', onfocus: (e) => e.target.select() });
    return scene('card', '',
      h('div', { class: 'copy' },
        h('h1', { tabindex: '-1' }, h('em', null, 'Карточка'), ' года'),
        h('p', { class: 'lede' }, 'Сохрани открытку для друзей. Ссылка на историю работает только на этом компьютере.'),
        h('div', { class: 'actions' },
          h('button', { class: 'primary', id: 'download-png', type: 'button', onclick: () => downloadCard(cv, p) }, icon('download'), 'Скачать PNG'),
          h('button', { class: 'secondary', id: 'copy-link', type: 'button', onclick: copyLink }, icon('link'), 'Скопировать ссылку')),
        url),
      h('div', { class: 'visual cardprint' }, cv));
  },
};

function seriesBar(st) {
  const w = num(st.wins), d = num(st.draws), l = num(st.losses), t = w + d + l;
  if (!t) return null;
  const seg = (n, c) => (n ? h('i', { style: `flex:${n};background:${c}` }) : null);
  return h('div', { class: 'numgroup' },
    h('div', { class: 'stack', 'aria-hidden': 'true' }, seg(w, '#70f9d1'), seg(d, '#ffcf77'), seg(l, '#ffa59a')),
    h('p', { class: 'legend' }, h('span', null, 'Победы ', h('b', null, fmt(w))), h('span', null, 'Ничьи ', h('b', null, fmt(d))), h('span', null, 'Поражения ', h('b', null, fmt(l)))));
}

function missingView() {
  const sc = S.scope;
  const elsewhere = S.data.scopes.filter((s) => s.id !== sc.id && S.pid && s.byId.has(S.pid));
  const dir = directory(sc, (p) => openPlayer(sc.id, p.id));
  return scene('missing', 'single',
    h('div', { class: 'copy' },
      h('h1', { tabindex: '-1' }, S.pid ? 'Игрока нет в этой выборке' : 'Выберите игрока'),
      S.pid ? h('p', { class: 'lede' }, `Игрок с ID ${S.pid} не участвовал в выборке «${sc.name}». Выберите другого игрока или другую выборку.`) : null,
      elsewhere.length ? h('div', { class: 'missing-scopes' }, elsewhere.map((s) =>
        h('a', { class: 'secondary', href: buildUrl(s.id, S.pid), onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); openPlayer(s.id, S.pid); } }, `Открыть в «${s.name}»`))) : null,
      dir.root));
}

/* ---------- directory (search) ---------- */

function directory(sc, onPick) {
  const input = h('input', { class: 'search', type: 'search', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search', placeholder: 'Ник или ID', id: `q-${Math.random().toString(36).slice(2, 7)}` });
  const count = h('p', { class: 'count', role: 'status' });
  const ul = h('ul', { class: 'people', 'data-noswipe': '' });
  let first = null;
  const update = () => {
    const q = input.value.trim().toLowerCase();
    let hits = q ? sc.index.filter((e) => e.key.includes(q) || e.p.id === q) : sc.index;
    if (q) hits = [...hits.filter((e) => e.key.startsWith(q) || e.p.id === q), ...hits.filter((e) => !(e.key.startsWith(q) || e.p.id === q))];
    first = hits[0] ? hits[0].p : null;
    const n = hits.length;
    count.textContent = n ? `Найдено: ${fmt(n)} ${plural(n, ['игрок', 'игрока', 'игроков'])}${n > LIMIT ? `, показаны первые ${LIMIT}: уточните запрос` : ''}` : 'Никого не нашли. Проверьте ник или ID.';
    ul.replaceChildren(...hits.slice(0, LIMIT).map(({ p }) => h('li', null,
      h('a', { href: buildUrl(sc.id, p.id), 'aria-current': p.id === S.pid ? 'true' : null,
        onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onPick(p); } },
      avatar(p), h('span', null, p.name || 'Без ника', h('small', null, `ID ${p.id}`))))));
  };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && first) { e.preventDefault(); onPick(first); } });
  update();
  const root = h('div', { class: 'directory' },
    h('label', { for: input.id }, `Выборка «${sc.name}» · ${fmt(sc.players.length)} ${plural(sc.players.length, ['игрок', 'игрока', 'игроков'])}`),
    input, count, ul);
  return { root, input };
}

function openFinder() {
  const d = $('#finder');
  const dir = directory(S.scope, (p) => { d.close(); openPlayer(S.scope.id, p.id); });
  $('#finder-body').replaceChildren(dir.root);
  d.showModal();
  dir.input.focus();
}

/* ---------- rendering ---------- */

function renderAll(user) {
  const sc = S.scope;
  const sel = $('#scope');
  if (!sel.options.length) {
    sel.replaceChildren(...S.data.scopes.map((s) => h('option', { value: s.id }, s.name)));
    sel.disabled = false;
    $('#open-search').disabled = false;
    $('#share').disabled = false;
  }
  sel.value = sc.id;
  $('#year-label').textContent = `${S.data.year} · данные на ${fmtDate(S.data.asOf)}`;
  S.stages = S.player ? stagesFor(S.player) : [];
  if (!S.stages.includes(S.stage)) S.stage = 'cover';
  document.title = S.player ? `${S.player.name} — год в Overwatch ${S.data.year}` : `Год в Overwatch ${S.data.year}`;
  renderStage(user);
}

function renderStage(focus) {
  const p = S.player, sc = S.scope, root = $('#stage');
  const app = $('#app');
  const controls = $('#controls');
  if (!p) {
    app.dataset.stage = 'missing';
    controls.hidden = true;
    setWorld(null);
    root.replaceChildren(missingView());
  } else {
    app.dataset.stage = S.stage;
    controls.hidden = false;
    setWorld(defaultMap(p));
    root.replaceChildren(BUILD[S.stage](p, sc));
    const i = S.stages.indexOf(S.stage);
    $('#prev').disabled = i <= 0;
    $('#next').disabled = i >= S.stages.length - 1;
    $('#counter').replaceChildren(`${i + 1} / ${S.stages.length}`, h('span', null, ` · ${STAGE_LABEL[S.stage]}`));
    $('#rail').replaceChildren(...S.stages.map((id, j) => h('li', { style: 'flex:1;display:flex' },
      h('button', { type: 'button', class: `rail-item${j < i ? ' past' : ''}`, style: 'flex:1', 'aria-label': `Шаг ${j + 1}: ${STAGE_LABEL[id]}`, 'aria-current': j === i ? 'step' : null, onclick: () => go(id) }))));
    history.replaceState(null, '', buildUrl(sc.id, S.pid, S.stage));
  }
  if (focus) {
    window.scrollTo(0, 0);
    const hd = $('h1', root);
    if (hd) hd.focus({ preventScroll: true });
  }
}
function go(id) { S.stage = id; renderStage(true); }
function step(d) {
  const i = S.stages.indexOf(S.stage) + d;
  if (S.player && i >= 0 && i < S.stages.length) go(S.stages[i]);
}

/* ---------- share ---------- */

async function copyLink() {
  const url = shareUrl();
  try {
    await navigator.clipboard.writeText(url);
    say('Ссылка скопирована');
  } catch {
    const box = $('#share-url');
    if (box) { box.focus(); box.select(); }
    say('Не удалось скопировать автоматически. Ссылка выделена, нажмите Ctrl+C.');
  }
}

const imgCache = new Map();
function loadImg(src) {
  if (!imgCache.has(src)) imgCache.set(src, new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; }));
  return imgCache.get(src);
}
function wrap(c, text, maxW, maxLines) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  const push = (s) => lines.push(s);
  for (const w of words) {
    let word = w;
    while (c.measureText(word).width > maxW) { // слишком длинное слово режем по символам
      let k = word.length;
      while (k > 1 && c.measureText(word.slice(0, k)).width > maxW) k--;
      if (cur) { push(cur); cur = ''; }
      push(word.slice(0, k));
      word = word.slice(k);
    }
    const t = cur ? `${cur} ${word}` : word;
    if (c.measureText(t).width <= maxW) cur = t; else { push(cur); cur = word; }
  }
  if (cur) push(cur);
  if (lines.length > maxLines) {
    const out = lines.slice(0, maxLines);
    let last = out[maxLines - 1];
    while (last.length > 1 && c.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    out[maxLines - 1] = `${last}…`;
    return out;
  }
  return lines;
}
function fit(c, text, maxW) {
  if (c.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && c.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}
function rr(c, x, y, w, hh, r) {
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + hh, r); c.arcTo(x + w, y + hh, x, y + hh, r);
  c.arcTo(x, y + hh, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}
function coverDraw(c, im, x, y, w, hh) {
  const k = Math.max(w / im.width, hh / im.height);
  c.drawImage(im, x + (w - im.width * k) / 2, y + (hh - im.height * k) / 2, im.width * k, im.height * k);
}

async function drawCard(cv, p, sc) {
  const W = 1080, H = 1350, c = cv.getContext('2d');
  try { await document.fonts.load('700 40px Onest'); } catch { /* системный шрифт */ }
  const F = (w, s) => `${w} ${s}px Onest, system-ui, -apple-system, "Segoe UI", sans-serif`;
  const st = p.stats || {};
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0c4658'); g.addColorStop(.55, '#0a2037'); g.addColorStop(1, '#071427');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  const mapName = defaultMap(p), mapSrc = mapName && artSrc('maps', mapName);
  const mapImg = mapSrc ? await loadImg(mapSrc) : null;
  if (mapImg) {
    c.save(); c.globalAlpha = .5; c.beginPath(); c.rect(0, 0, W, 700); c.clip(); coverDraw(c, mapImg, 0, 0, W, 700); c.restore();
  }
  const fade = c.createLinearGradient(0, 0, 0, 760);
  fade.addColorStop(0, '#07142700'); fade.addColorStop(1, '#071427');
  c.fillStyle = fade; c.fillRect(0, 0, W, 760);
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  c.fillStyle = '#ffffff';
  for (let i = 0; i < 70; i++) { c.globalAlpha = .15 + rnd() * .4; c.beginPath(); c.arc(rnd() * W, rnd() * H, 1.5 + rnd() * 3, 0, 7); c.fill(); }
  c.globalAlpha = 1;
  c.textBaseline = 'alphabetic';
  // шапка
  c.fillStyle = '#70f9d1'; c.font = F(800, 30); c.textAlign = 'left'; c.fillText(`OVERWATCH · ${S.data.year}`, 72, 100);
  c.fillStyle = '#c8dce9'; c.font = F(600, 26); c.textAlign = 'right'; c.fillText(fit(c, sc.name, 460), W - 72, 100);
  c.textAlign = 'left';
  // портрет
  const hero = topHero(p), hImg = hero ? await loadImg(artSrc('heroes', hero.name)) : null;
  c.save(); c.beginPath(); c.arc(172, 260, 100, 0, 7); c.clip();
  c.fillStyle = '#20405b'; c.fillRect(72, 160, 200, 200);
  if (hImg) coverDraw(c, hImg, 72, 160, 200, 200);
  else { c.fillStyle = '#fff4af'; c.font = F(850, 100); c.textAlign = 'center'; c.fillText(initial(p.name), 172, 295); c.textAlign = 'left'; }
  c.restore();
  c.strokeStyle = '#70f9d1'; c.lineWidth = 6; c.beginPath(); c.arc(172, 260, 100, 0, 7); c.stroke();
  // имя и роль
  const name = p.name || `ID ${p.id}`;
  let size = 88;
  for (; size > 40; size -= 4) { c.font = F(880, size); if (c.measureText(name).width <= 700) break; }
  c.font = F(880, size); c.fillStyle = '#fffaf0'; c.fillText(fit(c, name, 700), 300, 262);
  c.font = F(650, 30); c.fillStyle = '#70f9d1'; c.fillText(ROLE[p.role] || ROLE.none, 300, 316);
  // титул
  let y = 470;
  if (p.title && p.title.name) {
    c.fillStyle = '#ffcf77'; c.font = F(800, 26); c.fillText('ТИТУЛ ГОДА', 72, y);
    c.fillStyle = '#70f9d1'; c.font = F(850, 76);
    wrap(c, p.title.name, 936, 2).forEach((l, i) => c.fillText(l, 72, y + 88 + i * 84));
    y += 88 + (wrap(c, p.title.name, 936, 2).length - 1) * 84;
    if (p.title.detail) {
      c.fillStyle = '#c8dce9'; c.font = F(520, 32);
      const ls = wrap(c, p.title.detail, 936, 3);
      ls.forEach((l, i) => c.fillText(l, 72, y + 62 + i * 44));
      y += 62 + (ls.length - 1) * 44;
    }
  }
  // номинации
  const aw = arr(p.awards);
  const ay = y + 84;
  const rows = Math.min(aw.length, 3, Math.max(0, Math.floor((1090 - ay) / 62) + 1));
  if (rows) {
    c.fillStyle = '#c8dce9'; c.font = F(800, 24); c.fillText('НОМИНАЦИИ', 72, ay - 8);
    for (let i = 0; i < rows; i++) {
      const a = aw[i], col = RARITY_COLOR[RARITY[a.rarity] || 'common'], yy = ay + 46 + i * 62;
      c.fillStyle = col; c.beginPath(); c.arc(84, yy - 11, 8, 0, 7); c.fill();
      c.font = F(700, 30); c.fillStyle = '#fffaf0'; c.textAlign = 'left'; c.fillText(fit(c, a.name, 640), 108, yy);
      c.font = F(650, 24); c.fillStyle = col; c.textAlign = 'right'; c.fillText(a.rarity || 'Обычная', W - 72, yy); c.textAlign = 'left';
    }
  }
  // цифры
  const tiles = [['tournaments', 'Турниров'], ['podiums', 'Подиумов'], ['series', 'Серий'], ['mixes', 'Миксов'], ['rounds', 'Раундов'], ['maps', 'Карт']]
    .filter(([k]) => num(st[k]) > 0).slice(0, 3);
  tiles.forEach(([k, label], i) => {
    const x = 72 + i * 320;
    c.fillStyle = '#ffffff14'; rr(c, x, 1120, 296, 130, 22); c.fill();
    c.fillStyle = '#70f9d1'; c.font = F(850, 62); c.fillText(fmt(st[k]), x + 24, 1190);
    c.fillStyle = '#c8dce9'; c.font = F(560, 24); c.fillText(label, x + 24, 1230);
  });
  c.fillStyle = '#9fb7c8'; c.font = F(560, 24); c.fillText(`Данные на ${fmtDate(S.data.asOf)}`, 72, 1312);
}

function downloadCard(cv, p) {
  cv.toBlob((blob) => {
    if (!blob) { say('Не удалось собрать картинку'); return; }
    const a = h('a', { href: URL.createObjectURL(blob), download: `owt-${S.data.year}-${S.scope.id}-${p.id}.png` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    say('Картинка сохранена');
  }, 'image/png');
}

/* ---------- snow ---------- */

const snow = (() => {
  const cv = $('#snow'), c = cv.getContext('2d'), btn = $('#snow-toggle');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let flakes = [], W = 0, H = 0, raf = 0, last = 0, on = !reduce.matches;
  const make = (fresh) => ({ x: Math.random() * W, y: fresh ? Math.random() * H : -10, r: .8 + Math.random() * 2.4, v: 20 + Math.random() * 36, ph: Math.random() * 6.28, s: .5 + Math.random() });
  function draw() {
    c.clearRect(0, 0, W, H);
    c.fillStyle = '#fff';
    for (const f of flakes) { c.globalAlpha = .35 + f.r / 5; c.beginPath(); c.arc(f.x, f.y, f.r, 0, 7); c.fill(); }
  }
  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(140, Math.max(36, (W * H) / 12000)));
    while (flakes.length < n) flakes.push(make(true));
    flakes.length = n;
    draw();
  }
  function tick(t) {
    const dt = Math.min(.05, (t - last) / 1000);
    last = t;
    for (const f of flakes) {
      f.y += f.v * (.5 + f.r / 3) * dt;
      f.x += Math.sin(t / 1700 + f.ph) * 14 * f.s * dt;
      if (f.y > H + 10) Object.assign(f, make(false), { x: Math.random() * W });
      else if (f.x > W + 10) f.x = -10; else if (f.x < -10) f.x = W + 10;
    }
    draw();
    raf = requestAnimationFrame(tick);
  }
  function sync() {
    btn.setAttribute('aria-pressed', String(on));
    cancelAnimationFrame(raf); raf = 0;
    if (on && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(tick); }
  }
  btn.addEventListener('click', () => { on = !on; sync(); });
  document.addEventListener('visibilitychange', sync);
  reduce.addEventListener('change', () => { on = !reduce.matches; sync(); });
  addEventListener('resize', () => requestAnimationFrame(resize));
  resize(); sync();
})();

/* ---------- boot ---------- */

async function boot() {
  for (const b of document.querySelectorAll('[data-icon]')) b.prepend(icon(b.dataset.icon));
  for (const b of document.querySelectorAll('[data-icon-after]')) b.append(icon(b.dataset.iconAfter));
  const stageEl = $('#stage');
  try {
    const [res, art] = await Promise.all([
      fetch('annual.json', { cache: 'no-store' }),
      fetch('art.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (!res.ok) throw new Error(`annual.json: ${res.status}`);
    S.data = prepare(await res.json());
    if (!S.data.scopes.length) throw new Error('В annual.json нет выборок');
    if (art && typeof art === 'object') S.art = { heroes: art.heroes || {}, maps: art.maps || {} };
  } catch (err) {
    stageEl.replaceChildren(h('p', { class: 'lede' }, `Не удалось загрузить данные: ${err.message}. Откройте страницу через локальный HTTP-сервер рядом с annual.json.`));
    return;
  }
  $('#scope').addEventListener('change', (e) => openPlayer(e.target.value, S.pid));
  $('#open-search').addEventListener('click', openFinder);
  $('#share').addEventListener('click', copyLink);
  $('#prev').addEventListener('click', () => step(-1));
  $('#next').addEventListener('click', () => step(1));
  $('#finder-close').addEventListener('click', () => $('#finder').close());
  $('#finder').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  addEventListener('popstate', () => { resolveRoute(); renderAll(true); });
  addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || $('#finder').open) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1);
  });
  let sx = 0, sy = 0;
  stageEl.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  stageEl.addEventListener('touchend', (e) => {
    if (e.target.closest('[data-noswipe],input,select,canvas')) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) > 70 && Math.abs(dy) < Math.abs(dx) * .6) step(dx < 0 ? 1 : -1);
  }, { passive: true });
  resolveRoute();
  renderAll(false);
}
boot();
