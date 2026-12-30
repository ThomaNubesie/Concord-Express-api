// Voice/typed search parser that needs no AI: finds cities, date, seats and priority (EN + FR).
// Used when the Claude call fails (no credits, outage) so search never silently loses the destination.
const CITIES = require('../data/cities.json');

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const EXTRA = { quebec: 'quebec', mtl: 'montreal', yow: 'ottawa', yyz: 'toronto', 'the 6ix': 'toronto', 'quebec city': 'quebec', 'ville de quebec': 'quebec',
  saguenay: 'chicoutimi', ptbo: 'peterborough', nyc: 'new_york', ny: 'new_york', 'new york city': 'new_york', ottava: 'ottawa', hull: 'gatineau' };
const ALIASES = [];
for (const c of CITIES) ALIASES.push([norm(c.name), c.id]);
for (const [k, v] of Object.entries(EXTRA)) ALIASES.push([norm(k), v]);
ALIASES.sort((a, b) => b[0].length - a[0].length);           // longest first: "north vancouver" before "vancouver"

const DAYS = [['sunday','dimanche'],['monday','lundi'],['tuesday','mardi'],['wednesday','mercredi'],['thursday','jeudi'],['friday','vendredi'],['saturday','samedi']];
const NUM = { one:1, two:2, three:3, four:4, five:5, six:6, un:1, une:1, deux:2, trois:3, quatre:4, cinq:5 };
const iso = d => d.toISOString().split('T')[0];

function parseIntent(text, userCity, now = new Date()) {
  const t = ` ${norm(text)} `;
  // cities in order of appearance
  const found = []; let rest = t;
  for (const [alias, id] of ALIASES) {
    const re = new RegExp(`\\b${alias.replace(/ /g, '\\s')}\\b`);
    const m = rest.match(re);
    if (m && !found.some(f => f.id === id)) { found.push({ id, at: m.index }); rest = rest.replace(re, ' '.repeat(alias.length)); }
  }
  found.sort((a, b) => a.at - b.at);
  let from = null, to = null;
  for (const f of found) {
    const before = t.slice(Math.max(0, f.at - 12), f.at);
    if (/\b(from|de|depuis|partant de)\s*$/.test(before)) from = f.id;
    else if (/\b(to|a|vers|pour|towards)\s*$/.test(before)) to = f.id;
  }
  const left = found.map(f => f.id).filter(id => id !== from && id !== to);
  if (!from && !to && left.length >= 2) { from = left[0]; to = left[1]; }
  else if (!to && left.length) to = left.find(id => id !== from) || null;
  else if (!from && left.length) from = left.find(id => id !== to) || null;
  if (!from) from = userCity || null;

  let date = null;
  if (/\b(today|aujourd hui|ce soir|tonight)\b/.test(t)) date = iso(now);
  else if (/\b(tomorrow|demain)\b/.test(t)) date = iso(new Date(now.getTime() + 864e5));
  else DAYS.forEach((names, idx) => {
    if (!date && names.some(n => t.includes(` ${n} `))) {
      const diff = ((idx - now.getDay()) + 7) % 7 || 7;
      date = iso(new Date(now.getTime() + diff * 864e5));
    }
  });

  let seats = null;
  const sm = t.match(/\b(\d|one|two|three|four|five|six|un|une|deux|trois|quatre|cinq)\s+(seats?|places?|people|persons?|personnes?|passengers?|passagers?)\b/);
  if (sm) seats = Number(sm[1]) || NUM[sm[1]] || null;

  let priority = null;
  if (/\b(cheap|cheapest|budget|moins cher|pas cher)\b/.test(t)) priority = 'price';
  else if (/\b(fastest|early|earliest|rapide|tot)\b/.test(t)) priority = 'time';
  else if (/\b(comfortable|comfort|best|confort)\b/.test(t)) priority = 'comfort';

  return { from_city: from, to_city: to && to !== from ? to : null, date, seats, priority };
}

module.exports = { parseIntent, CITY_IDS: CITIES.map(c => c.id) };
