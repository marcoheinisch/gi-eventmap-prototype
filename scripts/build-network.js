#!/usr/bin/env node
// Builds network.json (the GI structure for the Explorer) from the "Variante B" material page.
// That page holds gi.de data as of September 2026. Later the pipeline replaces this step by
// reading gi.de directly; the output format stays the same.
//
// Usage: node scripts/build-network.js [source.html] [network.json]

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE = process.argv[2] || path.join(ROOT, 'material', 'GI Netzwerk, Variante B_ erst wählen, dann sehen.html');
const OUT = process.argv[3] || path.join(ROOT, 'network.json');

const html = fs.readFileSync(SOURCE, 'utf8');
const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.indexOf('</script>'));

// The data constants are plain literals; evaluate only that part of the page script.
const dataPart = script.slice(0, script.indexOf('const ITEMS'));
const { FB, RG, TYPES, HELP, OFF, ROLES } = new Function(`${dataPart}; return { FB, RG, TYPES, HELP, OFF, ROLES };`)();

// ---------- helpers ----------

function decode(text) {
  return String(text)
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function norm(text) {
  return text.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
}

function slug(text) {
  return norm(text).slice(0, 40) || 'x';
}

// "ABIS/KI" or "FERS/Siche": the part after the slash names the Fachbereich, not the group.
function cleanAcronym(acronym) {
  const slash = acronym.lastIndexOf('/');
  if (slash < 1) return acronym;
  const after = acronym.slice(slash + 1).toLowerCase();
  const namesFachbereich = after.length >= 2 && FB.some((fb) => {
    const id = fb.id.toLowerCase();
    return id.startsWith(after) || after.startsWith(id);
  });
  return namesFachbereich ? acronym.slice(0, slash) : acronym;
}

// The abbreviation shown next to the name: only ones people actually use (KDML, SIDAR, RE).
// Hidden, but still searchable: internal register codes ("AK-RE-Mana", "GMDS/GI-5"), codes cut off
// at 10 characters ("RSS-Method", "WI-IV-Bera"), and abbreviations that only repeat the name ("Kognition").
function displayAcronym(acronym, name) {
  let short = acronym.trim().replace(/[-/](FG|FA)$/i, '');
  const dash = short.lastIndexOf('-');
  if (dash > 0 && FB.some((fb) => fb.id.toLowerCase() === short.slice(dash + 1).toLowerCase())) short = short.slice(0, dash);
  const internal = /^(WI-)?AK[\s-]/i.test(short) || /^GMDS\//i.test(short) || /\.$/.test(short);
  const truncated = short.length >= 10 && short.includes('-');
  const lower = short.toLowerCase();
  const repeatsName = name.toLowerCase().split(/[^a-zäöüß0-9]+/)
    .some((word) => word === lower || (lower.length >= 4 && word.startsWith(lower)));
  return internal || truncated || repeatsName || short.length < 2 ? '' : short;
}

// "Z_Modellgetriebene Software-Architektur (aufgelöst)" -> name + closed note.
function cleanName(name) {
  let closedNote = '';
  let clean = name.replace(/^Z_\s*/, '');
  clean = clean.replace(/\s*\(([^)]*(geschlossen|aufgelöst|nicht mehr)[^)]*)\)/i, (_, note) => {
    closedNote = note.trim();
    return '';
  });
  return { name: clean.trim(), closedNote };
}

function normalizeUrl(url) {
  return url ? url.trim() : '';
}

// ---------- units (Fachgruppen, Arbeitskreise, Fachausschüsse) ----------

const units = [];
const unitByKey = new Map();
const usedIds = new Set();

function uniqueId(base) {
  let id = base;
  for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
  usedIds.add(id);
  return id;
}

for (const fb of FB) {
  for (const type of ['FG', 'FA', 'AK']) {
    for (const [rawName, rawAcronym, rawUrl] of fb[type.toLowerCase()]) {
      const key = type + norm(rawName.replace(/^Z_/, ''));
      const closed = OFF.test(rawName) || OFF.test(rawAcronym);
      const acronym = cleanAcronym(rawAcronym.replace(/^Z_\s*/, ''));
      let unit = unitByKey.get(key);
      if (!unit) {
        const { name, closedNote } = cleanName(rawName);
        unit = {
          id: uniqueId(`${type.toLowerCase()}-${slug(acronym || name)}`),
          type,
          name,
          acronym,
          short: displayAcronym(acronym, name),
          acronyms: [],
          url: '',
          fachbereiche: [],
          closed,
          closedNote,
        };
        unitByKey.set(key, unit);
        units.push(unit);
      }
      if (!unit.fachbereiche.includes(fb.id)) unit.fachbereiche.push(fb.id);
      // Only the cleaned abbreviation: "ABIS/KI" must not match a search for "KI".
      if (acronym && !unit.acronyms.includes(acronym)) unit.acronyms.push(acronym);
      if (!unit.url && rawUrl) unit.url = normalizeUrl(rawUrl);
      unit.closed = unit.closed || closed;
    }
  }
}

const regionalgruppen = [];
for (const [land, groups] of Object.entries(RG)) {
  for (const [name, acronym, url] of groups) {
    regionalgruppen.push({ id: uniqueId(`rg-${slug(name)}`), type: 'RG', name, acronym, short: '', url: normalizeUrl(url), land });
  }
}

// ---------- guide texts (explanations and starting points, shown in the help panel) ----------

const explainLine = (html.match(/<div class="explain-line">([\s\S]*?)<button/) || [])[1] || '';

const axes = [];
for (const [, title, text, list] of html.matchAll(/<div class="axis"><h3>([\s\S]*?)<\/h3><p>([\s\S]*?)<\/p>\s*<ul class="tree">([\s\S]*?)<\/ul><\/div>/g)) {
  const items = [];
  for (const [, term, rest] of list.matchAll(/<li[^>]*><b>([\s\S]*?)<\/b>([\s\S]*?)<\/li>/g)) {
    const countId = (rest.match(/id="c(\w+)"/) || [])[1] || null;
    items.push({ term: decode(term), text: decode(rest), count: countId });
  }
  axes.push({ title: decode(title), text: decode(text), items });
}

const gremienBlock = (html.match(/<div class="gremien">([\s\S]*?)<\/div>/) || [])[1] || '';
const gremien = [...gremienBlock.matchAll(/<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, url, label]) => ({ label: decode(label), url }));

const hochschulLink = (html.match(/Hochschulgruppen findest du bei der <a href="([^"]+)"/) || [])[1] || '';
const joinUrl = (html.match(/href="(https:\/\/meine\.gi\.de\/mitgliedschaft\/?)"/) || [])[1] || '';
const membershipUrl = (html.match(/href="(https:\/\/gi\.de\/mitgliedschaft)"/) || [])[1] || '';
const asOf = (html.match(/Stand ([A-Za-zäöüÄÖÜ]+ \d{4})/) || [])[1] || '';

// ---------- further bodies (Beiräte incl. Junge GI, Leitung, Netzwerk) ----------
// Built from the role links and the committee list of the material: one entry per website
// (the Junge GI pages on junge.gi.de become one entry). Links to groups that are already in the
// structure (e.g. FA IBS) are left out; "Alle …" links are overview pages, not bodies.

function urlKey(url) {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, '') + u.pathname).replace(/\/+$/, '').toLowerCase();
  } catch (error) {
    return '';
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (error) {
    return '';
  }
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const structureUrls = new Set([...units, ...regionalgruppen].map((unit) => urlKey(unit.url)).filter(Boolean));
const bodies = [];
const overviews = [];

// "JuWi, Beirat Junge Wissenschaft" -> name "JuWi", description "Beirat Junge Wissenschaft".
// "Junge GI, überregional mitmachen" -> name "Junge GI", link text "Überregional mitmachen".
function addBody(label, url, roleId) {
  if (!url || structureUrls.has(urlKey(url))) return;
  if (/^Alle /.test(label)) {
    if (!overviews.some((o) => o.url === url)) overviews.push({ label, url });
    return;
  }
  const comma = label.indexOf(', ');
  const head = comma > 0 ? label.slice(0, comma) : label;
  const tail = comma > 0 ? label.slice(comma + 2) : '';
  const isAction = /^[a-zäöü]/.test(tail);
  const host = hostOf(url);
  const sameSite = (body) => body.links.some((link) => urlKey(link.url) === urlKey(url))
    || (host !== 'gi.de' && body.links.some((link) => hostOf(link.url) === host));
  let body = bodies.find(sameSite);
  if (!body) {
    body = { id: uniqueId(`gr-${slug(head)}`), type: 'GR', name: head, description: isAction ? '' : tail, links: [], roles: [] };
    bodies.push(body);
  }
  if (!body.links.some((link) => urlKey(link.url) === urlKey(url))) {
    body.links.push({ label: isAction ? capitalize(tail) : label, url });
  }
  if (roleId && !body.roles.includes(roleId)) body.roles.push(roleId);
}

// Committee list first: its labels are names ("Botschafterinnen und Botschafter"), the role links
// are partly actions ("Botschafterin oder Botschafter werden").
for (const { label, url } of gremien) addBody(label, url, null);
for (const role of ROLES) for (const [label, url] of role.links) addBody(label, url, role.id);
// Bodies that belong to a role path first (in the order of the roles), then the rest.
const roleOrder = (body) => (body.roles.length ? ROLES.findIndex((role) => role.id === body.roles[0]) : ROLES.length);
bodies.sort((a, b) => roleOrder(a) - roleOrder(b));

const network = {
  source: 'gi.de',
  asOf,
  types: { ...TYPES, RG: 'Regionalgruppe' },
  fachbereiche: FB.map((fb) => ({ id: fb.id, name: fb.name, url: normalizeUrl(fb.url) })),
  units,
  regionalgruppen,
  gremien: { bodies, overviews },
  guide: {
    intro: decode(explainLine),
    axes,
    typeHelp: HELP,
    roles: ROLES,
    gremien,
    hochschulLink,
    joinUrl,
    membershipUrl,
  },
};

fs.writeFileSync(OUT, `${JSON.stringify(network, null, 2)}\n`, 'utf8');
const count = (type) => units.filter((u) => u.type === type && !u.closed).length;
console.error(`Wrote ${path.basename(OUT)}: ${FB.length} Fachbereiche, ${count('FG')} FG, ${count('AK')} AK, ${count('FA')} FA ` +
  `(${units.filter((u) => u.closed).length} closed), ${regionalgruppen.length} RG, ${bodies.length} weitere Gremien, ${ROLES.length} roles, ${axes.length} axes`);
