// Shared by the event widget (index.html) and the GI Explorer (explorer.html):
// event data preparation, date/place labels and the event list entry.
// Classic script: top-level declarations are visible to the page scripts loaded after it.

const SVG_NS = 'http://www.w3.org/2000/svg';
const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

// ---------- event data ----------

function parseIsoDate(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function startOfToday() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today;
}

function monthKeyOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function hasCoords(event) {
  return Number.isFinite(event.lat) && Number.isFinite(event.lng);
}

function isOnMap(event) {
  return !event.online && hasCoords(event);
}

// The scraper geocodes only inside Germany, so a city without coordinates is abroad.
// Events with neither a city nor the online flag are in person at an unknown place.
function placeOf(event) {
  if (event.online) return 'online';
  if (hasCoords(event)) return 'local';
  if (event.city) return 'intl';
  return 'local';
}

function prepareEvents(raw) {
  const today = startOfToday();
  const currentMonth = monthKeyOf(today);
  return raw
    .map((event) => {
      const start = parseIsoDate(event.dateStart);
      const end = parseIsoDate(event.dateEnd) || start;
      if (!start || end < today) return null;
      const month = monthKeyOf(start) < currentMonth ? currentMonth : monthKeyOf(start);
      return { ...event, start, end, ongoing: start < today, place: placeOf(event), month };
    })
    .filter(Boolean)
    .filter(isFirstOccurrence())
    .sort(compareEvents);
}

// gi.de sometimes lists the same event twice (e.g. "…-1" URL); keep the first copy.
function isFirstOccurrence() {
  const seen = new Set();
  return (event) => {
    const key = [event.title, event.dateStart, event.dateEnd, event.city, event.online].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
}

function compareEvents(a, b) {
  if (a.start - b.start) return a.start - b.start;
  return String(a.title || '').localeCompare(String(b.title || ''), 'de');
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function dayMonth(date) {
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.`;
}

function formatDate(event) {
  const { start, end } = event;
  const endYear = end.getFullYear() !== start.getFullYear() ? end.getFullYear() : '';
  if (event.ongoing) return `läuft bis ${dayMonth(end)}${endYear}`;
  if (end.getTime() === start.getTime()) return `${WEEKDAYS[start.getDay()]}, ${dayMonth(start)}`;
  if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) {
    return `${pad(start.getDate())}.–${dayMonth(end)}`;
  }
  return `${dayMonth(start)}–${dayMonth(end)}${endYear}`;
}

function placeLabel(event) {
  if (event.online) return 'Online';
  if (event.city) return event.city;
  return 'Ort nicht angegeben';
}

// Arrow out of a box corner: "opens an external page".
function externalIcon() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'event-external');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M6 3H3v10h10v-3M9 3h4v4M13 3 7 9');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

// ---------- event list entry ----------

// Link with the title on top and "date · place · category" below; opens gi.de in a new tab.
function eventLink(event) {
  const link = document.createElement('a');
  link.className = 'event-link';
  link.href = event.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';

  const meta = document.createElement('span');
  meta.className = 'event-meta';
  const date = document.createElement('time');
  date.className = 'event-date';
  date.dateTime = event.dateStart;
  date.textContent = formatDate(event);
  const place = document.createElement('span');
  place.className = 'event-place';
  place.textContent = placeLabel(event);
  const parts = [date, place];
  if (event.category) {
    const category = document.createElement('span');
    category.className = 'event-category';
    category.textContent = event.category;
    parts.push(category);
  }
  // Real spaces between the parts are the only places where the line may wrap.
  parts.forEach((part, index) => meta.append(...(index ? [' ', part] : [part])));

  const title = document.createElement('span');
  title.className = 'event-title';
  title.textContent = event.title || '';

  const newTab = document.createElement('span');
  newTab.className = 'visually-hidden';
  newTab.textContent = ' (öffnet gi.de in neuem Tab)';

  title.append(newTab, externalIcon());
  link.append(title, meta);
  return link;
}
