const CONFIG = Object.freeze({
  eventsUrl: 'events.json',
  params: { place: 'ort', city: 'stadt', month: 'monat' },
  places: [
    { id: 'all', label: 'Alle', param: null },
    { id: 'local', label: 'Vor Ort', param: 'vor-ort' },
    { id: 'online', label: 'Online', param: 'online' },
    { id: 'intl', label: 'International', param: 'international' },
  ],
  // Must match the <svg viewBox>: the box around Germany in the projected coordinates.
  viewBox: { x: 170, y: 40, width: 690, height: 930 },
  // All marker sizes in screen pixels; converted to SVG units at render time.
  marker: {
    singleRadius: 8,
    clusterRadius: 11,
    clusterGrowth: 0.8,
    clusterMaxRadius: 16,
    hitRadius: 22,
    ringOffset: 5,
    countFontSize: 12,
  },
  // Dots closer than this (screen px) merge; touch needs more room than a mouse.
  clusterDistance: { coarse: 26, fine: 18 },
});

const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const monthLongFormat = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' });

const el = {
  widget: document.getElementById('eventWidget'),
  layout: document.getElementById('layout'),
  mapPanel: document.getElementById('mapPanel'),
  mapShell: document.getElementById('mapShell'),
  mapSvg: document.getElementById('mapSvg'),
  markerLayer: document.getElementById('markerLayer'),
  mapTooltip: document.getElementById('mapTooltip'),
  listPanel: document.getElementById('listPanel'),
  filterBar: document.getElementById('filterBar'),
  placeChips: document.getElementById('placeChips'),
  cityChip: document.getElementById('cityChip'),
  monthChips: document.getElementById('monthChips'),
  resultStatus: document.getElementById('resultStatus'),
  listScrollWrap: document.getElementById('listScrollWrap'),
  listScroll: document.getElementById('listScroll'),
  eventGroups: document.getElementById('eventGroups'),
  toMap: document.getElementById('toMap'),
};

const hoverQuery = window.matchMedia('(hover: hover)');
const coarseQuery = window.matchMedia('(pointer: coarse)');
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

// place: 'all' | 'local' | 'online' | 'intl'; cities: Set of city names from a map dot, or null.
const state = { place: 'all', cities: null, month: 'all', placeBeforeCity: 'all' };
let events = [];
let months = [];
let placeButtons = new Map();
let monthButtons = new Map();

// Event data helpers (parseIsoDate, prepareEvents, formatDate, …) live in shared.js.

// ---------- filtering ----------

function matchesPlace(event, place = state.place, cities = state.cities) {
  if (cities) return isOnMap(event) && cities.has(event.city);
  return place === 'all' || event.place === place;
}

function matchesMonth(event, month = state.month) {
  return month === 'all' || event.month === month;
}

function visibleEvents() {
  return events.filter((event) => matchesPlace(event) && matchesMonth(event));
}

// ---------- labels ----------

function monthDate(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1, 1);
}

// No year: gi.de lists about six months ahead, so a month name is never ambiguous.
// The year stays in the list's month headings and in the chip for screen readers.
function monthShortLabel(key) {
  return MONTHS_SHORT[monthDate(key).getMonth()];
}

function monthLongLabel(key) {
  return monthLongFormat.format(monthDate(key));
}

// "Frankfurt" and "Frankfurt am Main" in one dot read as one place.
function citiesLabel(cities) {
  const names = [...cities].sort((a, b) => a.localeCompare(b, 'de'));
  const distinct = names.filter((name) => !names.some((other) => other !== name && other.startsWith(`${name} `)));
  return distinct.length > 2 ? `${distinct.slice(0, 2).join(' · ')} +${distinct.length - 2}` : distinct.join(' · ');
}

function countLabel(n) {
  return `${n} ${n === 1 ? 'Veranstaltung' : 'Veranstaltungen'}`;
}

// ---------- chips ----------

function makeChip(label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chip';
  const text = document.createElement('span');
  text.className = 'chip-label';
  text.textContent = label;
  const count = document.createElement('span');
  count.className = 'chip-count';
  button.append(text, count);
  button.addEventListener('click', onClick);
  return button;
}

function buildChips() {
  placeButtons = new Map();
  for (const place of CONFIG.places) {
    const button = makeChip(place.label, () => setPlace(place.id));
    placeButtons.set(place.id, button);
    el.placeChips.appendChild(button);
  }

  monthButtons = new Map();
  const allButton = makeChip('Alle Monate', () => setMonth('all'));
  monthButtons.set('all', allButton);
  el.monthChips.appendChild(allButton);
  for (const key of months) {
    const button = makeChip(monthShortLabel(key), () => setMonth(key));
    button.title = monthLongLabel(key);
    const year = document.createElement('span');
    year.className = 'visually-hidden';
    year.textContent = ` ${monthDate(key).getFullYear()}`;
    button.querySelector('.chip-label').after(year);
    monthButtons.set(key, button);
    el.monthChips.appendChild(button);
  }
}

function updateChip(button, count, pressed) {
  button.querySelector('.chip-count').textContent = String(count);
  button.setAttribute('aria-pressed', String(pressed));
  // Never disable the active chip; an empty selection must stay reachable to leave it.
  button.disabled = count === 0 && !pressed;
}

function renderChips() {
  const inMonth = events.filter((event) => matchesMonth(event));
  for (const place of CONFIG.places) {
    const button = placeButtons.get(place.id);
    const count = inMonth.filter((event) => matchesPlace(event, place.id, null)).length;
    updateChip(button, count, !state.cities && state.place === place.id);
    if (place.id === 'intl') button.hidden = !events.some((event) => event.place === 'intl');
  }

  el.cityChip.hidden = !state.cities;
  if (state.cities) {
    const label = citiesLabel(state.cities);
    const count = inMonth.filter((event) => matchesPlace(event)).length;
    el.cityChip.querySelector('.chip-label').textContent = label;
    el.cityChip.querySelector('.chip-count').textContent = String(count);
    el.cityChip.setAttribute('aria-label', `Filter ${label} entfernen`);
  }

  const inPlace = events.filter((event) => matchesPlace(event));
  for (const [key, button] of monthButtons) {
    const count = inPlace.filter((event) => matchesMonth(event, key)).length;
    updateChip(button, count, state.month === key);
  }
}

function scrollChipIntoView(button) {
  if (!button || button.hidden) return;
  const row = button.parentElement;
  if (row.scrollWidth <= row.clientWidth) return;
  const left = button.offsetLeft - row.offsetLeft;
  if (left < row.scrollLeft || left + button.offsetWidth > row.scrollLeft + row.clientWidth) {
    row.scrollTo({ left: Math.max(0, left - 16), behavior: reducedMotionQuery.matches ? 'auto' : 'smooth' });
  }
}

// ---------- state changes ----------

function setPlace(place) {
  state.cities = null;
  state.place = place;
  update();
}

function setMonth(month) {
  state.month = month;
  update();
  scrollChipIntoView(monthButtons.get(month));
}

function selectCities(cities) {
  if (state.cities && cities.length === state.cities.size && cities.every((city) => state.cities.has(city))) {
    clearCities();
    return;
  }
  if (!state.cities) state.placeBeforeCity = state.place;
  state.cities = new Set(cities);
  update();
  el.placeChips.scrollTo({ left: 0 });
  if (!isSideBySide()) {
    el.listPanel.scrollIntoView({ behavior: reducedMotionQuery.matches ? 'auto' : 'smooth', block: 'start' });
  }
}

function clearCities() {
  if (!state.cities) return;
  state.cities = null;
  state.place = state.placeBeforeCity;
  update();
}

function resetFilters() {
  state.cities = null;
  state.place = 'all';
  state.month = 'all';
  update();
}

function update() {
  render();
  el.listScroll.scrollTop = 0;
  if (!isSideBySide() && el.listPanel.getBoundingClientRect().top < 0) {
    // Keep the top of the new result visible below the sticky chips.
    el.listPanel.scrollIntoView({ block: 'start' });
  }
  syncUrl();
}

function render() {
  const visible = visibleEvents();
  renderChips();
  renderMap();
  renderList(visible);
  renderStatus(visible);
  updateListFade();
}

// ---------- URL ----------

function readUrl() {
  const params = new URLSearchParams(window.location.search);
  const place = CONFIG.places.find((p) => p.param && p.param === params.get(CONFIG.params.place));
  state.place = place ? place.id : 'all';

  const month = params.get(CONFIG.params.month);
  state.month = months.includes(month) ? month : 'all';

  const known = new Set(events.filter(isOnMap).map((event) => event.city));
  const cities = (params.get(CONFIG.params.city) || '').split(',').map((c) => c.trim()).filter((c) => known.has(c));
  state.placeBeforeCity = state.place;
  state.cities = cities.length ? new Set(cities) : null;
}

function syncUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    for (const key of Object.values(CONFIG.params)) params.delete(key);
    const place = CONFIG.places.find((p) => p.id === state.place);
    if (state.cities) params.set(CONFIG.params.city, [...state.cities].join(','));
    else if (place && place.param) params.set(CONFIG.params.place, place.param);
    if (state.month !== 'all') params.set(CONFIG.params.month, state.month);
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  } catch (error) {
    // Sandboxed embeds may forbid history access; the widget works without it.
  }
}

// ---------- map ----------

function project(lat, lng) {
  const x = lng * 71.26 - 236.9;
  const mercY = Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  const y = mercY * (-4150.5) + 4848;
  return { x, y };
}

// Screen pixels per SVG unit.
function mapScale() {
  const width = el.mapSvg.getBoundingClientRect().width;
  return width ? width / CONFIG.viewBox.width : 0.6;
}

function clusterEvents(mapEvents, scale) {
  const distance = (coarseQuery.matches ? CONFIG.clusterDistance.coarse : CONFIG.clusterDistance.fine) / scale;
  const clusters = [];
  for (const event of mapEvents) {
    const point = project(event.lat, event.lng);
    const match = clusters.find((cluster) => Math.hypot(point.x - cluster.x, point.y - cluster.y) <= distance);
    if (match) {
      match.events.push(event);
      match.points.push(point);
      match.x = match.points.reduce((sum, p) => sum + p.x, 0) / match.points.length;
      match.y = match.points.reduce((sum, p) => sum + p.y, 0) / match.points.length;
    } else {
      clusters.push({ x: point.x, y: point.y, events: [event], points: [point] });
    }
  }
  for (const cluster of clusters) {
    cluster.cities = [...new Set(cluster.events.map((event) => event.city))];
    cluster.key = [...cluster.cities].sort().join('|');
    cluster.label = citiesLabel(cluster.cities);
  }
  return clusters;
}

function markerRadius(count) {
  const m = CONFIG.marker;
  if (count === 1) return m.singleRadius;
  return Math.min(m.clusterMaxRadius, m.clusterRadius + (count - 2) * m.clusterGrowth);
}

function svgCircle(className, cx, cy, r) {
  const circle = document.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('class', className);
  circle.setAttribute('cx', cx);
  circle.setAttribute('cy', cy);
  circle.setAttribute('r', r);
  return circle;
}

function renderMap() {
  const focusedKey = document.activeElement && document.activeElement.closest
    ? document.activeElement.closest('.marker')?.dataset.key
    : null;
  hideTooltip();
  while (el.markerLayer.firstChild) el.markerLayer.removeChild(el.markerLayer.firstChild);

  const scale = mapScale();
  const clusters = clusterEvents(events.filter((event) => isOnMap(event) && matchesMonth(event)), scale);
  const muted = !state.cities && (state.place === 'online' || state.place === 'intl');
  const isSelected = (cluster) => Boolean(state.cities) && cluster.cities.some((city) => state.cities.has(city));
  // Selected dots last so they paint on top.
  clusters.sort((a, b) => Number(isSelected(a)) - Number(isSelected(b)));

  for (const cluster of clusters) {
    const count = cluster.events.length;
    const r = markerRadius(count) / scale;
    const group = document.createElementNS(SVG_NS, 'g');
    const selected = isSelected(cluster);
    group.setAttribute('class', `marker${selected ? ' is-selected' : ''}${muted ? ' is-muted' : ''}`);
    group.setAttribute('tabindex', '0');
    group.setAttribute('role', 'button');
    group.setAttribute('aria-pressed', String(selected));
    group.setAttribute('aria-label', `${cluster.label}: ${countLabel(count)}`);
    group.dataset.key = cluster.key;

    group.append(
      svgCircle('marker-hit', cluster.x, cluster.y, CONFIG.marker.hitRadius / scale),
      svgCircle('marker-ring', cluster.x, cluster.y, r + CONFIG.marker.ringOffset / scale),
      svgCircle('marker-dot', cluster.x, cluster.y, r),
    );
    if (count > 1) {
      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('class', 'marker-count');
      text.setAttribute('x', cluster.x);
      text.setAttribute('y', cluster.y);
      text.setAttribute('dy', '0.35em');
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('font-size', CONFIG.marker.countFontSize / scale);
      text.textContent = String(count);
      group.appendChild(text);
    }

    group.addEventListener('click', (event) => {
      event.stopPropagation();
      selectCities(cluster.cities);
    });
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectCities(cluster.cities);
      }
    });
    group.addEventListener('mouseenter', () => {
      if (hoverQuery.matches) showTooltip(cluster, r);
    });
    group.addEventListener('mouseleave', hideTooltip);
    // Keyboard focus only: a tap also focuses the dot, and the tooltip would stay behind.
    group.addEventListener('focus', () => {
      if (group.matches(':focus-visible')) showTooltip(cluster, r);
    });
    group.addEventListener('blur', hideTooltip);

    el.markerLayer.appendChild(group);
    if (cluster.key === focusedKey) group.focus({ preventScroll: true });
  }

}

function showTooltip(cluster, r) {
  const scale = mapScale();
  el.mapTooltip.textContent = `${cluster.label} · ${countLabel(cluster.events.length)}`;
  el.mapTooltip.style.left = `${(cluster.x - CONFIG.viewBox.x) * scale}px`;
  el.mapTooltip.style.top = `${(cluster.y - CONFIG.viewBox.y - r) * scale - 8}px`;
  el.mapTooltip.hidden = false;
}

function hideTooltip() {
  el.mapTooltip.hidden = true;
}

function hintMarker(event, on) {
  if (!isOnMap(event)) return;
  for (const marker of el.markerLayer.querySelectorAll('.marker')) {
    if (marker.dataset.key.split('|').includes(event.city)) marker.classList.toggle('is-hinted', on);
  }
}

// ---------- list ----------

function renderList(visible) {
  while (el.eventGroups.firstChild) el.eventGroups.removeChild(el.eventGroups.firstChild);
  if (visible.length === 0) {
    el.eventGroups.appendChild(emptyState());
    return;
  }

  let list = null;
  let currentMonth = null;
  for (const event of visible) {
    if (event.month !== currentMonth) {
      currentMonth = event.month;
      const group = document.createElement('section');
      group.className = 'month-group';
      const heading = document.createElement('h3');
      heading.className = 'month-heading';
      heading.textContent = monthLongLabel(currentMonth);
      list = document.createElement('ul');
      list.className = 'event-list';
      group.append(heading, list);
      el.eventGroups.appendChild(group);
    }
    list.appendChild(eventItem(event));
  }
}

function eventItem(event) {
  const item = document.createElement('li');
  // Dot: on the map, online, or anything else (abroad / place not given) in grey.
  item.className = `event-item is-${isOnMap(event) ? 'local' : event.online ? 'online' : 'other'}`;

  const link = eventLink(event);
  item.appendChild(link);

  if (isOnMap(event)) {
    link.addEventListener('mouseenter', () => hintMarker(event, true));
    link.addEventListener('mouseleave', () => hintMarker(event, false));
    link.addEventListener('focus', () => hintMarker(event, true));
    link.addEventListener('blur', () => hintMarker(event, false));
  }
  return item;
}

function emptyState() {
  const box = document.createElement('div');
  box.className = 'empty-state';
  const text = document.createElement('p');
  const where = state.cities ? ` in ${citiesLabel(state.cities)}` : '';
  const when = state.month !== 'all' ? ` im ${monthLongLabel(state.month)}` : '';
  text.textContent = `Keine Veranstaltungen${where}${when}.`;
  box.appendChild(text);

  const actions = document.createElement('div');
  actions.className = 'empty-actions';
  const addAction = (label, onClick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    actions.appendChild(button);
  };
  if (state.month !== 'all') addAction('Alle Monate anzeigen', () => setMonth('all'));
  if (state.cities || state.place !== 'all') addAction('Alle Orte anzeigen', () => setPlace('all'));
  if (actions.childElementCount) box.appendChild(actions);
  return box;
}

function renderStatus(visible) {
  const parts = [countLabel(visible.length)];
  if (state.cities) parts.push(citiesLabel(state.cities));
  else if (state.place !== 'all') parts.push(CONFIG.places.find((p) => p.id === state.place).label);
  if (state.month !== 'all') parts.push(monthLongLabel(state.month));
  el.resultStatus.textContent = parts.join(' · ');
}

function updateListFade() {
  const scroll = el.listScroll;
  const atEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 4;
  el.listScrollWrap.classList.toggle('is-at-end', atEnd);
}

// ---------- layout helpers ----------

function isSideBySide() {
  return window.getComputedStyle(el.layout).gridTemplateColumns.trim().split(/\s+/).length > 1;
}

function syncFilterBarHeight() {
  const height = isSideBySide() ? 0 : el.filterBar.offsetHeight;
  el.widget.style.setProperty('--filter-bar-height', `${height}px`);
}

// "Karte" button on narrow screens: shown once the map has scrolled out of view.
function watchMapVisibility() {
  if (!('IntersectionObserver' in window)) return;
  const observer = new IntersectionObserver(([entry]) => {
    el.toMap.hidden = entry.isIntersecting || isSideBySide() || events.length === 0;
  });
  observer.observe(el.mapShell);
}

function setupLayoutObservers() {
  let frame = 0;
  const onResize = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (events.length) renderMap();
      syncFilterBarHeight();
      updateListFade();
    });
  };
  if ('ResizeObserver' in window) {
    new ResizeObserver(onResize).observe(el.mapShell);
    new ResizeObserver(syncFilterBarHeight).observe(el.filterBar);
  } else {
    window.addEventListener('resize', onResize);
  }
  syncFilterBarHeight();
}

// ---------- wiring ----------

el.cityChip.addEventListener('click', clearCities);
el.listScroll.addEventListener('scroll', updateListFade, { passive: true });
el.mapSvg.addEventListener('click', () => clearCities());
el.widget.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.cities) clearCities();
});
el.toMap.addEventListener('click', () => {
  el.mapPanel.scrollIntoView({ behavior: reducedMotionQuery.matches ? 'auto' : 'smooth', block: 'start' });
});

async function loadEvents() {
  try {
    const response = await fetch(CONFIG.eventsUrl, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    events = prepareEvents(Array.isArray(data) ? data : []);
  } catch (error) {
    const message = document.createElement('p');
    message.className = 'empty-state';
    message.textContent = 'Veranstaltungen konnten nicht geladen werden. Bitte direkt auf gi.de nachsehen.';
    el.eventGroups.replaceChildren(message);
    return;
  }

  months = [...new Set(events.map((event) => event.month))].sort();
  buildChips();
  readUrl();
  render();
  scrollChipIntoView(monthButtons.get(state.month));
  syncFilterBarHeight();
}

setupLayoutObservers();
watchMapVisibility();
loadEvents();
