// Local-only in-memory stand-in for the Supabase client. Never deployed:
// dev/ is git-ignored and the deploy workflow copies only the app files.
// Enable it by setting MOCK: true in your local env.js.

let seq = 1;
const sampleGifts = [
  g("Charlotte", "Lego Friends treehouse", "Us", 89.99, "Want", "Ordered", "Austin", "Amazon"),
  g("Charlotte", "Rain boots", "Us", 32, "Wear", "Arrived", "Wife", "Target"),
  g("Charlotte", "Chapter book set", "Us", 24.5, "Read", "Idea", null, null),
  g("Charlotte", "Scooter", "Santa", 65, null, "Wrapped", "Austin", "Walmart"),
  g("Charlotte", "Art easel", "Nana and GrandPa", 70, null, "Idea", null, null),
  g("Ethan", "Nerf blaster", "Us", 29.99, "Want", "Wrapped", "Austin", "Target"),
  g("Ethan", "Winter coat", "Us", 55, "Need", "Arrived", "Wife", "Old Navy"),
  g("Ethan", "Dinosaur encyclopedia", "Santa", 22, null, "Ordered", "Wife", "Amazon"),
  g("Ethan", "Bike", "Pawpaw and Lori", 150, null, "Idea", null, null),
  g("Audrey", "Doll stroller", "Us", 40, "Want", "Idea", null, "Target"),
  g("Audrey", "Pajamas", "Us", 18, "Wear", "Arrived", "Wife", "Carter's"),
  g("Audrey", "Picture books", "Santa", 30, null, "Ordered", "Austin", "Amazon"),
  g("Family", "Board game night bundle", "Us", 45, null, "Idea", null, "Amazon"),
  g("Family", "Zoo membership", "Nana and GrandPa", 120, null, "Ordered", null, null),
  g("Ethan", "Soccer ball", "Us", 15, "Extra", "Idea", null, null, 2025),
];

function g(recipient, item, source, price, category, status, bought_by, store, year = new Date().getFullYear()) {
  const id = `mock-${seq++}`;
  const t = new Date(Date.now() - seq * 3600_000).toISOString();
  return { id, recipient, item, source, price, category, status, bought_by, store, notes: null, year, created_at: t, updated_at: t };
}

export function createMockClient() {
  let rows = sampleGifts.map((r) => ({ ...r }));
  let session = null;
  const authListeners = new Set();
  const changeListeners = new Set();

  const emitAuth = (event) => authListeners.forEach((fn) => fn(event, session));
  const emitChange = (payload) => changeListeners.forEach((fn) => fn(payload));

  function query(table) {
    const state = { filters: [], order: null, op: "select", payload: null, single: false };
    const run = () => {
      if (table !== "gifts") return { data: null, error: { message: `unknown table ${table}` } };
      if (!session) return { data: null, error: { message: "not signed in" } };
      const matches = (r) => state.filters.every(([k, v]) => r[k] === v);
      let data;
      if (state.op === "select") {
        data = rows.filter(matches);
        if (state.order) {
          const { col, asc } = state.order;
          data.sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (asc ? 1 : -1));
        }
      } else if (state.op === "insert") {
        const row = { ...state.payload, id: `mock-${seq++}`, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        rows.push(row);
        data = [row];
        setTimeout(() => emitChange({ eventType: "INSERT", new: row }), 0);
      } else if (state.op === "update") {
        data = rows.filter(matches).map((r) => Object.assign(r, state.payload, { updated_at: new Date().toISOString() }));
        data.forEach((row) => setTimeout(() => emitChange({ eventType: "UPDATE", new: row }), 0));
      } else if (state.op === "delete") {
        data = rows.filter(matches);
        rows = rows.filter((r) => !matches(r));
        data.forEach((row) => setTimeout(() => emitChange({ eventType: "DELETE", old: { id: row.id } }), 0));
      }
      if (state.single) return { data: data[0] ?? null, error: data[0] ? null : { message: "no row" } };
      return { data, error: null };
    };
    const api = {
      select() { if (state.op === "select") state.op = "select"; return api; },
      insert(payload) { state.op = "insert"; state.payload = payload; return api; },
      update(payload) { state.op = "update"; state.payload = payload; return api; },
      delete() { state.op = "delete"; return api; },
      eq(k, v) { state.filters.push([k, v]); return api; },
      order(col, opts = {}) { state.order = { col, asc: opts.ascending !== false }; return api; },
      single() { state.single = true; return api; },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return api;
  }

  return {
    auth: {
      async getSession() { return { data: { session }, error: null }; },
      onAuthStateChange(fn) { authListeners.add(fn); return { data: { subscription: { unsubscribe: () => authListeners.delete(fn) } } }; },
      async signInWithPassword({ email, password }) {
        if (!email || password !== "test") return { data: { session: null }, error: { message: "Invalid login credentials" } };
        session = { user: { id: "mock-user", email } };
        emitAuth("SIGNED_IN");
        return { data: { session }, error: null };
      },
      async signOut() { session = null; emitAuth("SIGNED_OUT"); return { error: null }; },
    },
    from: query,
    functions: {
      // Stand-in for the fetch-product edge function. Hosts containing "target"
      // return a name only, "blocked" returns a store error, anything else both.
      async invoke(name, { body } = {}) {
        if (name !== "fetch-product") return { data: null, error: { message: `unknown function ${name}` } };
        await new Promise((r) => setTimeout(r, 700));
        let host = body?.url || "";
        try { host = new URL(body.url).hostname.replace(/^www\./, ""); } catch { /* keep raw */ }
        if (/blocked/.test(host)) return { data: { error: "That store blocks automatic lookups", host }, error: null };
        const title = `Sample toy from ${host}`;
        if (/target/.test(host)) return { data: { title, price: null, currency: null, image: null, host }, error: null };
        return { data: { title, price: 24.99, currency: "USD", image: null, host }, error: null };
      },
    },
    async rpc(name) { return name === "is_household_member" ? { data: !!session, error: null } : { data: null, error: { message: `unknown rpc ${name}` } }; },
    channel() {
      const ch = {
        on(_type, _filter, fn) { changeListeners.add(fn); return ch; },
        subscribe() { return ch; },
      };
      return ch;
    },
    removeChannel() {},
  };
}
