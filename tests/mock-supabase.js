// Test stand-in for supabase-js. Data lives in the test process so two "devices" share it.
window.supabase = { createClient() {
  const rpc = async (op, args) => (await fetch('https://mock.test/' + op, { method: 'POST', body: JSON.stringify(args) })).json();
  const subs = [], KEY = 'mock-session';
  const session = () => JSON.parse(localStorage.getItem(KEY) || 'null');
  const emit = (e, s) => subs.forEach(f => f(e, s));
  const set = user => { const s = { user }; localStorage.setItem(KEY, JSON.stringify(s)); emit('SIGNED_IN', s); return s; };
  class Q {
    constructor(table) { this.a = { table, op: 'select', eq: {}, uid: session()?.user.id }; }
    select() { return this; } insert(v) { this.a.op = 'insert'; this.a.value = v; return this; } update(v) { this.a.op = 'update'; this.a.value = v; return this; }
    eq(k, v) { this.a.eq[k] = v; return this; } maybeSingle() { this.a.single = true; return this; }
    then(ok, fail) { return rpc('db', this.a).then(ok, fail); }
  }
  return {
    from: t => new Q(t),
    storage: { from: () => ({
      upload: async (path, blob) => rpc('upload', { path, uid: session()?.user.id, size: blob.size }),
      remove: async paths => rpc('remove', { paths }),
      download: async path => { const r = await rpc('download', { path, uid: session()?.user.id }); return r.error ? r : { data: await (await fetch('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=')).blob(), error: null }; }
    }) },
    auth: {
      onAuthStateChange(f) { subs.push(f); setTimeout(() => f('INITIAL_SESSION', session()), 0); return {}; },
      async signUp(a) { const r = await rpc('signup', a); if (r.error) return { data: {}, error: r.error }; return { data: { session: set(r.user) }, error: null }; },
      async signInWithPassword(a) { const r = await rpc('signin', a); if (r.error) return { data: {}, error: r.error }; return { data: { session: set(r.user) }, error: null }; },
      async signOut() { localStorage.removeItem(KEY); emit('SIGNED_OUT', null); return { error: null }; },
      async updateUser(a) { await rpc('updateUser', { ...a, uid: session().user.id }); return { data: { user: session().user }, error: null }; },
      async resetPasswordForEmail() { return { error: null }; }
    }
  };
} };
