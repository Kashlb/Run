(function () {
'use strict';
const SUPABASE_URL = 'https://ykwispjdmmccqkspmjqv.supabase.co';
// Publishable key: designed to be public. Row Level Security protects the data.
const SUPABASE_KEY = 'sb_publishable_MWX2TtioqU1AsqRVy3oSkg_7W0aho1Y';
const C = window.Core;
const $ = id => document.getElementById(id);
const sb = window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;

let user = null, db = C.empty(), publicId = '';
let syncTimer = null, syncing = null, again = false;
let weekOffset = 0, foodLimit = 40, actLimit = 40;
let editing = { food: null, act: null, goal: null, wg: null };
let foodPhoto = { blob: null, path: '' }, foodNutrition = null, foodRead = null;
let reader = null, scanned = null, checkinDirty = false;
let authMode = 'in';

/* ---------- small helpers ---------- */
const today = () => C.localDate(new Date());
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nice = (d, o) => C.fromKey(d).toLocaleDateString(undefined, o || { weekday: 'short', month: 'short', day: 'numeric' });
const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } }
};
const cacheKey = id => 'run_v2_' + id;
const displayName = () => db.profile.name || String(user?.user_metadata?.display_name || (user?.email || '').split('@')[0]).slice(0, 80);
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200); }
function status(text) { $('syncPill').textContent = text; }
const scripts = {};
function loadScript(src) {
  return scripts[src] || (scripts[src] = new Promise((ok, fail) => {
    const s = document.createElement('script'); s.src = src; s.onload = ok;
    s.onerror = () => { delete scripts[src]; s.remove(); fail(new Error('Could not load the reader. Check your connection and try again.')); };
    document.head.appendChild(s);
  }));
}

/* ---------- photo cache (IndexedDB), so photos work offline ---------- */
const idb = {
  open() {
    return this.p || (this.p = new Promise((ok, fail) => {
      const r = indexedDB.open('run-photos', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'path' });
      r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
    }));
  },
  async run(mode, fn) {
    const d = await this.open();
    return new Promise((ok, fail) => { const t = d.transaction('photos', mode), r = fn(t.objectStore('photos')); t.oncomplete = () => ok(r.result); t.onerror = () => fail(t.error); });
  },
  get(p) { return this.run('readonly', s => s.get(p)); },
  put(v) { return this.run('readwrite', s => s.put(v)); },
  del(p) { return this.run('readwrite', s => s.delete(p)); },
  all() { return this.run('readonly', s => s.getAll()); },
  clear() { return this.run('readwrite', s => s.clear()); }
};
async function shrink(file, max = 1280, quality = 0.75) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((ok, fail) => c.toBlob(b => b ? ok(b) : fail(new Error('Could not process that image.')), 'image/jpeg', quality));
  } finally { URL.revokeObjectURL(url); }
}
const photoUrls = {};
async function photoUrl(path) {
  if (photoUrls[path]) return photoUrls[path];
  let rec = await idb.get(path).catch(() => null);
  if (!rec) {
    const { data, error } = await sb.storage.from('run-photos').download(path);
    if (error) return '';
    rec = { path, blob: data, owner: user.id, pending: false };
    await idb.put(rec).catch(() => {});
  }
  return (photoUrls[path] = URL.createObjectURL(rec.blob));
}
function fillPhotos() {
  document.querySelectorAll('img[data-photo]:not([src])').forEach(async img => {
    const url = await photoUrl(img.dataset.photo).catch(() => '');
    if (url) img.src = url; else img.alt = 'Photo not available offline';
  });
}
async function syncPhotos() {
  const bucket = sb.storage.from('run-photos');
  for (const rec of await idb.all().catch(() => [])) {
    if (rec.owner !== user.id) continue;
    if (rec.remove) {
      const { error } = await bucket.remove([rec.path]); if (error) throw error;
      await idb.del(rec.path);
    } else if (rec.pending) {
      const { error } = await bucket.upload(rec.path, rec.blob, { contentType: 'image/jpeg' });
      if (error && !/exist|duplicate/i.test(error.message)) throw error;
      await idb.put({ ...rec, pending: false });
    }
  }
}
async function removePhoto(path) {
  if (!path) return;
  delete photoUrls[path];
  await idb.put({ path, owner: user.id, remove: true }).catch(() => {});
}

/* ---------- saving and syncing ---------- */
function saveLocal() { if (user && !store.set(cacheKey(user.id), JSON.stringify(db))) toast('This browser’s storage is full or blocked.'); }
function changed() {
  saveLocal(); render();
  status(navigator.onLine ? 'Saving…' : 'Offline · saved here');
  clearTimeout(syncTimer); syncTimer = setTimeout(sync, 500);
}
function sync() {
  if (!user || !sb) return Promise.resolve(false);
  if (syncing) { again = true; return syncing; }
  const who = user.id;
  syncing = (async () => {
    if (!navigator.onLine) { status('Offline · saved here'); return false; }
    status('Syncing…');
    try {
      await syncPhotos();
      let done = false;
      // Read, merge, then write only if nobody else wrote in between.
      for (let attempt = 0; attempt < 5 && !done; attempt++) {
        const { data: row, error } = await sb.from('run_user_data').select('data,updated_at').eq('user_id', who).maybeSingle();
        if (error) throw error;
        if (!user || user.id !== who) return false;
        const merged = C.merge(row ? row.data : {}, db);
        const differs = C.stable(merged) !== C.stable(C.normalize(db));
        db = merged; saveLocal(); if (differs) render();
        if (row && C.stable(row.data) === C.stable(merged)) { done = true; break; }
        const payload = { user_id: who, data: merged, updated_at: new Date().toISOString() };
        const res = row
          ? await sb.from('run_user_data').update(payload).eq('user_id', who).eq('updated_at', row.updated_at).select('user_id')
          : await sb.from('run_user_data').insert(payload).select('user_id');
        if (res.error && res.error.code !== '23505') throw res.error;
        done = !res.error && res.data.length > 0;
      }
      if (!done) throw new Error('busy');
      await ensureId();
      status('✓ Synced');
      if (document.activeElement !== $('profileName')) fillProfile();
      return true;
    } catch (e) {
      console.warn('Sync failed:', e.message || e);
      status(navigator.onLine ? 'Sync problem · tap to retry' : 'Offline · saved here');
      return false;
    }
  })().finally(() => { syncing = null; if (again) { again = false; sync(); } });
  return syncing;
}
// Waits for any sync already running, then syncs the latest changes.
async function flush() { if (syncing) await syncing; return sync(); }
async function ensureId() {
  if (publicId) return;
  const read = () => sb.from('run_ids').select('public_id').eq('user_id', user.id).maybeSingle();
  let { data } = await read();
  for (let i = 0; !data && i < 3; i++) {
    await sb.from('run_ids').insert({ user_id: user.id });
    ({ data } = await read());
  }
  if (data) { publicId = data.public_id; store.set('run_id_' + user.id, publicId); $('profileId').value = publicId; }
}

/* ---------- session ---------- */
function openApp(u) {
  const switched = !user || user.id !== u.id;
  user = u;
  store.set('run_last_user', JSON.stringify({ id: u.id, email: u.email }));
  $('profileEmail').textContent = u.email;
  if (authMode === 'reset') return;
  $('auth').classList.add('hidden'); $('app').classList.remove('hidden');
  if (!switched) return;
  let cached = null; try { cached = JSON.parse(store.get(cacheKey(u.id))); } catch (e) { /* ignore bad cache */ }
  db = C.merge({}, cached || {});
  // Data saved by the previous version of Run on this device
  const owner = store.get('run_wellness_v1_owner');
  if (!owner || owner === u.id) {
    try { const old = JSON.parse(store.get('run_wellness_v1')); if (old) db = C.merge(db, old); } catch (e) { /* ignore */ }
    if (saveAfterMigration()) { store.del('run_wellness_v1'); store.del('run_wellness_v1_owner'); }
  }
  publicId = store.get('run_id_' + u.id) || '';
  checkinDirty = false; weekOffset = 0; resetForms(); render(); fillProfile(); sync();
}
function saveAfterMigration() { return store.set(cacheKey(user.id), JSON.stringify(db)); }
function closeApp(message) {
  clearTimeout(syncTimer); stopScanner();
  user = null; db = C.empty(); publicId = '';
  store.del('run_last_user');
  Object.keys(photoUrls).forEach(k => delete photoUrls[k]);
  resetForms(); clearInputs(); render();
  $('app').classList.add('hidden'); $('auth').classList.remove('hidden');
  setAuthMode('in'); $('authMessage').textContent = message || '';
}
function setAuthMode(mode) {
  authMode = mode;
  $('authTitle').textContent = { in: 'Welcome back', up: 'Create your account', forgot: 'Reset your password', reset: 'Choose a new password' }[mode];
  $('authSubmit').textContent = { in: 'Sign in', up: 'Create account', forgot: 'Email me a reset link', reset: 'Save new password' }[mode];
  $('nameRow').classList.toggle('hidden', mode !== 'up');
  $('emailRow').classList.toggle('hidden', mode === 'reset');
  $('passRow').classList.toggle('hidden', mode === 'forgot');
  $('authPassword').autocomplete = mode === 'in' ? 'current-password' : 'new-password';
  $('toUp').classList.toggle('hidden', mode === 'up' || mode === 'reset');
  $('toIn').classList.toggle('hidden', mode === 'in' || mode === 'reset');
  $('toForgot').classList.toggle('hidden', mode !== 'in');
  $('authMessage').textContent = '';
}
async function submitAuth() {
  const msg = t => { $('authMessage').textContent = t; };
  const email = $('authEmail').value.trim(), password = $('authPassword').value;
  if (!sb) return msg('Could not reach the sign-in service. Check your connection and reload.');
  if (authMode !== 'reset' && !/^\S+@\S+\.\S+$/.test(email)) return msg('Enter a valid email address.');
  if (authMode === 'in' && !password) return msg('Enter your password.');
  if ((authMode === 'up' || authMode === 'reset') && password.length < 8) return msg('Use a password with at least 8 characters.');
  const redirect = location.origin + location.pathname;
  $('authSubmit').disabled = true; msg('One moment…');
  try {
    if (authMode === 'in') {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      msg(''); $('authPassword').value = ''; openApp(data.session.user);
    } else if (authMode === 'up') {
      const { data, error } = await sb.auth.signUp({ email, password, options: { data: { display_name: $('authName').value.trim() || email.split('@')[0] }, emailRedirectTo: redirect } });
      if (error) throw error;
      $('authPassword').value = '';
      if (data.session) openApp(data.session.user);
      else { setAuthMode('in'); msg('Check your email for a confirmation link, then sign in. If you already had an account, just sign in.'); }
    } else if (authMode === 'forgot') {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: redirect });
      if (error) throw error;
      msg('If that email has an account, a reset link is on its way.');
    } else {
      const { data, error } = await sb.auth.updateUser({ password });
      if (error) throw error;
      $('authPassword').value = ''; setAuthMode('in'); user = null; openApp(data.user); toast('Password updated.');
    }
  } catch (e) { msg(e.message || 'Something went wrong. Please try again.'); }
  finally { $('authSubmit').disabled = false; }
}
async function signOut(clear) {
  if (clear && !confirm('Sign out and remove the copy of your data from this device? Synced data stays in your account.')) return;
  const saved = await flush();
  if (!saved && !confirm('Some changes may not be synced yet. ' + (clear ? 'Clearing will lose them. ' : 'They will stay on this device until you sign in again. ') + 'Continue?')) return;
  const id = user.id;
  closeApp('Signed out.');
  if (clear) { store.del(cacheKey(id)); store.del('run_id_' + id); store.del('run_wellness_v1'); store.del('run_wellness_v1_owner'); await idb.clear().catch(() => {}); }
  // Only this device: your other devices stay signed in.
  const out = await sb.auth.signOut({ scope: 'local' }).catch(error => ({ error }));
  if (out?.error) store.del('sb-' + new URL(SUPABASE_URL).hostname.split('.')[0] + '-auth-token');
}
function start() {
  setAuthMode('in');
  if (location.hash.includes('error_description')) toast(decodeURIComponent(location.hash.split('error_description=')[1].split('&')[0].replace(/\+/g, ' ')));
  if (location.hash.includes('type=recovery')) setAuthMode('reset');
  showTab(location.hash.slice(1));
  let last = null; try { last = JSON.parse(store.get('run_last_user')); } catch (e) { /* none */ }
  // Show cached data right away; the session check follows.
  if (last && authMode !== 'reset') openApp(last); else $('auth').classList.remove('hidden');
  if (!sb) { if (!last) $('authMessage').textContent = 'Could not load the sign-in service. Connect to the internet and reload.'; status('Offline · saved here'); return; }
  sb.auth.onAuthStateChange((event, session) => setTimeout(() => {
    if (event === 'PASSWORD_RECOVERY') { setAuthMode('reset'); $('app').classList.add('hidden'); $('auth').classList.remove('hidden'); return; }
    if (session) { const first = !user; openApp(session.user); if (!first && event === 'INITIAL_SESSION') sync(); }
    else if (user && (event === 'SIGNED_OUT' || (event === 'INITIAL_SESSION' && navigator.onLine))) closeApp('Please sign in again.');
  }, 0));
}

/* ---------- navigation ---------- */
function showTab(tab) {
  if (!['home', 'food', 'move', 'goals', 'scan', 'settings'].includes(tab)) tab = 'home';
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === tab));
  document.querySelectorAll('.tabs button').forEach(b => { b.classList.toggle('active', b.dataset.tab === tab); b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'); });
  if (tab !== 'scan') stopScanner();
}
function go(tab, focus) {
  showTab(tab); history.replaceState(null, '', '#' + tab); window.scrollTo(0, 0);
  if (focus) $(focus).focus({ preventScroll: false });
}

/* ---------- forms ---------- */
function resetFoodForm() {
  editing.food = null; foodPhoto = { blob: null, path: '' }; foodNutrition = null; foodRead = null;
  $('foodForm').reset(); $('foodDate').value = today();
  const h = new Date().getHours(); $('foodType').value = h < 11 ? 'Breakfast' : h < 15 ? 'Lunch' : h < 17 ? 'Snack' : h < 22 ? 'Dinner' : 'Snack';
  $('foodFormTitle').textContent = 'Add to your journal'; $('foodSubmit').textContent = 'Add to journal';
  $('foodCancel').classList.add('hidden'); showFoodPhoto('');  showFoodNutrition();
}
function resetActForm() { editing.act = null; $('actForm').reset(); $('actDate').value = today(); $('actFormTitle').textContent = 'Log an activity'; $('actSubmit').textContent = 'Save activity'; $('actCancel').classList.add('hidden'); }
function resetGoalForm() { editing.goal = null; $('goalForm').reset(); $('goalFormTitle').textContent = 'New habit goal'; $('goalSubmit').textContent = 'Add habit'; $('goalCancel').classList.add('hidden'); }
function resetWgForm() { editing.wg = null; $('wgForm').reset(); $('wgFormTitle').textContent = 'New workout goal'; $('wgSubmit').textContent = 'Add workout goal'; $('wgCancel').classList.add('hidden'); wgKind(); }
function resetForms() { resetFoodForm(); resetActForm(); resetGoalForm(); resetWgForm(); }
function clearInputs() {
  ['checkinForm', 'labelForm', 'barcodeForm', 'passwordForm', 'emailForm'].forEach(f => $(f).reset());
  ['foodSearch', 'actSearch', 'watchPhoto', 'labelPhoto', 'barcodePhoto', 'importFile', 'labelText', 'profileName', 'profileId'].forEach(i => { $(i).value = ''; });
  ['watchPreview', 'labelPreview'].forEach(i => $(i).classList.add('hidden'));
  $('productResult').innerHTML = ''; scanned = null; $('profileEmail').textContent = '';
}
const wgKind = () => { const m = $('wgKind').value === 'minutes'; $('wgMinutesRow').classList.toggle('hidden', !m); $('wgDaysRow').classList.toggle('hidden', m); };
function showFoodPhoto(url) {
  const img = $('foodPreview');
  if (url) img.src = url; else img.removeAttribute('src');
  img.classList.toggle('hidden', !url); $('photoRemove').classList.toggle('hidden', !url);
}
const macros = n => !n ? '' : '<div class="macros">' + [['Protein', n.protein], ['Carbs', n.carbs], ['Fat', n.fat], ['Fiber', n.fiber]].filter(x => x[1] != null).map(x => `<span>${x[0]} ${esc(x[1])} g</span>`).join('') + `</div><div class="small">${esc(n.basis)}</div>`;
function showFoodNutrition() { $('foodNutrition').innerHTML = foodNutrition ? macros(foodNutrition) + '<button type="button" class="link" data-action="nutrition-remove">Remove nutrition info</button>' : ''; }

function upsert(list, id, fields) {
  const i = db[list].findIndex(x => x.id === id);
  const item = { ...(i < 0 ? { id: uid() } : db[list][i]), ...fields, u: Date.now() };
  if (i < 0) db[list].unshift(item); else db[list][i] = item;
  db = C.merge({}, db);
}
function remove(list, id, label) {
  if (!confirm('Delete ' + label + '?')) return false;
  const item = db[list].find(x => x.id === id);
  if (item?.photo) removePhoto(item.photo);
  db.deleted[id] = Date.now();
  db[list] = db[list].filter(x => x.id !== id);
  changed(); toast('Deleted.');
  return true;
}

async function saveFood() {
  const name = $('foodName').value.trim() || (foodPhoto.blob || foodPhoto.path ? $('foodType').value + ' photo' : '');
  if (!name) return toast('Add what you had, or choose a photo.');
  if (!$('foodDate').value) return toast('Choose a date.');
  const old = db.food.find(x => x.id === editing.food);
  const fields = { name, type: $('foodType').value, date: $('foodDate').value, details: $('foodDetails').value.trim(), notes: $('foodNotes').value.trim(), nutrition: foodNutrition };
  const who = user.id;
  $('foodSubmit').disabled = true;
  try {
    let path = foodPhoto.path;
    if (foodPhoto.blob) {
      path = who + '/' + uid() + '.jpg';
      await idb.put({ path, blob: foodPhoto.blob, owner: who, pending: true });
    }
    if (!user || user.id !== who) return;
    if (old?.photo && old.photo !== path) await removePhoto(old.photo);
    upsert('food', editing.food, { ...fields, photo: path });
    toast(old ? 'Entry updated.' : 'Added to your journal.');
    resetFoodForm(); changed();
  } catch (e) { toast('Could not save the photo on this device.'); }
  finally { $('foodSubmit').disabled = false; }
}
function editFood(id) {
  const x = db.food.find(f => f.id === id); if (!x) return;
  resetFoodForm(); editing.food = id;
  $('foodName').value = x.name; $('foodType').value = x.type; $('foodDate').value = x.date; $('foodDetails').value = x.details; $('foodNotes').value = x.notes;
  foodPhoto.path = x.photo; foodNutrition = x.nutrition; showFoodNutrition();
  if (x.photo) { $('photoRemove').classList.remove('hidden'); photoUrl(x.photo).then(u => { if (editing.food === id && !foodPhoto.blob && foodPhoto.path) showFoodPhoto(u); }); }
  $('foodFormTitle').textContent = 'Edit entry'; $('foodSubmit').textContent = 'Save changes'; $('foodCancel').classList.remove('hidden');
  go('food', 'foodName');
}
function saveActivity() {
  const name = $('actName').value.trim(), duration = Number($('actDuration').value), old = db.activities.find(x => x.id === editing.act);
  if (!name) return toast('Name the activity.');
  if (!(duration >= 1 && duration <= 1440) && !(old && old.duration === 0 && duration === 0)) return toast('Enter the minutes (1–1440).');
  if (!$('actDate').value) return toast('Choose a date.');
  upsert('activities', editing.act, { name, duration, date: $('actDate').value, feel: $('actFeel').value, notes: $('actNotes').value.trim() });
  toast(old ? 'Activity updated.' : 'Nice — activity saved.'); resetActForm(); changed();
}
function editActivity(id) {
  const x = db.activities.find(a => a.id === id); if (!x) return;
  resetActForm(); editing.act = id;
  if (x.feel && ![...$('actFeel').options].some(o => o.value === x.feel)) $('actFeel').add(new Option(x.feel));
  $('actName').value = x.name; $('actDuration').value = x.duration || ''; $('actDate').value = x.date; $('actFeel').value = x.feel; $('actNotes').value = x.notes;
  $('actFormTitle').textContent = 'Edit activity'; $('actSubmit').textContent = 'Save changes'; $('actCancel').classList.remove('hidden');
  go('move', 'actName');
}
function saveGoal() {
  const name = $('goalName').value.trim(); if (!name) return toast('Name your habit.');
  const old = db.goals.find(g => g.id === editing.goal);
  upsert('goals', editing.goal, { name, days: Number($('goalDays').value), marks: old?.marks || {}, created: old?.created || today() });
  toast(old ? 'Habit updated.' : 'Habit added.'); resetGoalForm(); changed();
}
function saveWorkoutGoal() {
  const name = $('wgName').value.trim(); if (!name) return toast('Name the activity.');
  const kind = $('wgKind').value, minutes = Number($('wgMinutes').value);
  if (kind === 'minutes' && !(minutes >= 10 && minutes <= 600)) return toast('Choose 10–600 minutes a week.');
  const old = db.workoutGoals.find(g => g.id === editing.wg);
  upsert('workoutGoals', editing.wg, { name, kind, days: Number($('wgDays').value), minutes, marks: old?.marks || {}, created: old?.created || today() });
  toast(old ? 'Goal updated.' : 'Workout goal added.'); resetWgForm(); changed();
}
function editGoal(list, id) {
  const g = db[list].find(x => x.id === id); if (!g) return;
  if (list === 'goals') {
    editing.goal = id; $('goalName').value = g.name; $('goalDays').value = g.days;
    $('goalFormTitle').textContent = 'Edit habit'; $('goalSubmit').textContent = 'Save changes'; $('goalCancel').classList.remove('hidden'); go('goals', 'goalName');
  } else {
    editing.wg = id; $('wgName').value = g.name; $('wgKind').value = g.kind; $('wgDays').value = g.days; $('wgMinutes').value = g.minutes; wgKind();
    $('wgFormTitle').textContent = 'Edit workout goal'; $('wgSubmit').textContent = 'Save changes'; $('wgCancel').classList.remove('hidden'); go('goals', 'wgName');
  }
}
function toggleMark(list, id, date) {
  const g = db[list].find(x => x.id === id); if (!g || date > today()) return;
  const on = C.goalWeek(g, db.activities, date).on[C.weekDates(date).indexOf(date)];
  g.marks[date] = { v: !on, u: Date.now() };
  changed();
}

/* ---------- rendering ---------- */
const emptyMsg = t => `<p class="muted">${t}</p>`;
function foodEntry(x, actions) {
  return `<div class="entry"><b>${esc(x.name)}</b><span class="small">${esc(x.type)} · ${nice(x.date)}</span>` +
    (x.photo ? `<img class="thumb" data-photo="${esc(x.photo)}" alt="Photo of ${esc(x.name)}">` : '') +
    (x.details ? `<p>${esc(x.details)}</p>` : '') + (x.notes ? `<p class="muted">${esc(x.notes)}</p>` : '') + macros(x.nutrition) +
    (actions ? `<div class="actions"><button class="secondary" data-action="food-edit" data-id="${esc(x.id)}">Edit</button><button class="secondary" data-action="food-delete" data-id="${esc(x.id)}">Delete</button></div>` : '') + '</div>';
}
function actEntry(x, actions) {
  return `<div class="entry"><b>${esc(x.name)}</b><span class="small">${x.duration ? x.duration + ' min · ' : ''}${esc(x.feel)} · ${nice(x.date)}</span>` +
    (x.notes ? `<p class="muted">${esc(x.notes)}</p>` : '') +
    (actions ? `<div class="actions"><button class="secondary" data-action="act-edit" data-id="${esc(x.id)}">Edit</button><button class="secondary" data-action="act-delete" data-id="${esc(x.id)}">Delete</button></div>` : '') + '</div>';
}
function goalCard(list, g) {
  const t = today(), w = C.goalWeek(g, db.activities, t), s = C.streak(g, db.activities, t);
  const minutes = g.kind === 'minutes', ti = w.dates.indexOf(t);
  const dots = w.dates.map((d, i) => {
    const cls = (w.on[i] ? 'on ' : '') + (d === t ? 'now' : ''), letter = 'MTWTFSS'[i];
    return minutes ? `<span class="${cls}">${letter}</span>` : `<button class="${cls}" data-action="mark" data-list="${list}" data-id="${esc(g.id)}" data-date="${d}" ${d > t ? 'disabled' : ''} aria-pressed="${w.on[i]}" aria-label="${nice(d)}">${letter}</button>`;
  }).join('');
  return `<div class="entry"><b>${esc(g.name)}</b><span class="small">${w.done} of ${w.target} ${minutes ? 'minutes' : 'days'} this week${s ? ` · 🌱 ${s}-week streak` : ''}</span>
    <div class="days">${dots}</div><div class="progress"><i style="width:${Math.min(100, w.done / w.target * 100)}%"></i></div>
    <div class="small">${w.met ? 'You reached your plan — enjoy it. Extra is never required.' : w.done ? 'Nice progress, at your pace.' : 'A fresh week. Start whenever it suits you.'}</div>
    <div class="actions">${minutes ? '' : `<button class="${w.on[ti] ? 'secondary' : ''}" data-action="mark" data-list="${list}" data-id="${esc(g.id)}" data-date="${t}">${w.on[ti] ? '✓ Done today · Undo' : 'Mark done today'}</button>`}
    <button class="secondary" data-action="goal-edit" data-list="${list}" data-id="${esc(g.id)}">Edit</button><button class="secondary" data-action="goal-delete" data-list="${list}" data-id="${esc(g.id)}">Delete</button></div></div>`;
}
function renderHome() {
  const t = today(), h = new Date().getHours();
  const food = db.food.filter(x => x.date === t), acts = db.activities.filter(x => x.date === t), water = db.water[t]?.n || 0, check = db.checkins[t];
  $('todayLabel').textContent = nice(t, { weekday: 'long', month: 'long', day: 'numeric' });
  $('greeting').textContent = (h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening') + (displayName() ? ', ' + displayName() : '');
  $('dailyNote').textContent = check?.energy === 'Need a rest' ? 'Listening to your body counts. Rest is welcome today.' : food.length || acts.length || water ? 'You’ve checked in with yourself today. Nicely done.' : 'No pressure. Start wherever you are.';
  $('waterCount').textContent = water;
  const r = db.profile.reminders || {}, notes = [];
  if (C.needsRest(db.activities, t)) notes.push('🛌 You’ve been moving a lot lately. A rest or gentle day helps your body recover.');
  if (r.water && !water) notes.push('💧 Water check-in: have you had something to drink?');
  if (r.stretch) notes.push('🧘 A short stretch or screen break might feel good.');
  if (r.rest && (h >= 19 || h < 5)) notes.push('🌙 Time to start winding down.');
  $('reminders').innerHTML = notes.map(n => `<div class="notice">${n}</div>`).join('');
  $('todayFood').innerHTML = food.map(x => foodEntry(x)).join('') || emptyMsg('Nothing logged yet.');
  $('todayMove').innerHTML = acts.map(x => actEntry(x)).join('') || emptyMsg('No activity logged. Rest days count too.');
  const habits = [...db.goals.map(g => ['goals', g]), ...db.workoutGoals.filter(g => g.kind !== 'minutes').map(g => ['workoutGoals', g])];
  $('todayGoals').innerHTML = habits.map(([list, g]) => {
    const w = C.goalWeek(g, db.activities, t), on = w.on[w.dates.indexOf(t)];
    return `<div class="entry"><b>${esc(g.name)}</b><span class="small">${w.done} of ${w.target} this week</span><div class="actions"><button class="${on ? 'secondary' : ''}" data-action="mark" data-list="${list}" data-id="${esc(g.id)}" data-date="${t}">${on ? '✓ Done · Undo' : 'Mark done'}</button></div></div>`;
  }).join('') || emptyMsg('Add a habit in the Goals tab.');
  if (!checkinDirty) { $('energy').value = check?.energy || ''; $('mood').value = check?.mood || ''; $('sleep').value = check?.sleep ?? ''; $('checkNote').value = check?.note || ''; }
  renderSummary();
}
function renderSummary() {
  const anchor = C.addDays(today(), weekOffset * 7), dates = C.weekDates(anchor), inWeek = x => dates.includes(x.date);
  const food = db.food.filter(inWeek), acts = db.activities.filter(inWeek);
  const checks = dates.map(d => db.checkins[d]).filter(Boolean), sleep = checks.map(c => c.sleep).filter(v => v != null);
  const common = k => { const n = {}; checks.forEach(c => c[k] && (n[c[k]] = (n[c[k]] || 0) + 1)); return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || '—'; };
  const goals = [...db.goals, ...db.workoutGoals];
  const stats = [
    ['Days journaled', new Set(food.map(x => x.date)).size], ['Active days', new Set(acts.map(x => x.date)).size],
    ['Minutes moved', acts.reduce((s, a) => s + a.duration, 0)], ['Glasses of water', dates.reduce((s, d) => s + (db.water[d]?.n || 0), 0)],
    ['Average sleep (h)', sleep.length ? (sleep.reduce((a, b) => a + b, 0) / sleep.length).toFixed(1) : '—'],
    ['Usual energy', common('energy')], ['Usual mood', common('mood')],
    ['Goals reached', goals.filter(g => C.goalWeek(g, db.activities, anchor).met).length + ' of ' + goals.length]
  ];
  $('weekLabel').textContent = nice(dates[0], { month: 'short', day: 'numeric' }) + ' – ' + nice(dates[6], { month: 'short', day: 'numeric' });
  $('summary').innerHTML = '<div class="stats">' + stats.map(s => `<div class="stat"><b>${esc(s[1])}</b><span>${s[0]}</span></div>`).join('') + '</div>';
  document.querySelector('[data-action=week][data-n="1"]').disabled = weekOffset >= 0;
}
function renderFood() {
  const q = $('foodSearch').value.trim().toLowerCase(), f = $('foodFilter').value;
  const list = db.food.filter(x => (!f || x.type === f) && (!q || [x.name, x.details, x.notes, x.type, x.date, nice(x.date)].join(' ').toLowerCase().includes(q)));
  let html = '', last = '';
  const order = x => C.MEALS.indexOf(x.type);
  list.slice().sort((a, b) => b.date.localeCompare(a.date) || order(a) - order(b)).slice(0, foodLimit).forEach(x => {
    if (x.date !== last) { html += `<h3>${x.date === today() ? 'Today' : nice(x.date)}</h3>`; last = x.date; }
    html += foodEntry(x, true);
  });
  if (list.length > foodLimit) html += '<button class="secondary" data-action="more-food">Show more</button>';
  $('foodList').innerHTML = html || emptyMsg(db.food.length ? 'No matches.' : 'Your journal is empty. Add your first entry.');
}
function renderMove() {
  const q = $('actSearch').value.trim().toLowerCase();
  const list = db.activities.filter(x => !q || [x.name, x.notes, x.feel, x.date, nice(x.date)].join(' ').toLowerCase().includes(q));
  $('actList').innerHTML = list.slice(0, actLimit).map(x => actEntry(x, true)).join('') + (list.length > actLimit ? '<button class="secondary" data-action="more-act">Show more</button>' : '') || emptyMsg(db.activities.length ? 'No matches.' : 'No activities yet.');
}
function renderProducts() {
  $('productList').innerHTML = db.products.map(p => `<div class="entry"><b>${esc(p.name)}</b><span class="small">${esc(p.brand || p.barcode)}</span>${macros(p.nutrition)}
    ${p.ingredients ? `<details><summary>Ingredients</summary><p>${esc(p.ingredients)}</p></details>` : ''}
    <div class="actions"><button class="secondary" data-action="product-use" data-id="${esc(p.id)}">Add to journal</button><button class="secondary" data-action="product-delete" data-id="${esc(p.id)}">Delete</button></div></div>`).join('') || emptyMsg('Products you save appear here.');
}
function render() {
  renderHome(); renderFood(); renderMove(); renderProducts();
  $('goalList').innerHTML = db.goals.map(g => goalCard('goals', g)).join('') || emptyMsg('No habits yet.');
  $('wgList').innerHTML = db.workoutGoals.map(g => goalCard('workoutGoals', g)).join('') || emptyMsg('No workout goals yet.');
  document.querySelectorAll('[data-reminder]').forEach(c => { c.checked = !!db.profile.reminders?.[c.dataset.reminder]; });
  fillPhotos();
}
function fillProfile() { $('profileName').value = displayName(); $('profileId').value = publicId || 'Assigned at first sync'; }

/* ---------- scanning ---------- */
const ZXING = 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js';
const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
let scanRun = 0;
async function startScanner() {
  stopScanner(); const run = scanRun;
  $('scanStatus').textContent = 'Starting camera…';
  try {
    await loadScript(ZXING);
    if (run !== scanRun) return;
    reader = new window.ZXing.BrowserMultiFormatReader();
    $('scanVideo').classList.remove('hidden'); $('scanStatus').textContent = 'Point the camera at the barcode…';
    await reader.decodeFromConstraints({ video: { facingMode: 'environment' } }, $('scanVideo'), result => {
      if (result && run === scanRun) { $('barcode').value = result.getText(); stopScanner(); lookup(); }
    });
    if (run !== scanRun) stopCamera();
  } catch (e) { if (run === scanRun) { stopScanner(); $('scanStatus').textContent = 'Could not use the camera (' + (e.message || e.name) + '). Choose a photo or type the number.'; } }
}
function stopCamera() {
  const v = $('scanVideo'); v.srcObject?.getTracks().forEach(t => t.stop()); v.srcObject = null; v.classList.add('hidden');
}
function stopScanner() { scanRun++; if (reader) { reader.reset(); reader = null; } stopCamera(); }
async function barcodeFromPhoto(file) {
  $('scanStatus').textContent = 'Reading barcode…';
  const url = URL.createObjectURL(await shrink(file, 1600, 0.9));
  try {
    await loadScript(ZXING);
    const result = await new window.ZXing.BrowserMultiFormatReader().decodeFromImageUrl(url);
    $('barcode').value = result.getText(); lookup();
  } catch (e) { $('scanStatus').textContent = 'No barcode found in that photo. Try a closer, sharper one, or type the number.'; }
  finally { URL.revokeObjectURL(url); }
}
async function lookup() {
  const code = $('barcode').value.trim();
  if (!/^\d{6,14}$/.test(code)) return toast('Enter the barcode digits.');
  $('scanStatus').textContent = 'Looking up product…'; $('productResult').innerHTML = ''; scanned = null;
  try {
    const r = await fetch('https://world.openfoodfacts.org/api/v2/product/' + code + '.json?fields=product_name,brands,ingredients_text,serving_size,nutriments');
    if (!r.ok && r.status !== 404) throw new Error('Lookup service unavailable. Try again shortly.');
    const p = (await r.json()).product;
    if (!p) throw new Error('Product not found. You can use the label reader instead.');
    const n = p.nutriments || {}, round = v => C.num(v, 0, 10000) === null ? null : Math.round(v * 10) / 10;
    scanned = { name: p.product_name || 'Product ' + code, brand: p.brands || '', barcode: code, ingredients: p.ingredients_text || '', nutrition: { protein: round(n.proteins_100g), carbs: round(n.carbohydrates_100g), fat: round(n.fat_100g), fiber: round(n.fiber_100g), basis: 'per 100 g or ml' } };
    $('productResult').innerHTML = `<div class="notice"><b>${esc(scanned.name)}</b><br>${esc(scanned.brand)}${macros(scanned.nutrition) || '<p>No nutrition values listed.</p>'}<p><b>Ingredients:</b> ${esc(scanned.ingredients || 'Not listed')}</p>${p.serving_size ? `<p>Package serving size: ${esc(p.serving_size)}</p>` : ''}<div class="actions"><button data-action="scan-save">Save product</button><button class="secondary" data-action="scan-journal">Add to journal</button></div></div>`;
    $('scanStatus').textContent = 'Found. Check it against the package.';
  } catch (e) { $('scanStatus').textContent = navigator.onLine ? (e.message === 'Failed to fetch' ? 'Could not reach the product database.' : e.message) : 'You’re offline. Barcode lookup needs a connection.'; }
}
function saveProduct(p) {
  if (!p.name) return toast('Give the product a name.');
  const old = db.products.find(x => (p.barcode && x.barcode === p.barcode) || (!p.barcode && !x.barcode && x.name === p.name));
  upsert('products', old?.id, p); changed(); toast('Product saved.');
}
function toJournal(p) {
  resetFoodForm();
  $('foodName').value = p.name; $('foodType').value = 'Snack'; $('foodDetails').value = p.ingredients || '';
  foodNutrition = p.nutrition || null; showFoodNutrition(); $('foodCancel').classList.remove('hidden'); go('food', 'foodName'); toast('Check the details, then tap “Add to journal”.');
}
function labelProduct() {
  const v = id => C.num($(id).value, 0, 10000);
  const n = { protein: v('labProtein'), carbs: v('labCarbs'), fat: v('labFat'), fiber: v('labFiber'), basis: $('labBasis').value.trim() };
  return { name: $('labName').value.trim(), brand: '', barcode: '', ingredients: $('labIngredients').value.trim(), nutrition: ['protein', 'carbs', 'fat', 'fiber'].some(k => n[k] !== null) ? n : null };
}
async function ocr(inputId, statusId) {
  const file = $(inputId).files[0];
  if (!file) { toast('Choose a photo first.'); return null; }
  const out = $(statusId); out.textContent = 'Preparing… the first time downloads the reader.';
  try {
    const image = await shrink(file, 2000, 0.92);
    await loadScript(TESSERACT);
    const r = await window.Tesseract.recognize(image, 'eng', { logger: m => { if (m.status === 'recognizing text') out.textContent = 'Reading… ' + Math.round(m.progress * 100) + '%'; } });
    return r.data.text;
  } catch (e) { out.textContent = 'Could not read the image. ' + (e.message || 'Try another photo.'); return null; }
}
async function readLabel() {
  const text = await ocr('labelPhoto', 'ocrStatus'); if (text === null) return;
  const p = C.parseLabel(text);
  $('labProtein').value = p.protein ?? ''; $('labCarbs').value = p.carbs ?? ''; $('labFat').value = p.fat ?? ''; $('labFiber').value = p.fiber ?? '';
  $('labBasis').value = p.basis; $('labIngredients').value = p.ingredients; $('labelText').value = C.hideEnergy(text);
  $('ocrStatus').textContent = 'Done. Check the values against the package and add a name.';
}
async function readWatch() {
  const text = await ocr('watchPhoto', 'watchStatus'); if (text === null) return;
  const w = C.parseWorkout(text);
  resetActForm();
  $('actName').value = w.name || 'Watch workout'; $('actDuration').value = w.minutes ?? '';
  $('actNotes').value = w.notes || C.hideEnergy(text).trim().slice(0, 400);
  $('watchStatus').textContent = w.minutes ? 'Filled in the form above. Check it, then save.' : 'Couldn’t find the duration. Add the minutes above, then save.';
  $('actForm').scrollIntoView({ behavior: 'smooth' });
}

/* ---------- backup and data ---------- */
function exportData() {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob([JSON.stringify({ app: 'run', exported: new Date().toISOString(), ...db }, null, 2)], { type: 'application/json' }));
  a.href = url; a.download = 'run-backup-' + today() + '.json'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function importData() {
  const f = $('importFile').files[0]; if (!f) return toast('Choose a backup file first.');
  if (!user) return;
  try {
    const d = JSON.parse(await f.text());
    if (!d || typeof d !== 'object' || !['food', 'activities', 'goals'].some(k => Array.isArray(d[k]))) throw new Error();
    // Only keep links to photos that belong to this account.
    (Array.isArray(d.food) ? d.food : []).forEach(x => { if (x && x.photo && !String(x.photo).startsWith(user.id + '/')) x.photo = ''; });
    db = C.importBackup(db, d, Date.now()); $('importFile').value = ''; changed(); fillProfile(); toast('Backup imported.');
  } catch (e) { toast('That file doesn’t look like a Run backup.'); }
}
async function deleteData() {
  if (!navigator.onLine) return toast('Connect to the internet to delete your data.');
  if (!confirm('Delete all your Run entries, goals and photos on every device? This cannot be undone. Export a backup first if you want one.')) return;
  const paths = db.food.map(x => x.photo).filter(Boolean);
  for (const p of paths) await removePhoto(p);
  const name = db.profile.name, now = Date.now();
  db = C.empty(); db.resetAt = now; db.profile = { name, reminders: {}, u: now }; db = C.merge({}, db);
  resetForms(); changed(); clearTimeout(syncTimer);
  toast(await flush() ? 'Your Run data was deleted.' : 'Deleted here. It will finish when sync works.');
}

/* ---------- events ---------- */
const actions = {
  go: d => go(d.tab, d.focus),
  'auth-mode': d => setAuthMode(d.mode),
  'sync-now': () => sync(),
  water: d => { const t = today(); db.water[t] = { n: C.num((db.water[t]?.n || 0) + Number(d.n), 0, 30), u: Date.now() }; changed(); },
  week: d => { weekOffset = Math.min(0, weekOffset + Number(d.n)); renderSummary(); },
  'food-edit': d => editFood(d.id),
  'food-delete': d => { if (remove('food', d.id, 'this entry') && editing.food === d.id) resetFoodForm(); },
  'food-cancel': resetFoodForm,
  'photo-remove': () => { foodRead = null; foodPhoto = { blob: null, path: '' }; $('foodPhoto').value = ''; showFoodPhoto(''); },
  'nutrition-remove': () => { foodNutrition = null; showFoodNutrition(); },
  'more-food': () => { foodLimit += 40; renderFood(); fillPhotos(); },
  'more-act': () => { actLimit += 40; renderMove(); },
  'act-edit': d => editActivity(d.id),
  'act-delete': d => { if (remove('activities', d.id, 'this activity') && editing.act === d.id) resetActForm(); },
  'act-cancel': resetActForm,
  mark: d => toggleMark(d.list, d.id, d.date),
  'goal-edit': d => editGoal(d.list, d.id),
  'goal-delete': d => { if (remove(d.list, d.id, 'this goal')) { if (editing.goal === d.id) resetGoalForm(); if (editing.wg === d.id) resetWgForm(); } },
  'goal-cancel': resetGoalForm,
  'wg-cancel': resetWgForm,
  'scan-start': startScanner,
  'scan-stop': () => { stopScanner(); $('scanStatus').textContent = 'Camera stopped.'; },
  'scan-save': () => scanned && saveProduct(scanned),
  'scan-journal': () => scanned && toJournal(scanned),
  'read-label': readLabel,
  'read-watch': readWatch,
  'label-journal': () => { const p = labelProduct(); if (!p.name) return toast('Give the product a name.'); toJournal(p); },
  'copy-label': () => { const t = $('labelText').value; if (!t) return toast('Nothing to copy yet.'); (navigator.clipboard?.writeText(t) || Promise.reject()).then(() => toast('Copied.'), () => toast('Select the text and copy it manually.')); },
  'product-use': d => { const p = db.products.find(x => x.id === d.id); if (p) toJournal(p); },
  'product-delete': d => remove('products', d.id, 'this product'),
  'sign-out': () => signOut(false),
  'sign-out-clear': () => signOut(true),
  export: exportData,
  import: importData,
  'delete-data': deleteData
};
document.addEventListener('click', e => {
  const tab = e.target.closest('.tabs button'); if (tab) return go(tab.dataset.tab);
  const b = e.target.closest('[data-action]'); if (b && actions[b.dataset.action]) actions[b.dataset.action](b.dataset);
});
const onSubmit = (id, fn) => $(id).addEventListener('submit', e => { e.preventDefault(); fn(); });
onSubmit('authForm', submitAuth);
onSubmit('foodForm', saveFood);
onSubmit('actForm', saveActivity);
onSubmit('goalForm', saveGoal);
onSubmit('wgForm', saveWorkoutGoal);
onSubmit('barcodeForm', lookup);
onSubmit('labelForm', () => saveProduct(labelProduct()));
onSubmit('checkinForm', () => {
  const sleep = C.num($('sleep').value, 0, 24);
  db.checkins[today()] = { energy: $('energy').value, mood: $('mood').value, sleep, note: $('checkNote').value.trim(), u: Date.now() };
  checkinDirty = false; changed(); toast('Check-in saved.');
});
onSubmit('profileForm', () => { db.profile = { ...db.profile, name: $('profileName').value.trim() || 'Run user', u: Date.now() }; changed(); toast('Name saved.'); });
onSubmit('passwordForm', async () => {
  const password = $('newPassword').value; if (password.length < 8) return toast('Use at least 8 characters.');
  if (!sb) return toast('You’re offline.');
  const { error } = await sb.auth.updateUser({ password });
  if (!error) $('newPassword').value = '';
  toast(error ? error.message : 'Password changed.');
});
onSubmit('emailForm', async () => {
  const email = $('newEmail').value.trim(); if (!/^\S+@\S+\.\S+$/.test(email)) return toast('Enter a valid email.');
  if (!sb) return toast('You’re offline.');
  const { error } = await sb.auth.updateUser({ email }, { emailRedirectTo: location.origin + location.pathname });
  toast(error ? error.message : 'Check your email to confirm the change.');
});
$('checkinForm').addEventListener('input', () => { checkinDirty = true; });
$('foodSearch').addEventListener('input', () => { foodLimit = 40; renderFood(); fillPhotos(); });
$('foodFilter').addEventListener('change', () => { foodLimit = 40; renderFood(); fillPhotos(); });
$('actSearch').addEventListener('input', () => { actLimit = 40; renderMove(); });
$('wgKind').addEventListener('change', wgKind);
document.querySelectorAll('[data-reminder]').forEach(c => c.addEventListener('change', () => {
  db.profile = { ...db.profile, reminders: { ...db.profile.reminders, [c.dataset.reminder]: c.checked }, u: Date.now() }; changed();
}));
$('foodPhoto').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  const job = foodRead = {};
  $('foodSubmit').disabled = true;
  try {
    const blob = await shrink(file);
    if (job !== foodRead) return;
    foodPhoto = { blob, path: '' }; showFoodPhoto(URL.createObjectURL(blob));
  } catch (err) { if (job === foodRead) { $('foodPhoto').value = ''; toast('That image could not be opened. Try a JPG or PNG.'); } }
  finally { $('foodSubmit').disabled = false; }
});
[['watchPhoto', 'watchPreview'], ['labelPhoto', 'labelPreview']].forEach(([input, img]) => $(input).addEventListener('change', e => {
  const f = e.target.files[0]; $(img).classList.toggle('hidden', !f); if (f) $(img).src = URL.createObjectURL(f);
}));
$('barcodePhoto').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) barcodeFromPhoto(f).catch(() => { $('scanStatus').textContent = 'That image could not be opened.'; }); });
window.addEventListener('online', () => sync());
window.addEventListener('offline', () => status('Offline · saved here'));
window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));
document.addEventListener('visibilitychange', () => { if (document.hidden) stopScanner(); else if (user) { render(); sync(); } });
window.addEventListener('storage', e => { if (user && e.key === cacheKey(user.id) && e.newValue) { db = C.merge(db, JSON.parse(e.newValue)); render(); } });
setInterval(() => { if (user && !document.hidden) sync(); }, 20000);

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
start();
})();
