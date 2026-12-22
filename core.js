/* Pure logic (no DOM): data shape, safe merging for sync, dates, text parsing. */
(function (root) {
'use strict';
const LISTS = ['food', 'activities', 'goals', 'workoutGoals', 'products'];
const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink', 'Other'];
const num = (v, min, max) => (v === '' || v == null || !isFinite(+v)) ? null : Math.min(max, Math.max(min, +v));
const str = (v, max = 4000) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d);

const localDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fromKey = k => new Date(k + 'T12:00:00');
const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return localDate(d); };
const weekStart = k => addDays(k, -((fromKey(k).getDay() + 6) % 7));
const weekDates = k => Array.from({ length: 7 }, (_, i) => addDays(weekStart(k), i));

function hash(s) { let h = 5381, j = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h = (h * 33 ^ c) >>> 0; j = (j * 31 + c) >>> 0; } return h.toString(36) + j.toString(36); }
function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
const empty = () => ({ v: 2, food: [], activities: [], goals: [], workoutGoals: [], products: [], water: {}, checkins: {}, profile: {}, deleted: {}, resetAt: 0 });

const nutrition = n => { n = obj(n); const o = { protein: num(n.protein, 0, 10000), carbs: num(n.carbs, 0, 10000), fat: num(n.fat, 0, 10000), fiber: num(n.fiber, 0, 10000), basis: str(n.basis, 60) }; return ['protein', 'carbs', 'fat', 'fiber'].some(k => o[k] !== null) ? o : null; };

const clean = {
  food: x => ({ name: str(x.name, 200), type: MEALS.includes(x.type) ? x.type : 'Other', details: str(x.details), notes: str(x.notes), date: x.date, photo: str(x.photo, 200), nutrition: nutrition(x.nutrition) }),
  activities: x => ({ name: str(x.name, 200), duration: num(x.duration, 0, 1440) || 0, feel: str(x.feel, 60), notes: str(x.notes), date: x.date }),
  goals: x => ({ name: str(x.name, 200), days: num(x.days, 1, 7) || 1, marks: cleanMarks(x), created: isDate(x.created) ? x.created : '' }),
  workoutGoals: x => { const kind = x.kind === 'minutes' ? 'minutes' : 'days'; return { name: str(x.name, 200), kind, days: num(x.days, 1, 7) || 1, minutes: num(x.minutes, 10, 600) || 90, marks: cleanMarks(x), created: isDate(x.created) ? x.created : '' }; },
  products: x => ({ name: str(x.name, 200), brand: str(x.brand, 200), barcode: str(x.barcode, 20), ingredients: str(x.ingredients), nutrition: nutrition(x.nutrition) })
};
function cleanMarks(g) {
  const out = {};
  if (Array.isArray(g.completed)) g.completed.filter(isDate).forEach(d => out[d] = { v: true, u: 0 });
  for (const [d, m] of Object.entries(obj(g.marks))) if (isDate(d)) out[d] = { v: !!obj(m).v, u: +obj(m).u || 0 };
  return out;
}

/* Accepts anything (old app data, backups, cloud rows) and returns the current shape. */
function normalize(input) {
  const src = obj(input), out = empty();
  out.resetAt = +src.resetAt || 0;
  for (const [id, t] of Object.entries(obj(src.deleted))) out.deleted[id] = +t || 1;
  for (const list of LISTS) {
    const seen = {};
    for (const raw of Array.isArray(src[list]) ? src[list] : []) {
      if (!raw || typeof raw !== 'object') continue;
      const x = clean[list](raw);
      if (!x.name) continue;
      if ((list === 'food' || list === 'activities') && !isDate(x.date)) continue;
      // Old entries had no id: derive one from the content so every device agrees on it.
      const basis = (list === 'goals' || list === 'workoutGoals') ? [x.name, x.days] : raw;
      x.id = raw.id ? str(raw.id, 80) : 'old-' + hash(list + stable(basis));
      x.u = +raw.u || 0;
      seen[x.id] = seen[x.id] ? mergeItem(seen[x.id], x) : x;
    }
    out[list] = Object.values(seen);
  }
  for (const [d, w] of Object.entries(obj(src.water))) if (isDate(d)) out.water[d] = typeof w === 'number' ? { n: num(w, 0, 30) || 0, u: 0 } : { n: num(obj(w).n, 0, 30) || 0, u: +obj(w).u || 0 };
  for (const [d, c] of Object.entries(obj(src.checkins))) if (isDate(d)) { const x = obj(c); out.checkins[d] = { energy: str(x.energy, 40), mood: str(x.mood, 40), sleep: num(x.sleep, 0, 24), note: str(x.note, 500), u: +x.u || 0 }; }
  const p = obj(src.profile);
  out.profile = { name: str(p.name, 80), reminders: { water: !!obj(p.reminders).water, stretch: !!obj(p.reminders).stretch, rest: !!obj(p.reminders).rest }, u: +p.u || 0 };
  return out;
}

const newer = (a, b) => (b.u > a.u || (b.u === a.u && stable(b) > stable(a))) ? b : a;
function mergeItem(a, b) {
  const win = { ...newer(a, b) };
  if (a.marks || b.marks) {
    const marks = { ...(a.marks || {}) };
    for (const [d, m] of Object.entries(b.marks || {})) marks[d] = marks[d] ? newer(marks[d], m) : m;
    win.marks = marks;
  }
  return win;
}
/* Order-independent merge: newest edit wins, deletions stick. */
function merge(left, right) {
  const a = normalize(left), b = normalize(right), out = empty();
  out.resetAt = Math.max(a.resetAt, b.resetAt);
  out.deleted = { ...a.deleted };
  for (const [id, t] of Object.entries(b.deleted)) out.deleted[id] = Math.max(t, out.deleted[id] || 0);
  const alive = x => !out.resetAt || x.u > out.resetAt;
  for (const list of LISTS) {
    const map = new Map();
    for (const x of [...a[list], ...b[list]]) map.set(x.id, map.has(x.id) ? mergeItem(map.get(x.id), x) : x);
    out[list] = [...map.values()].filter(x => !out.deleted[x.id] && alive(x))
      .sort((x, y) => (y.date || '').localeCompare(x.date || '') || y.u - x.u || x.id.localeCompare(y.id));
  }
  for (const key of ['water', 'checkins']) for (const src of [a, b]) for (const [d, v] of Object.entries(src[key])) if (alive(v)) out[key][d] = out[key][d] ? newer(out[key][d], v) : v;
  out.profile = { ...newer(a.profile, b.profile) };
  if (a.profile.u === b.profile.u && !out.profile.name) out.profile.name = a.profile.name || b.profile.name;
  return out;
}

/* Restoring a backup: entries you had deleted come back under a new id. */
function importBackup(current, backup, now) {
  const inc = normalize(backup), cur = normalize(current);
  const stamp = Math.max(now, cur.resetAt + 1);
  for (const list of LISTS) for (const x of inc[list]) {
    while (cur.deleted[x.id]) x.id += '-r';
    if (x.u <= cur.resetAt) x.u = stamp;
  }
  for (const key of ['water', 'checkins']) for (const v of Object.values(inc[key])) if (v.u <= cur.resetAt) v.u = stamp;
  inc.deleted = {}; inc.resetAt = 0;
  return merge(cur, inc);
}

/* ---- goals ---- */
const matches = (goal, activity) => activity.name.toLowerCase().includes(goal.name.toLowerCase().replace(/s$/, ''));
function goalWeek(goal, activities, anyDay) {
  const dates = weekDates(anyDay);
  const acts = goal.kind ? activities.filter(a => matches(goal, a) && dates.includes(a.date)) : [];
  if (goal.kind === 'minutes') {
    const done = acts.reduce((s, a) => s + a.duration, 0);
    return { dates, done, target: goal.minutes, met: done >= goal.minutes, on: dates.map(d => acts.some(a => a.date === d)) };
  }
  const on = dates.map(d => goal.marks[d] ? goal.marks[d].v : acts.some(a => a.date === d));
  const done = on.filter(Boolean).length;
  return { dates, done, target: goal.days, met: done >= goal.days, on };
}
/* Consecutive weeks the plan was met. An unfinished current week never breaks it. */
function streak(goal, activities, today) {
  let n = goalWeek(goal, activities, today).met ? 1 : 0;
  for (let i = 1; i <= 260; i++) { if (!goalWeek(goal, activities, addDays(today, -7 * i)).met) break; n++; }
  return n;
}
function needsRest(activities, today) {
  const recent = Array.from({ length: 6 }, (_, i) => addDays(today, -i));
  const active = recent.filter(d => activities.some(a => a.date === d && a.duration > 0)).length;
  const todayMin = activities.filter(a => a.date === today).reduce((s, a) => s + a.duration, 0);
  return active >= 5 || todayMin >= 150;
}

/* ---- reading text from photos (calories are deliberately never extracted) ---- */
const grams = (text, re) => { for (const line of text.split(/\n/)) { const m = line.match(re); if (m) return parseFloat(m[1].replace(',', '.')); } return null; };
const G = '\\D{0,12}?<?\\s*(\\d+(?:[.,]\\d+)?)\\s*g';
function parseLabel(text) {
  const t = String(text).replace(/(\d)\s*[Oo](?=\s*g\b)/g, '$10');
  const serving = t.match(/serving size[:\s]*([^\n]{1,40})/i);
  const ing = t.match(/ingredients\s*[:;]\s*([\s\S]+?)(?:\n\s*\n|contains\s*:|$)/i);
  return {
    protein: grams(t, new RegExp('protein' + G, 'i')),
    carbs: grams(t, new RegExp('carb[a-z]*\\.?' + G, 'i')),
    fat: grams(t, new RegExp('total\\s*fat' + G, 'i')) ?? grams(t, new RegExp('^\\s*fat' + G, 'i')),
    fiber: grams(t, new RegExp('fib(?:er|re)' + G, 'i')),
    basis: serving ? 'per serving (' + serving[1].trim() + ')' : 'per serving',
    ingredients: ing ? ing[1].replace(/\s+/g, ' ').trim() : ''
  };
}
const hideEnergy = text => String(text).split('\n').filter(l => !/calor|\bk?cals?\b|\bkj\b|energy/i.test(l)).join('\n');
function parseWorkout(text) {
  const t = String(text);
  const types = ['Outdoor Walk', 'Indoor Walk', 'Outdoor Run', 'Indoor Run', 'Outdoor Cycle', 'Indoor Cycle', 'Pool Swim', 'Open Water Swim', 'Hiking', 'Yoga', 'Pilates', 'Dance', 'Elliptical', 'Rowing', 'Strength Training', 'Core Training', 'HIIT', 'Soccer', 'Basketball', 'Tennis', 'Cooldown', 'Walk', 'Run', 'Cycling', 'Swim'];
  const name = types.find(x => new RegExp('\\b' + x.replace(/ /g, '\\s+') + '\\b', 'i').test(t)) || '';
  let minutes = null;
  const clock = t.match(/(?:workout|elapsed|total|duration)\s*time[\s:]*(?:\n\s*)?(\d{1,2}):(\d{2})(?::(\d{2}))?/i) || t.match(/\b(\d{1,2}):(\d{2}):(\d{2})\b/);
  if (clock) minutes = clock[3] !== undefined ? +clock[1] * 60 + +clock[2] + Math.round(+clock[3] / 60) : +clock[1] + Math.round(+clock[2] / 60);
  else { const m = t.match(/(\d{1,3})\s*(?:min|minutes)\b/i); if (m) minutes = +m[1]; }
  const dist = t.match(/(\d+(?:\.\d+)?)\s*(MI|KM|miles|meters|yd)\b/i);
  const hr = t.match(/(\d{2,3})\s*BPM/i);
  return { name, minutes: minutes && minutes <= 1440 ? minutes : null, notes: [dist && 'Distance: ' + dist[1] + ' ' + dist[2].toLowerCase(), hr && 'Heart rate: ' + hr[1] + ' bpm'].filter(Boolean).join(' · ') };
}

const api = { LISTS, MEALS, empty, normalize, merge, importBackup, stable, localDate, fromKey, addDays, weekDates, goalWeek, streak, needsRest, parseLabel, parseWorkout, hideEnergy, num };
if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(this);
