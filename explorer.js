// GI Explorer: the GI structure (network.json) with upcoming events (events.json), searchable.
// Search narrows the structure in place; results always show where they belong.

const XCONFIG = Object.freeze({
  networkUrl: 'network.json',
  eventsUrl: 'events.json',
  queryParam: 'q',
  // Matches inside a word ("sicherheit" in "Informationssicherheit") only for longer terms,
  // so "ki" does not find "Wiki".
  minInnerMatch: 4,
  unitEventsPreview: 3,
  sectionEventsPreview: 10,
  inputDelay: 120,
  // Shown under the empty search field as clickable starting points (one per kind of search).
  examples: ['KI', 'RE', 'Sicherheit', 'Aachen'],
});

const x = {
  q: document.getElementById('q'),
  searchForm: document.getElementById('searchForm'),
  summary: document.getElementById('summary'),
  examples: document.getElementById('examples'),
  helpOpen: document.getElementById('helpOpen'),
  helpPanel: document.getElementById('helpPanel'),
  helpTitle: document.getElementById('helpTitle'),
  helpClose: document.getElementById('helpClose'),
  helpBody: document.getElementById('helpBody'),
  loading: document.getElementById('loading'),
  fbSection: document.getElementById('fbSection'),
  fbSub: document.getElementById('fbSub'),
  fbList: document.getElementById('fbList'),
  unitSection: document.getElementById('unitSection'),
  unitList: document.getElementById('unitList'),
  rgSection: document.getElementById('rgSection'),
  rgSub: document.getElementById('rgSub'),
  rgList: document.getElementById('rgList'),
  grSection: document.getElementById('grSection'),
  grSub: document.getElementById('grSub'),
  grList: document.getElementById('grList'),
  roleHint: document.getElementById('roleHint'),
  evSection: document.getElementById('evSection'),
  evList: document.getElementById('evList'),
  emptyState: document.getElementById('emptyState'),
  closedNote: document.getElementById('closedNote'),
  sourceNote: document.getElementById('sourceNote'),
};

const xstate = {
  q: '',
  browseOpen: new Set(), // without search: expanded Fachbereiche / Länder ("fb:KI", "land:Bayern")
  searchClosed: new Set(), // with search: everything starts expanded; these were collapsed by hand
  openUnits: new Set(), // expanded groups, per occurrence ("KI/fg-kdml")
  moreEvents: new Set(), // "+ N weitere Termine" was clicked
  allSectionEvents: false,
  showClosed: false,
  autoOpenedFor: null, // query for which a single result was opened automatically
};

let net = null;
let events = [];
const fbById = new Map();
const unitsByFb = new Map();
const rgByLand = new Map();
const eventsByTarget = new Map(); // target id (FB id, unit id, RG id) -> events
let helpOpener = null;

// ---------- data ----------

function urlKey(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, '') + u.pathname).replace(/\/+$/, '').toLowerCase();
  } catch (error) {
    return '';
  }
}

// Events link to the unit whose website address is the longest prefix of the event address,
// e.g. fb-ki.gi.de/kdml/… -> FG KDML rather than FB KI. Events on gi.de itself stay unlinked.
function linkEvents() {
  const targets = [];
  for (const fb of net.fachbereiche) targets.push({ key: urlKey(fb.url), id: fb.id });
  for (const unit of net.units) targets.push({ key: urlKey(unit.url), id: unit.id });
  for (const rg of net.regionalgruppen) targets.push({ key: urlKey(rg.url), id: rg.id });

  for (const event of events) {
    const key = urlKey(event.url);
    let bestLength = 0;
    let best = [];
    for (const target of targets) {
      if (!target.key || target.key.length < bestLength) continue;
      const fits = key === target.key || key.startsWith(`${target.key}/`);
      if (!fits) continue;
      if (target.key.length > bestLength) {
        bestLength = target.key.length;
        best = [];
      }
      best.push(target.id);
    }
    event.linkedTo = [...new Set(best)];
    for (const id of event.linkedTo) {
      if (!eventsByTarget.has(id)) eventsByTarget.set(id, []);
      eventsByTarget.get(id).push(event);
    }
  }
}

function eventsOf(id) {
  return eventsByTarget.get(id) || [];
}

function uniqueSorted(list) {
  return [...new Set(list)].sort(compareEvents);
}

function fbEvents(fbId) {
  return uniqueSorted([...eventsOf(fbId), ...(unitsByFb.get(fbId) || []).flatMap((unit) => eventsOf(unit.id))]);
}

function landEvents(land) {
  return uniqueSorted((rgByLand.get(land) || []).flatMap((rg) => eventsOf(rg.id)));
}

function visibleUnit(unit) {
  return xstate.showClosed || !unit.closed;
}

// ---------- matching ----------

// Lowercase and strip accents without changing the length, so match positions map back
// onto the original text for highlighting.
function fold(text) {
  return String(text || '').toLowerCase()
    .replace(/[äàáâ]/g, 'a').replace(/[öòóô]/g, 'o').replace(/[üùúû]/g, 'u')
    .replace(/[éèê]/g, 'e').replace(/ß/g, 's');
}

// Each word with its variants: "kuenstliche" also tries "kunstliche".
function queryWords(query) {
  return fold(query).split(/[^a-z0-9]+/).filter(Boolean)
    .map((word) => [...new Set([word, word.replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u')])]);
}

function isWordChar(ch) {
  return /[a-z0-9]/.test(ch || '');
}

// Terms of one or two letters ("KI", "RE") must be a whole word, otherwise "re" would match
// every "Regionalgruppe" and "Rechtsinformatik".
function isShortTerm(variant) {
  return variant.length <= 2;
}

// 2 = a word starts with the term, 1 = inside a word (long terms only), 0 = no match.
function matchQuality(text, variants) {
  const folded = fold(text);
  let best = 0;
  for (const variant of variants) {
    for (let i = folded.indexOf(variant); i >= 0; i = folded.indexOf(variant, i + 1)) {
      const startsWord = !isWordChar(folded[i - 1]);
      if (startsWord && isShortTerm(variant) && isWordChar(folded[i + variant.length])) continue;
      if (startsWord) return 2;
      if (variant.length >= XCONFIG.minInnerMatch) best = 1;
    }
  }
  return best;
}

function compact(text) {
  return fold(text).replace(/[^a-z0-9]/g, '');
}

// own: the entity's own name and abbreviations; context: where it belongs (Fachbereich, Land, type).
// Every search word must match somewhere. ownHit = at least one word matched the entity itself.
function scoreEntity(own, context, words, acronyms = []) {
  if (!words.length) return null;
  const query = words.map((variants) => variants[0]).join('');
  const exactAcronym = acronyms.some((acronym) => compact(acronym) === query);
  let score = exactAcronym ? 100 : 0;
  let ownHit = exactAcronym;
  for (const variants of words) {
    const ownQuality = Math.max(0, ...own.map((field) => matchQuality(field, variants)));
    if (ownQuality) {
      score += ownQuality === 2 ? 20 : 10;
      ownHit = true;
      continue;
    }
    const contextQuality = Math.max(0, ...context.map((field) => matchQuality(field, variants)));
    if (contextQuality) {
      score += 3;
      continue;
    }
    if (!exactAcronym) return null;
  }
  if (own.length && fold(own[0]).startsWith(words[0][0])) score += 15;
  return { score, ownHit };
}

function scoreUnit(unit, words) {
  const fbNames = unit.fachbereiche.flatMap((id) => [fbById.get(id).name, id]);
  return scoreEntity([unit.name, ...unit.acronyms], [...fbNames, net.types[unit.type]], words, unit.acronyms);
}

function scoreRg(rg, words) {
  return scoreEntity([rg.name, rg.acronym], [rg.land, net.types.RG], words, [rg.acronym]);
}

function scoreEvent(event, words) {
  return scoreEntity([event.title, placeLabel(event), event.category || ''], [], words);
}

function highlight(text, words) {
  const fragment = document.createDocumentFragment();
  if (!words.length) {
    fragment.append(text);
    return fragment;
  }
  const folded = fold(text);
  const ranges = [];
  for (const variants of words) {
    for (const variant of variants) {
      for (let i = folded.indexOf(variant); i >= 0; i = folded.indexOf(variant, i + 1)) {
        const startsWord = !isWordChar(folded[i - 1]);
        if (startsWord && isShortTerm(variant) && isWordChar(folded[i + variant.length])) continue;
        if (startsWord || variant.length >= XCONFIG.minInnerMatch) ranges.push([i, i + variant.length]);
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let pos = 0;
  for (const [start, end] of ranges) {
    if (end <= pos) continue;
    const from = Math.max(start, pos);
    if (from > pos) fragment.append(text.slice(pos, from));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(from, end);
    fragment.append(mark);
    pos = end;
  }
  if (pos < text.length) fragment.append(text.slice(pos));
  return fragment;
}

// ---------- search results ----------

// A Fachbereich that matches itself ("KI") is shown as in the structure, with all its groups.
// Every other matching group is listed once, with its place in the structure as context.
function search(words) {
  const unitScores = new Map();
  let hiddenClosed = 0;
  for (const unit of net.units) {
    const result = scoreUnit(unit, words);
    if (!result || !result.ownHit) continue;
    if (!visibleUnit(unit)) {
      hiddenClosed += 1;
      continue;
    }
    unitScores.set(unit.id, result.score);
  }

  const fachbereiche = net.fachbereiche
    .map((fb) => ({ fb, result: scoreEntity([fb.name, fb.id], [], words) }))
    .filter(({ result }) => result && result.ownHit)
    .sort((a, b) => b.result.score - a.result.score || a.fb.name.localeCompare(b.fb.name, 'de'))
    .map(({ fb }) => fb);
  const shownFb = new Set(fachbereiche.map((fb) => fb.id));

  const units = net.units
    .filter((unit) => unitScores.has(unit.id) && !unit.fachbereiche.some((id) => shownFb.has(id)))
    .sort((a, b) => unitScores.get(b.id) - unitScores.get(a.id) || byActivity(a, b));

  const rgScores = new Map();
  for (const rg of net.regionalgruppen) {
    const result = scoreRg(rg, words);
    if (result) rgScores.set(rg.id, result.score);
  }
  const regional = net.regionalgruppen
    .filter((rg) => rgScores.has(rg.id))
    .sort((a, b) => rgScores.get(b.id) - rgScores.get(a.id) || a.name.localeCompare(b.name, 'de'));

  // Events: the title matches, or the event belongs to something that matched.
  const matched = new Set([...unitScores.keys(), ...rgScores.keys(), ...shownFb]);
  for (const fbId of shownFb) for (const unit of unitsByFb.get(fbId) || []) matched.add(unit.id);
  const eventHits = events.filter((event) => {
    const own = scoreEvent(event, words);
    return (own && own.ownHit) || event.linkedTo.some((id) => matched.has(id));
  });

  // Further committees: word starts only, so "schule" does not pull in every "Hochschule".
  const bodyFields = (body) => [body.name, body.description, ...body.links.map((link) => link.label)];
  const bodies = net.gremien.bodies
    .filter((body) => words.every((variants) => bodyFields(body).some((field) => matchQuality(field, variants) === 2)))
    .map((body) => ({ body, result: scoreEntity(bodyFields(body), [], words) }))
    .filter(({ result }) => result && result.ownHit)
    .sort((a, b) => b.result.score - a.result.score)
    .map(({ body }) => body);

  // Role paths ("Ich unterrichte Informatik an einer Schule") whose text fits the search.
  const roles = net.guide.roles.filter((role) => {
    const result = scoreEntity([role.who, role.what], [], words);
    return result && result.ownHit;
  });

  return { fachbereiche, units, regional, bodies, roles, events: eventHits, hiddenClosed };
}

// No hit: try parts of long words ("Quantenkrypto" -> "Quanten", "krypto").
function fragmentSuggestions(query) {
  const suggestions = [];
  const seen = new Set();
  const suggested = new Set();
  for (const word of fold(query).split(/[^a-z0-9]+/).filter((w) => w.length >= 6)) {
    const fragments = [];
    for (let len = word.length - 1; len >= 4; len--) fragments.push(word.slice(0, len), word.slice(word.length - len));
    for (const fragment of fragments) {
      if (seen.has(fragment)) continue;
      const words = [[fragment]];
      const units = net.units.filter((unit) => visibleUnit(unit) && (scoreUnit(unit, words) || {}).ownHit);
      if (!units.length || units.every((unit) => suggested.has(unit.id))) continue;
      units.forEach((unit) => suggested.add(unit.id));
      seen.add(fragment);
      suggestions.push({ fragment, units });
      if (suggestions.length >= 4) return suggestions;
    }
  }
  return suggestions;
}

// ---------- rendering helpers ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function nextEventMeta(list) {
  if (!list.length) return null;
  const span = el('span', 'x-next');
  span.append(el('span', 'x-next-dot'), `nächster Termin ${formatDate(list[0])}`);
  if (list.length > 1) span.append(` · ${plural(list.length, 'Termin', 'Termine')}`);
  return span;
}

function metaLine(parts) {
  const meta = el('span', 'x-meta');
  parts.filter(Boolean).forEach((part, index) => {
    if (index) meta.append(el('span', 'x-sep', '·'));
    meta.append(part);
  });
  return meta;
}

function isOpen(key, searching) {
  return searching ? !xstate.searchClosed.has(key) : xstate.browseOpen.has(key);
}

function toggle(key, searching) {
  const set = searching ? xstate.searchClosed : xstate.browseOpen;
  if (set.has(key)) set.delete(key);
  else set.add(key);
}

// Expandable row: a button with chevron, name (+ abbreviation) and a meta line.
function rowButton({ key, open, controls, name, acronym, meta, words, onToggle }) {
  const button = el('button', 'x-row');
  button.type = 'button';
  button.dataset.key = key;
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-controls', controls);
  const chevron = el('span', 'x-chevron');
  chevron.setAttribute('aria-hidden', 'true');
  const main = el('span', 'x-row-main');
  const title = el('span', 'x-name');
  title.append(highlight(name, words));
  if (acronym && compact(acronym) !== compact(name)) {
    const acr = el('span', 'x-acr');
    acr.append(highlight(acronym, words));
    title.append(' ', acr);
  }
  main.append(title);
  if (meta && meta.childNodes.length) main.append(meta);
  button.append(chevron, main);
  button.addEventListener('click', onToggle);
  return button;
}

function externalLink(href, label, className) {
  const link = el('a', className);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.append(label);
  const hidden = el('span', 'visually-hidden', ' (öffnet in neuem Tab)');
  link.append(hidden, externalIcon());
  return link;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (error) {
    return url;
  }
}

function eventList(list, key, preview) {
  const wrap = document.createDocumentFragment();
  const showAll = xstate.moreEvents.has(key);
  const ul = el('ul', 'x-events');
  for (const event of showAll ? list : list.slice(0, preview)) {
    const li = el('li');
    li.append(eventLink(event));
    ul.append(li);
  }
  wrap.append(ul);
  if (list.length > preview) {
    const more = el('button', 'x-more', showAll ? 'Weniger Termine anzeigen' : `+ ${list.length - preview} weitere Termine`);
    more.type = 'button';
    more.dataset.key = `more:${key}`;
    more.addEventListener('click', () => {
      if (showAll) xstate.moreEvents.delete(key);
      else xstate.moreEvents.add(key);
      rerender(more.dataset.key);
    });
    wrap.append(more);
  }
  return wrap;
}

function helpButton(code, label) {
  const button = el('button', 'x-q', '?');
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => openHelp(`guide-${code}`, button));
  return button;
}

// ---------- groups ----------

const TYPE_ARTICLE = { FB: 'ein', FG: 'eine', FA: 'ein', AK: 'ein', RG: 'eine', GR: 'ein' };
const TYPE_NAME = { FB: 'Fachbereich', GR: 'Gremium' };

function typeName(code) {
  return net.types[code] || TYPE_NAME[code] || code;
}

// [?] after a type word; opens the explanation in the help panel.
function typeHelpButton(code) {
  return helpButton(code, `Was ist ${TYPE_ARTICLE[code] || 'ein'} ${typeName(code)}?`);
}

// "Arbeitskreis [?]" – the word plus its explanation button, kept on one line.
function typeWithHelp(code) {
  const span = el('span', 'x-nowrap', typeName(code));
  span.append(typeHelpButton(code));
  return span;
}

// "Graphische Datenverarbeitung, Mensch-Computer-Interaktion" / "Bayern"
function placeInStructure(unit) {
  if (unit.type === 'RG') return unit.land;
  return unit.fachbereiche.map((id) => fbById.get(id).name).join(', ');
}

function unitDetails(unit, context, key, inTree) {
  const body = el('div', 'x-body');
  body.id = `body-${key.replace(/[^a-zA-Z0-9-]/g, '_')}`;

  // Inside the structure the own Fachbereich is obvious; only the others need mentioning.
  const others = inTree && unit.type !== 'RG' ? unit.fachbereiche.filter((id) => id !== context) : [];
  if (others.length) {
    const line = el('p', 'x-parents');
    line.append(others.length > 1 ? 'Auch in den Fachbereichen ' : 'Auch im Fachbereich ');
    others.forEach((id, index) => {
      if (index) line.append(index === others.length - 1 ? ' und ' : ', ');
      const jump = el('button', 'x-inline-link', fbById.get(id).name);
      jump.type = 'button';
      jump.addEventListener('click', () => jumpToUnit(unit, id));
      line.append(jump);
    });
    body.append(line);
  }

  if (unit.closed) {
    body.append(el('p', 'x-closed', `Aufgelöst${unit.closedNote ? ` (${unit.closedNote})` : ''}.`));
  }

  const list = eventsOf(unit.id);
  if (list.length) {
    body.append(el('h4', 'x-subhead', 'Nächste Termine'), eventList(list, key, XCONFIG.unitEventsPreview));
  }

  const actions = el('p', 'x-actions');
  if (unit.url) {
    actions.append(externalLink(unit.url, 'Website', 'x-btn'));
  } else {
    // No own website on gi.de: the group is listed on its Fachbereich's pages, so link there.
    const fb = fbById.get(unit.type === 'RG' ? null : (inTree ? context : unit.fachbereiche[0]));
    if (fb && fb.url) {
      const link = externalLink(fb.url, `Fachbereich ${fb.name}`, 'x-btn');
      link.title = 'Keine eigene Website angegeben – zur Website des Fachbereichs';
      actions.append(link);
    }
  }
  if ((unit.type === 'FG' || unit.type === 'RG') && !unit.closed && net.guide.joinUrl) {
    actions.append(externalLink(net.guide.joinUrl, 'Beitreten', 'x-btn x-btn-primary'));
  }
  body.append(actions);
  return body;
}

// inTree: shown inside its Fachbereich / Land (place is implied); otherwise in a result list.
function unitRow(unit, context, words, inTree) {
  const key = `${context}/${unit.id}`;
  const open = xstate.openUnits.has(key);
  const li = el('li', `x-node x-unit${unit.closed ? ' is-closed' : ''}`);
  const bodyId = `body-${key.replace(/[^a-zA-Z0-9-]/g, '_')}`;
  const parts = [nextEventMeta(eventsOf(unit.id)), unit.closed ? el('span', 'x-tag', 'aufgelöst') : null];
  // In a result list the row says what it is and where it belongs; the [?] is a button of its own,
  // so this line sits outside the row button (buttons cannot contain buttons).
  const outside = inTree ? null : metaLine([typeWithHelp(unit.type), placeInStructure(unit), ...parts]);
  const row = rowButton({
    key: `row:${key}`,
    open,
    controls: bodyId,
    name: unit.name,
    acronym: unit.short,
    meta: inTree ? metaLine(parts) : null,
    words,
    onToggle: () => {
      if (xstate.openUnits.has(key)) xstate.openUnits.delete(key);
      else xstate.openUnits.add(key);
      syncHash(xstate.openUnits.has(key) ? unit.id : null);
      rerender(`row:${key}`);
    },
  });
  li.append(row);
  if (outside) {
    li.classList.add('has-outside-meta');
    outside.classList.add('x-row-meta');
    // The line belongs to the row: a click on it (not on the [?]) opens the row too.
    outside.addEventListener('click', (event) => {
      if (!event.target.closest('button, a')) row.click();
    });
    li.append(outside);
  }
  if (open) li.append(unitDetails(unit, context, key, inTree));
  return li;
}

function typedGroups(units, context, words) {
  const fragment = document.createDocumentFragment();
  const order = [['FG', 'Fachgruppen'], ['FA', 'Fachausschüsse'], ['AK', 'Arbeitskreise']];
  for (const [type, label] of order) {
    const ofType = units.filter((unit) => unit.type === type);
    if (!ofType.length) continue;
    const heading = el('h3', 'x-subhead', label);
    heading.append(typeHelpButton(type));
    fragment.append(heading);
    const ul = el('ul', 'x-list');
    for (const unit of ofType) ul.append(unitRow(unit, context, words, true));
    fragment.append(ul);
  }
  return fragment;
}

// Groups with upcoming events first, then alphabetical.
function byActivity(a, b) {
  const ea = eventsOf(a.id)[0];
  const eb = eventsOf(b.id)[0];
  if (ea && eb) return ea.start - eb.start;
  if (ea || eb) return ea ? -1 : 1;
  return a.name.localeCompare(b.name, 'de');
}

function fbRow(fb, words, searching) {
  const key = `fb:${fb.id}`;
  const open = isOpen(key, searching);
  const all = (unitsByFb.get(fb.id) || []).filter(visibleUnit);
  const li = el('li', 'x-node x-fb');
  const bodyId = `body-fb-${fb.id}`;
  li.append(rowButton({
    key: `row:${key}`,
    open,
    controls: bodyId,
    name: fb.name,
    acronym: '',
    meta: metaLine([plural(all.length, 'Gruppe', 'Gruppen'), nextEventMeta(fbEvents(fb.id))]),
    words,
    onToggle: () => {
      toggle(key, searching);
      rerender(`row:${key}`);
    },
  }));
  if (!open) return li;

  const body = el('div', 'x-body x-fb-body');
  body.id = bodyId;
  const direct = eventsOf(fb.id);
  if (direct.length) {
    body.append(el('h3', 'x-subhead', 'Termine des Fachbereichs'), eventList(direct, key, XCONFIG.unitEventsPreview));
  }
  body.append(typedGroups(all.slice().sort(byActivity), fb.id, words));
  if (fb.url) {
    const line = el('p', 'x-fb-link');
    line.append(externalLink(fb.url, 'Website des Fachbereichs', 'x-link'));
    body.append(line);
  }
  li.append(body);
  return li;
}

function landRow(land) {
  const key = `land:${land}`;
  const open = isOpen(key, false);
  const all = rgByLand.get(land) || [];
  const li = el('li', 'x-node x-fb');
  const bodyId = `body-land-${land.replace(/[^a-zA-Z0-9]/g, '_')}`;
  li.append(rowButton({
    key: `row:${key}`,
    open,
    controls: bodyId,
    name: land,
    acronym: '',
    meta: metaLine([plural(all.length, 'Regionalgruppe', 'Regionalgruppen'), nextEventMeta(landEvents(land))]),
    words: [],
    onToggle: () => {
      toggle(key, false);
      rerender(`row:${key}`);
    },
  }));
  if (!open) return li;
  const body = el('div', 'x-body x-fb-body');
  body.id = bodyId;
  const ul = el('ul', 'x-list');
  for (const rg of all.slice().sort(byActivity)) ul.append(unitRow(rg, `RG-${land}`, [], true));
  body.append(ul);
  li.append(body);
  return li;
}

// ---------- further committees (Beiräte incl. Junge GI, Leitung, Netzwerk) ----------

function bodyRow(body, words) {
  const key = `gr/${body.id}`;
  const open = xstate.openUnits.has(key);
  const li = el('li', 'x-node x-unit');
  const bodyId = `body-${key.replace(/[^a-zA-Z0-9-]/g, '_')}`;
  li.append(rowButton({
    key: `row:${key}`,
    open,
    controls: bodyId,
    name: body.name,
    acronym: '',
    meta: body.description ? metaLine([wrapText(highlight(body.description, words))]) : null,
    words,
    onToggle: () => {
      if (xstate.openUnits.has(key)) xstate.openUnits.delete(key);
      else xstate.openUnits.add(key);
      syncHash(xstate.openUnits.has(key) ? body.id : null);
      rerender(`row:${key}`);
    },
  }));
  if (!open) return li;

  const details = el('div', 'x-body');
  details.id = bodyId;
  // The role paths this body belongs to, in the words of the material ("Ich bin Professorin …").
  const roles = net.guide.roles.filter((role) => body.roles.includes(role.id));
  if (roles.length) {
    const line = el('p', 'x-parents');
    line.append('Passt, wenn: ');
    roles.forEach((role, index) => {
      if (index) line.append(' · ');
      line.append(roleButton(role));
    });
    details.append(line);
  }
  const actions = el('p', 'x-actions');
  for (const link of body.links) {
    actions.append(externalLink(link.url, body.links.length === 1 ? 'Website' : link.label, 'x-btn'));
  }
  details.append(actions);
  li.append(details);
  return li;
}

// A highlighted text as one inline element (in a flex line every text piece would be spaced apart).
function wrapText(fragment) {
  const span = el('span');
  span.append(fragment);
  return span;
}

// Opens the role path in the help panel.
function roleButton(role) {
  const button = el('button', 'x-inline-link', role.who);
  button.type = 'button';
  button.addEventListener('click', () => openHelp(`guide-role-${role.id}`, button));
  return button;
}

function renderRoleHint(roles) {
  x.roleHint.replaceChildren();
  x.roleHint.hidden = !roles.length;
  if (!roles.length) return;
  x.roleHint.append(roles.length > 1 ? 'Passende Einstiege: ' : 'Passender Einstieg: ');
  roles.forEach((role, index) => {
    if (index) x.roleHint.append(' · ');
    x.roleHint.append(roleButton(role));
  });
}

// ---------- page ----------

function render() {
  const words = queryWords(xstate.q);
  const searching = words.length > 0;
  const result = searching ? search(words) : null;

  for (const list of [x.fbList, x.unitList, x.rgList, x.grList, x.evList, x.emptyState]) list.replaceChildren();

  // A single matching group opens right away: that is what the person was looking for.
  if (searching && xstate.autoOpenedFor !== xstate.q) {
    xstate.autoOpenedFor = xstate.q;
    const single = [...result.units, ...result.regional, ...result.bodies];
    if (!result.fachbereiche.length && single.length === 1) {
      xstate.openUnits.add(single[0].type === 'GR' ? `gr/${single[0].id}` : `search/${single[0].id}`);
    }
  }

  if (searching) {
    for (const fb of result.fachbereiche) x.fbList.append(fbRow(fb, words, true));
    for (const unit of result.units) x.unitList.append(unitRow(unit, 'search', words, false));
    for (const rg of result.regional) x.rgList.append(unitRow(rg, 'search', words, false));
    for (const body of result.bodies) x.grList.append(bodyRow(body, words));
    renderSectionEvents(result.events);
  } else {
    for (const fb of net.fachbereiche) x.fbList.append(fbRow(fb, words, false));
    for (const land of rgByLand.keys()) x.rgList.append(landRow(land));
    for (const body of net.gremien.bodies) x.grList.append(bodyRow(body, words));
    for (const overview of net.gremien.overviews) {
      const li = el('li', 'x-overview');
      li.append(externalLink(overview.url, `${overview.label} auf gi.de`, 'x-link'));
      x.grList.append(li);
    }
    renderSectionEvents([]);
    x.evList.append(mapEntry());
  }

  // Section subtitles explain the structure while browsing; in results they are noise.
  x.fbSub.hidden = searching;
  x.rgSub.hidden = searching;
  x.grSub.hidden = searching;
  renderRoleHint(searching ? result.roles : []);
  x.fbSection.hidden = !x.fbList.childElementCount;
  x.unitSection.hidden = !x.unitList.childElementCount;
  x.rgSection.hidden = !x.rgList.childElementCount;
  x.grSection.hidden = !x.grList.childElementCount;
  x.evSection.hidden = !x.evList.childElementCount;

  const nothing = searching && !result.roles.length
    && [x.fbSection, x.unitSection, x.rgSection, x.grSection, x.evSection].every((s) => s.hidden);
  x.emptyState.hidden = !nothing;
  if (nothing) renderEmpty();

  renderSummary(result);
  renderClosedNote(result);
}

// Overview: the events are not listed here, the entry leads to the event map.
function mapEntry() {
  const li = el('li', 'x-node');
  const link = el('a', 'x-row x-row-link');
  link.href = 'index.html';
  const arrow = el('span', 'x-chevron');
  arrow.setAttribute('aria-hidden', 'true');
  const main = el('span', 'x-row-main');
  main.append(el('span', 'x-name', 'Veranstaltungskarte'));
  link.append(arrow, main);
  li.append(link);
  return li;
}

function renderSectionEvents(list) {
  const preview = xstate.allSectionEvents ? list.length : XCONFIG.sectionEventsPreview;
  for (const event of list.slice(0, preview)) {
    const li = el('li');
    li.append(eventLink(event));
    x.evList.append(li);
  }
  const next = x.evList.nextElementSibling;
  if (next && next.classList.contains('x-more')) next.remove();
  if (list.length > XCONFIG.sectionEventsPreview) {
    const more = el('button', 'x-more', xstate.allSectionEvents ? 'Weniger Termine anzeigen' : `Alle ${list.length} Termine anzeigen`);
    more.type = 'button';
    more.dataset.key = 'more:section';
    more.addEventListener('click', () => {
      xstate.allSectionEvents = !xstate.allSectionEvents;
      rerender('more:section');
    });
    x.evList.after(more);
  }
}

function renderSummary(result) {
  x.summary.replaceChildren();
  x.examples.replaceChildren();
  x.examples.hidden = Boolean(result);
  x.summary.hidden = !result;
  if (!result) {
    x.examples.append('z. B. ');
    XCONFIG.examples.forEach((example, index) => {
      if (index) x.examples.append(' · ');
      const button = el('button', 'x-inline-link x-example', example);
      button.type = 'button';
      button.addEventListener('click', () => setQuery(example));
      x.examples.append(button);
    });
    return;
  }
  const parts = [];
  if (result.fachbereiche.length) parts.push(plural(result.fachbereiche.length, 'Fachbereich', 'Fachbereiche'));
  if (result.units.length) parts.push(plural(result.units.length, 'Gruppe', 'Gruppen'));
  if (result.regional.length) parts.push(plural(result.regional.length, 'Regionalgruppe', 'Regionalgruppen'));
  if (result.bodies.length) parts.push(plural(result.bodies.length, 'weiteres Gremium', 'weitere Gremien'));
  if (result.events.length) {
    const jump = el('a', 'x-summary-link', plural(result.events.length, 'Termin', 'Termine'));
    jump.href = '#evSection';
    parts.push(jump);
  }
  if (!parts.length) {
    x.summary.textContent = 'Keine Treffer';
    return;
  }
  parts.forEach((part, index) => {
    if (index) x.summary.append(' · ');
    x.summary.append(part);
  });
}

function renderClosedNote(result) {
  x.closedNote.replaceChildren();
  const hidden = result ? result.hiddenClosed : net.units.filter((unit) => unit.closed).length;
  const show = xstate.showClosed;
  if (!hidden && !show) {
    x.closedNote.hidden = true;
    return;
  }
  x.closedNote.hidden = false;
  const button = el('button', 'x-inline-link', show ? 'ausblenden' : 'anzeigen');
  button.type = 'button';
  button.dataset.key = 'closed';
  button.addEventListener('click', () => {
    xstate.showClosed = !xstate.showClosed;
    rerender('closed');
  });
  x.closedNote.append(show ? 'Aufgelöste Gruppen werden angezeigt · ' : `${plural(hidden, 'aufgelöste Gruppe', 'aufgelöste Gruppen')} ausgeblendet · `, button);
}

function renderEmpty() {
  const text = el('p', 'x-empty-title');
  text.append('Keine Gruppe und keine Veranstaltung zu „', el('strong', '', xstate.q.trim()), '“.');
  x.emptyState.append(text);

  const suggestions = fragmentSuggestions(xstate.q);
  if (suggestions.length) {
    x.emptyState.append(el('p', 'x-empty-hint', 'Ähnliche Namen mit Wortteilen:'));
    const ul = el('ul', 'x-suggestions');
    for (const { fragment, units } of suggestions) {
      const li = el('li');
      const button = el('button', 'x-inline-link', `„${fragment}“`);
      button.type = 'button';
      button.addEventListener('click', () => setQuery(fragment));
      const names = units.slice(0, 3).map((unit) => unit.name).join(', ');
      li.append(button, ` – ${names}${units.length > 3 ? ` und ${units.length - 3} weitere` : ''}`);
      ul.append(li);
    }
    x.emptyState.append(ul);
  }
  const reset = el('button', 'x-btn', 'Alle Fachbereiche anzeigen');
  reset.type = 'button';
  reset.addEventListener('click', () => setQuery(''));
  const actions = el('p', 'x-actions');
  actions.append(reset);
  x.emptyState.append(actions);
}

// Was the last interaction a pointer (mouse, finger)? Then re-focusing after a re-render must not
// show a focus ring; keyboard users keep theirs.
let lastInputWasPointer = false;
document.addEventListener('pointerdown', () => { lastInputWasPointer = true; }, true);
document.addEventListener('keydown', () => { lastInputWasPointer = false; }, true);

// Re-render and keep focus on the element the user was using.
function rerender(focusKey) {
  const active = document.activeElement;
  const key = focusKey || (active && active.dataset ? active.dataset.key : null);
  render();
  if (key) {
    const target = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (target) target.focus({ preventScroll: true, focusVisible: !lastInputWasPointer });
  }
}

// ---------- navigation ----------

function setQuery(value, { updateInput = true } = {}) {
  xstate.q = value;
  xstate.searchClosed.clear();
  xstate.allSectionEvents = false;
  if (updateInput) x.q.value = value;
  syncQueryParam();
  render();
}

function syncQueryParam() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (xstate.q.trim()) params.set(XCONFIG.queryParam, xstate.q.trim());
    else params.delete(XCONFIG.queryParam);
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  } catch (error) {
    // History access can be blocked in sandboxed embeds; the page works without it.
  }
}

function syncHash(unitId) {
  try {
    const url = `${window.location.pathname}${window.location.search}${unitId ? `#${unitId}` : ''}`;
    window.history.replaceState(null, '', url);
  } catch (error) {
    // see syncQueryParam
  }
}

function findUnit(id) {
  return net.units.find((unit) => unit.id === id) || net.regionalgruppen.find((rg) => rg.id === id) || null;
}

// Open a group inside a given Fachbereich (or its Land) in the structure and bring it into view.
function jumpToUnit(unit, fbId) {
  if (xstate.q) setQuery('');
  const context = unit.type === 'RG' ? `RG-${unit.land}` : fbId;
  xstate.browseOpen.add(unit.type === 'RG' ? `land:${unit.land}` : `fb:${fbId}`);
  const occKey = `${context}/${unit.id}`;
  xstate.openUnits.add(occKey);
  render();
  const row = document.querySelector(`[data-key="${CSS.escape(`row:${occKey}`)}"]`);
  if (row) {
    row.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    row.focus({ preventScroll: true });
  }
}

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Arrow keys move between rows; from the first row, up returns to the search field.
function rowButtons() {
  return [...document.querySelectorAll('#main .x-row')].filter((button) => button.offsetParent !== null);
}

function onKeydown(event) {
  const target = event.target;
  const typing = target === x.q || target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);

  if (event.key === '/' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    x.q.focus();
    x.q.select();
    return;
  }
  if (event.key === 'Escape') {
    if (!x.helpPanel.hidden) {
      closeHelp();
      return;
    }
    if (target === x.q && x.q.value) {
      event.preventDefault();
      setQuery('');
    }
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  if (target === x.q && event.key === 'ArrowDown') {
    const first = rowButtons()[0];
    if (first) {
      event.preventDefault();
      first.focus();
    }
    return;
  }
  if (!target.classList || !target.classList.contains('x-row')) return;
  const rows = rowButtons();
  const index = rows.indexOf(target);
  if (index < 0) return;
  event.preventDefault();
  if (event.key === 'ArrowDown' && rows[index + 1]) rows[index + 1].focus();
  if (event.key === 'ArrowUp') (rows[index - 1] || x.q).focus();
}

// ---------- help panel ----------

function buildHelp() {
  const guide = net.guide;
  const counts = {
    FB: net.fachbereiche.length,
    FG: net.units.filter((u) => u.type === 'FG' && !u.closed).length,
    AK: net.units.filter((u) => u.type === 'AK' && !u.closed).length,
    FA: net.units.filter((u) => u.type === 'FA' && !u.closed).length,
    RG: net.regionalgruppen.length,
  };

  const body = x.helpBody;
  body.replaceChildren();
  if (guide.intro) body.append(el('p', 'x-help-intro', guide.intro));

  for (const axis of guide.axes) {
    const block = el('section', 'x-axis');
    const title = el('h3', 'x-axis-title', axis.title);
    // The third axis (Rolle: Beiräte, …) is what the [?] after "Weitere Gremien" explains.
    if (axis === guide.axes[2]) {
      title.id = 'guide-GR';
      title.tabIndex = -1;
    }
    block.append(title, el('p', 'x-axis-text', axis.text));
    const dl = el('dl', 'x-terms');
    for (const item of axis.items) {
      const dt = el('dt', '', item.term);
      dt.id = `guide-${item.count || item.term.replace(/[^a-zA-Z]/g, '')}`;
      dt.tabIndex = -1;
      const dd = el('dd', '', item.text);
      if (item.count && counts[item.count] !== undefined) dd.append(el('span', 'x-count', ` · ${counts[item.count]} in der GI`));
      if (item.term.startsWith('Hochschulgruppe') && guide.hochschulLink) {
        dd.append(' · ', externalLink(guide.hochschulLink, 'Junge GI', 'x-link'));
      }
      dl.append(dt, dd);
    }
    block.append(dl);
    body.append(block);
  }

  if (guide.roles && guide.roles.length) {
    const roles = el('section', 'x-roles');
    roles.append(el('h3', 'x-help-heading', 'Wo fange ich an?'));
    for (const role of guide.roles) {
      const item = el('div', 'x-role');
      item.id = `guide-role-${role.id}`;
      item.tabIndex = -1;
      item.append(el('p', 'x-role-who', role.who), el('p', 'x-role-what', role.what));
      const links = el('ul', 'x-role-links');
      for (const [label, url] of role.links) {
        const li = el('li');
        li.append(externalLink(url, label, 'x-link'));
        links.append(li);
      }
      if (role.show) {
        const li = el('li');
        const button = el('button', 'x-inline-link', `${role.showLabel} ›`);
        button.type = 'button';
        button.addEventListener('click', () => followRole(role.show));
        li.append(button);
        links.append(li);
      }
      item.append(links);
      roles.append(item);
    }
    body.append(roles);
  }

  if (guide.gremien && guide.gremien.length) {
    const more = el('section', 'x-gremien');
    more.append(el('h3', 'x-help-heading', 'Weitere Gremien'));
    const ul = el('ul', 'x-role-links');
    for (const { label, url } of guide.gremien) {
      const li = el('li');
      li.append(externalLink(url, label, 'x-link'));
      ul.append(li);
    }
    more.append(ul);
    body.append(more);
  }

  if (guide.membershipUrl) {
    const join = el('p', 'x-actions');
    join.append(externalLink(guide.membershipUrl, 'Mitglied werden', 'x-btn x-btn-primary'));
    body.append(join);
  }
}

// A role's shortcut leads back into the structure.
function followRole(show) {
  if (window.matchMedia('(max-width: 899px)').matches) closeHelp({ restoreFocus: false });
  setQuery('');
  if (show.door === 'thema' && show.fb) {
    xstate.browseOpen.add(`fb:${show.fb}`);
    render();
    const row = document.querySelector(`[data-key="${CSS.escape(`row:fb:${show.fb}`)}"]`);
    if (row) {
      row.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      row.focus({ preventScroll: true });
    }
  } else if (show.door === 'ort') {
    x.rgSection.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  } else {
    x.q.focus();
  }
}

function openHelp(anchorId, opener) {
  helpOpener = opener || document.activeElement;
  x.helpPanel.hidden = false;
  document.body.classList.add('help-open');
  x.helpOpen.setAttribute('aria-expanded', 'true');
  const anchor = anchorId ? document.getElementById(anchorId) : null;
  if (anchor) {
    anchor.scrollIntoView({ block: 'center' });
    anchor.classList.remove('is-flash');
    void anchor.offsetWidth; // restart the highlight animation
    anchor.classList.add('is-flash');
    anchor.focus({ preventScroll: true });
  } else {
    x.helpBody.scrollTop = 0;
    x.helpTitle.focus();
  }
}

function closeHelp({ restoreFocus = true } = {}) {
  x.helpPanel.hidden = true;
  document.body.classList.remove('help-open');
  x.helpOpen.setAttribute('aria-expanded', 'false');
  if (restoreFocus && helpOpener && document.contains(helpOpener)) helpOpener.focus();
  helpOpener = null;
}

// ---------- start ----------

async function loadJson(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function start() {
  try {
    net = await loadJson(XCONFIG.networkUrl);
  } catch (error) {
    x.loading.textContent = 'Die Daten konnten nicht geladen werden. Bitte später erneut versuchen.';
    return;
  }
  try {
    const raw = await loadJson(XCONFIG.eventsUrl);
    events = prepareEvents(Array.isArray(raw) ? raw : []);
  } catch (error) {
    events = []; // The structure works without events; only dates are missing.
  }

  for (const fb of net.fachbereiche) {
    fbById.set(fb.id, fb);
    unitsByFb.set(fb.id, []);
  }
  for (const unit of net.units) for (const id of unit.fachbereiche) unitsByFb.get(id).push(unit);
  for (const list of unitsByFb.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  for (const rg of net.regionalgruppen) {
    if (!rgByLand.has(rg.land)) rgByLand.set(rg.land, []);
    rgByLand.get(rg.land).push(rg);
  }
  linkEvents();

  const [themeAxis, placeAxis] = net.guide.axes;
  x.fbSub.before(typeHelpButton('FB'), ' ');
  x.rgSub.before(typeHelpButton('RG'), ' ');
  x.grSub.before(typeHelpButton('GR'), ' ');
  if (net.guide.axes[2]) x.grSub.textContent = `· ${net.guide.axes[2].text.replace(/\.$/, '')}`;
  if (themeAxis) x.fbSub.textContent = `· ${themeAxis.text.replace(/\.$/, '')}`;
  if (placeAxis) x.rgSub.textContent = `· ${placeAxis.text.replace(/\.$/, '')}`;
  x.sourceNote.textContent = `Inoffizieller Prototyp · Quelle: ${net.source}${net.asOf ? `, Stand ${net.asOf}` : ''}`;
  buildHelp();

  x.loading.remove();
  const initial = new URLSearchParams(window.location.search).get(XCONFIG.queryParam) || '';
  x.q.value = initial;
  xstate.q = initial;
  render();

  const hashId = window.location.hash ? decodeURIComponent(window.location.hash.slice(1)) : '';
  const hashUnit = hashId ? findUnit(hashId) : null;
  const hashBody = hashId ? net.gremien.bodies.find((body) => body.id === hashId) : null;
  if (hashUnit) jumpToUnit(hashUnit, hashUnit.type === 'RG' ? null : hashUnit.fachbereiche[0]);
  if (hashBody) {
    if (xstate.q) setQuery('');
    xstate.openUnits.add(`gr/${hashBody.id}`);
    render();
    const row = document.querySelector(`[data-key="${CSS.escape(`row:gr/${hashBody.id}`)}"]`);
    if (row) {
      row.scrollIntoView({ block: 'center' });
      row.focus({ preventScroll: true });
    }
  }
}

let inputTimer = 0;
x.q.addEventListener('input', () => {
  window.clearTimeout(inputTimer);
  inputTimer = window.setTimeout(() => setQuery(x.q.value, { updateInput: false }), XCONFIG.inputDelay);
});
x.searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  window.clearTimeout(inputTimer);
  setQuery(x.q.value, { updateInput: false });
  x.q.blur(); // closes the on-screen keyboard on phones
});
x.helpOpen.addEventListener('click', () => (x.helpPanel.hidden ? openHelp(null, x.helpOpen) : closeHelp()));
x.helpClose.addEventListener('click', () => closeHelp());
document.addEventListener('keydown', onKeydown);

start();
