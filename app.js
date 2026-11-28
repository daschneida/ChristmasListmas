// ChristmasListmas — front end.
// Static ES module. Talks to Supabase directly; row-level security in the
// database is the real access control, the UI only hides things until login.

import { HOUSEHOLD } from "./config.js";
import { ENV } from "./env.js";

const KIDS = HOUSEHOLD.kids;
const FAMILY = HOUSEHOLD.familyRecipient;
const RECIPIENTS = [...KIDS, FAMILY];
const SOURCES = HOUSEHOLD.sources;
const SOURCE_NAMES = SOURCES.map((s) => s.name);
const BALANCE_SOURCES = new Set(SOURCES.filter((s) => s.balance).map((s) => s.name));
const GRAND_SOURCES = SOURCES.filter((s) => !s.balance).map((s) => s.name);
const CATEGORIES = HOUSEHOLD.categories;
const CHECKLIST = HOUSEHOLD.checklist;
const STATUSES = HOUSEHOLD.statuses;
const BUYERS = HOUSEHOLD.buyers;
const US = "Us";
const THIS_YEAR = new Date().getFullYear();

const state = {
  client: null,
  session: null,
  member: null, // true / false once checked
  gifts: [],
  loading: false,
  loadError: null,
  year: THIS_YEAR,
  filters: { recipient: "", source: "", status: "" },
  sort: { col: "created_at", asc: false },
  chartActive: null,
  editing: null, // null | "new" | gift id
  authError: null,
  busy: false,
  view: "home", // "home" | "gifts"
  installHint: !isStandalone() && isPhone() && !localStorage.getItem("installHintDismissed"),
};

// A link handed to us by the share sheet (Android, via the manifest's
// share_target) or the iPhone Shortcut (?add=). Read once, then scrubbed from
// the address bar so a reload doesn't re-open the sheet.
function takeSharedLink() {
  const q = new URLSearchParams(location.search);
  const raw = q.get("add") || q.get("url") || q.get("text") || q.get("title") || "";
  const m = raw.match(/https?:\/\/\S+/);
  if (q.has("add") || q.has("url") || q.has("text") || q.has("title")) {
    history.replaceState(null, "", location.pathname);
  }
  return m ? m[0] : null;
}
let pendingSharedLink = takeSharedLink();

function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
}
function isPhone() { return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent); }
const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);

const app = document.getElementById("app");
const sheetRoot = document.createElement("div");
document.body.appendChild(sheetRoot);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const money = (n) => {
  const v = Number(n) || 0;
  const whole = Math.abs(v - Math.round(v)) < 0.005;
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
};

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const isUrl = (s) => /^https?:\/\//i.test(s || "");
const hostOf = (s) => { try { return new URL(s).hostname.replace(/^www\./, ""); } catch { return s; } };
const sourceIndex = (name) => Math.max(0, SOURCE_NAMES.indexOf(name));
const seriesVar = (i) => `var(--series-${(i % 6) + 1})`;
const SERIES_TEXT_WHITE = new Set([1, 3]); // blue, coral: white labels

let toastTimer;
let toastUndo = null;
function toast(msg, undo) {
  let el = document.querySelector(".toast");
  if (!el) { el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", "status"); document.body.appendChild(el); }
  toastUndo = undo || null;
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button type="button" class="toast-undo" data-action="undo">Undo</button>` : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.remove(); toastUndo = null; }, undo ? 5000 : 2600);
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
async function makeClient() {
  if (ENV.MOCK) {
    const { createMockClient } = await import("./dev/mock-client.js");
    return createMockClient();
  }
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm");
  return createClient(ENV.SUPABASE_URL, ENV.SUPABASE_ANON_KEY);
}

async function loadGifts() {
  state.loading = true;
  state.loadError = null;
  render();
  const { data, error } = await state.client.from("gifts").select("*").order("created_at", { ascending: false });
  state.loading = false;
  if (error) { state.loadError = error.message; state.gifts = []; }
  else state.gifts = data || [];
  render();
}

async function checkMembership() {
  const { data, error } = await state.client.rpc("is_household_member");
  state.member = !error && data === true;
}

let channel = null;
function subscribeRealtime() {
  if (channel || !state.client.channel) return;
  channel = state.client
    .channel("gifts-live")
    .on("postgres_changes", { event: "*", schema: "public", table: "gifts" }, (payload) => {
      if (payload.eventType === "DELETE") {
        state.gifts = state.gifts.filter((g) => g.id !== payload.old.id);
      } else {
        const row = payload.new;
        const i = state.gifts.findIndex((g) => g.id === row.id);
        if (i >= 0) state.gifts[i] = row; else state.gifts.unshift(row);
      }
      render();
    })
    .subscribe();
}

function unsubscribeRealtime() {
  if (channel && state.client.removeChannel) state.client.removeChannel(channel);
  channel = null;
}

function upsertLocal(row) {
  const i = state.gifts.findIndex((g) => g.id === row.id);
  if (i >= 0) state.gifts[i] = row; else state.gifts.unshift(row);
}

async function saveGift(values, id) {
  state.busy = true;
  let res;
  if (id) res = await state.client.from("gifts").update(values).eq("id", id).select().single();
  else res = await state.client.from("gifts").insert(values).select().single();
  state.busy = false;
  if (res.error) { toast(`Could not save: ${res.error.message}`); return false; }
  upsertLocal(res.data);
  toast(id ? "Saved" : "Added");
  return true;
}

// One-field update used by the status tap and wrapping night. Returns the
// previous status so the toast can offer Undo.
async function setStatus(id, status, { quiet = false } = {}) {
  const g = state.gifts.find((x) => x.id === id);
  if (!g || g.status === status) return false;
  const before = g.status;
  g.status = status; // optimistic
  render();
  const res = await state.client.from("gifts").update({ status }).eq("id", id).select().single();
  if (res.error) { g.status = before; render(); toast(`Could not save: ${res.error.message}`); return false; }
  upsertLocal(res.data);
  render();
  if (!quiet) toast(`${g.item}: ${status}`, () => setStatus(id, before, { quiet: true }));
  return true;
}
const nextStatus = (s) => STATUSES[(STATUSES.indexOf(s) + 1) % STATUSES.length];

async function deleteGift(id) {
  state.busy = true;
  const { error } = await state.client.from("gifts").delete().eq("id", id);
  state.busy = false;
  if (error) { toast(`Could not delete: ${error.message}`); return false; }
  state.gifts = state.gifts.filter((g) => g.id !== id);
  toast("Deleted");
  return true;
}

// ---------------------------------------------------------------------------
// Calculations
// ---------------------------------------------------------------------------
function giftsForYear() {
  return state.gifts.filter((g) => Number(g.year) === Number(state.year));
}

function yearsAvailable() {
  const ys = new Set(state.gifts.map((g) => Number(g.year)));
  ys.add(THIS_YEAR);
  ys.add(state.year);
  return [...ys].sort((a, b) => b - a);
}

function kidTotals(gifts) {
  const per = Object.fromEntries(KIDS.map((k) => [k, {
    spend: 0, count: 0, grandSpend: 0, grandCount: 0,
    bySource: Object.fromEntries(SOURCE_NAMES.map((s) => [s, { spend: 0, count: 0 }])),
    total: 0,
  }]));
  for (const g of gifts) {
    const t = per[g.recipient];
    if (!t) continue;
    const price = Number(g.price) || 0;
    const bs = t.bySource[g.source] || (t.bySource[g.source] = { spend: 0, count: 0 });
    bs.spend += price; bs.count += 1; t.total += price;
    if (BALANCE_SOURCES.has(g.source)) { t.spend += price; t.count += 1; }
    else { t.grandSpend += price; t.grandCount += 1; }
  }
  return per;
}

function leaderOf(per) {
  return KIDS.reduce((best, k) => {
    if (!best) return k;
    const a = per[k], b = per[best];
    if (a.spend > b.spend) return k;
    if (a.spend === b.spend && a.count > b.count) return k;
    return best;
  }, null);
}

function behindText(kid, per, leader) {
  if (kid === leader) return `${kid} has the most so far.`;
  const d = per[leader].spend - per[kid].spend;
  const n = per[leader].count - per[kid].count;
  if (d === 0 && n === 0) return `${kid}: even with ${leader}.`;
  let parts = money(d);
  if (n > 0) parts += ` and ${plural(n, "gift")}`;
  let line = `${kid}: ${parts} behind ${leader}`;
  if (n === 0) line += ", same gift count";
  else if (n < 0) line += `, ${plural(-n, "gift")} ahead`;
  return line + ".";
}

function checklistFor(kid, gifts) {
  return CHECKLIST.map((cat) => {
    const items = gifts.filter((g) => g.recipient === kid && g.source === US && g.category === cat);
    return { cat, items };
  });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function render() {
  if (!state.session) { app.innerHTML = renderLogin(); return; }
  if (state.member === false) { app.innerHTML = renderNotMember(); return; }
  app.innerHTML = renderDashboard();
}

function renderLogin() {
  return `
    <div class="login">
      <h1>ChristmasListmas</h1>
      <p class="hint">Sign in to continue.</p>
      <form id="login-form" autocomplete="on">
        <label class="field"><span>Email</span>
          <input type="email" name="email" autocomplete="username" required inputmode="email" autocapitalize="none">
        </label>
        <label class="field"><span>Password</span>
          <input type="password" name="password" autocomplete="current-password" required>
        </label>
        ${state.authError ? `<div class="error" role="alert">${esc(state.authError)}</div>` : ""}
        <button class="btn btn-primary" type="submit" ${state.busy ? "disabled" : ""} style="width:100%">${state.busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>`;
}

function renderNotMember() {
  return `
    <div class="login">
      <h1>ChristmasListmas</h1>
      <div class="error" role="alert">This account is not part of the household. Check that this email is listed in household_members (see SETUP.md).</div>
      <button class="btn" type="button" data-action="signout">Sign out</button>
    </div>`;
}

function renderDashboard() {
  const gifts = giftsForYear();
  const kidGifts = gifts.filter((g) => g.recipient !== FAMILY);
  const familyGifts = gifts.filter((g) => g.recipient === FAMILY);
  const per = kidTotals(kidGifts);
  const leader = leaderOf(per);

  return `
    <header class="topbar">
      <h1>ChristmasListmas</h1>
      <div class="controls">
        <label class="sr-only" for="year-select">Year</label>
        <select id="year-select" data-action="year" aria-label="Year" style="width:auto;min-height:40px">
          ${yearsAvailable().map((y) => `<option value="${y}" ${y === state.year ? "selected" : ""}>${y}</option>`).join("")}
        </select>
        <button class="btn btn-small" type="button" data-action="signout">Sign out</button>
      </div>
    </header>

    ${state.loadError ? `<div class="error" role="alert">Could not load gifts: ${esc(state.loadError)}</div>` : ""}
    ${state.loading && !state.gifts.length ? `<p class="notice">Loading…</p>` : ""}
    ${state.installHint ? renderInstallHint() : ""}

    ${state.view === "gifts" ? renderGiftTable() : state.view === "report" ? renderReport() : state.view === "wrap" ? renderWrap() : `
      ${renderBalanceSummary(per, leader)}
      ${renderKidCards(per, kidGifts)}
      ${renderChart(per)}
      ${renderFamily(familyGifts)}
      ${renderStatus(gifts)}`}

    ${renderTabBar()}`;
}

const ICONS = {
  home: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10.5V20h13v-9.5"/><path d="M10 20v-5h4v5"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  list: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>`,
  report: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4z"/><path d="M9.5 4v16M14.5 4v16"/></svg>`,
  wrap: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h16v11H4z"/><path d="M12 9v11M4 14h16"/><path d="M12 9c-3 0-4.5-1.5-4.5-3S9 4 10.5 4 12 6 12 9zm0 0c3 0 4.5-1.5 4.5-3S15 4 13.5 4 12 6 12 9z"/></svg>`,
};

function renderTabBar() {
  const tab = (view, label, icon) =>
    `<button type="button" class="tab ${state.view === view ? "active" : ""}" data-view="${view}" ${state.view === view ? 'aria-current="page"' : ""}>${ICONS[icon]}<span>${label}</span></button>`;
  return `
    <nav class="tabbar" aria-label="Main">
      ${tab("home", "Overview", "home")}
      <button type="button" class="tab tab-add" data-action="add">${ICONS.plus}<span>Add gift</span></button>
      ${tab("gifts", "Gifts", "list")}
      ${tab("wrap", "Wrap", "wrap")}
      ${tab("report", "Report", "report")}
    </nav>`;
}

// Wrapping night: everything that has arrived, grouped by recipient, with a big
// tap target to mark it wrapped and the gift-tag line (to whom, from whom).
function renderWrap() {
  const gifts = giftsForYear();
  const groups = RECIPIENTS.map((r) => {
    const mine = gifts.filter((g) => g.recipient === r);
    return {
      r,
      toWrap: mine.filter((g) => g.status === "Arrived"),
      wrapped: mine.filter((g) => g.status === "Wrapped"),
      coming: mine.filter((g) => g.status === "Ordered"),
      ideas: mine.filter((g) => g.status === "Idea"),
    };
  }).filter((x) => x.toWrap.length || x.wrapped.length || x.coming.length);
  const totalToWrap = groups.reduce((a, x) => a + x.toWrap.length, 0);
  const totalWrapped = groups.reduce((a, x) => a + x.wrapped.length, 0);
  const totalComing = groups.reduce((a, x) => a + x.coming.length, 0);
  const fromLine = (g) => BALANCE_SOURCES.has(g.source) ? `From ${g.source}` : `From ${g.source}`;
  const row = (g, done) => `
    <li class="${done ? "done" : ""}">
      <button type="button" class="wrap-check" data-wrap="${esc(g.id)}" aria-pressed="${done}" aria-label="${done ? "Unwrap" : "Mark wrapped"}: ${esc(g.item)}">
        <span class="box" aria-hidden="true">${done ? "✓" : ""}</span>
        <span class="wrap-text">
          <span class="item">${esc(g.item)}</span>
          <span class="sub">To ${esc(g.recipient)} · ${fromLine(g)}${g.category ? ` · ${esc(g.category)}` : ""}${g.notes ? ` · ${esc(g.notes)}` : ""}</span>
        </span>
      </button>
      <button type="button" class="btn btn-small wrap-edit" data-edit="${esc(g.id)}" aria-label="Edit ${esc(g.item)}">Edit</button>
    </li>`;
  return `
    <section class="panel" aria-labelledby="h-wrap">
      <div class="panel-head">
        <h2 id="h-wrap">Wrapping night</h2>
        <span class="kicker">${state.year}</span>
      </div>
      <ul class="status-list wrap-totals">
        <li><span class="num">${totalToWrap}</span><span class="lbl">to wrap</span></li>
        <li><span class="num">${totalWrapped}</span><span class="lbl">wrapped</span></li>
        <li><span class="num">${totalComing}</span><span class="lbl">coming</span></li>
      </ul>
      <p class="kicker">Tap a gift when it's wrapped. The small line is what goes on the tag.</p>
      ${groups.length ? groups.map(({ r, toWrap, wrapped, coming }) => `
        <section class="wrap-group" aria-labelledby="wrap-${esc(r)}">
          <h3 id="wrap-${esc(r)}">${esc(r)} <span class="kicker">${toWrap.length} to wrap · ${wrapped.length} wrapped${coming.length ? ` · ${coming.length} still coming` : ""}</span></h3>
          ${toWrap.length || wrapped.length ? `
            <ul class="wrap-list">
              ${toWrap.map((g) => row(g, false)).join("")}
              ${wrapped.map((g) => row(g, true)).join("")}
            </ul>` : `<p class="empty">Nothing here yet.</p>`}
          ${coming.length ? `<p class="sub wrap-coming">Still coming: ${coming.map((g) => esc(g.item)).join(", ")}</p>` : ""}
        </section>`).join("") : `<p class="empty">Nothing has arrived yet. Mark gifts "Arrived" as they come in and they'll show up here.</p>`}
    </section>`;
}

// One column per child: totals at the top, then every gift grouped by source.
function renderReport() {
  const gifts = giftsForYear();
  const kidGifts = gifts.filter((g) => g.recipient !== FAMILY);
  const familyGifts = gifts.filter((g) => g.recipient === FAMILY);
  const per = kidTotals(kidGifts);
  const sum = (list) => list.reduce((a, g) => a + (Number(g.price) || 0), 0);
  const giftLine = (g) => `
    <li>
      <span class="rg-name">${esc(g.item)}${g.category ? ` <em>${esc(g.category)}</em>` : ""}</span>
      <span class="rg-price">${money(g.price)}</span>
      <span class="pill status-${esc(g.status)}">${esc(g.status)}</span>
    </li>`;
  const column = (k) => {
    const mine = kidGifts.filter((g) => g.recipient === k);
    const t = per[k];
    const wrapped = mine.filter((g) => g.status === "Wrapped").length;
    const groups = SOURCE_NAMES.map((src) => [src, mine.filter((g) => g.source === src)]).filter(([, l]) => l.length);
    return `
      <section class="rep-col" aria-labelledby="rep-${esc(k)}">
        <div class="rep-col-head">
          <h3 id="rep-${esc(k)}">${esc(k)}</h3>
          <button class="btn btn-small rep-share" type="button" data-share-kid="${esc(k)}" aria-label="Share ${esc(k)}'s list">Share list</button>
        </div>
        <dl class="rep-stats">
          <div><dt>Us + Santa</dt><dd>${money(t.spend)}</dd></div>
          <div><dt>Gifts</dt><dd>${t.count}</dd></div>
          <div><dt>Grandparents</dt><dd>${money(t.grandSpend)} · ${t.grandCount}</dd></div>
          <div><dt>Everything</dt><dd>${money(t.total)} · ${mine.length}</dd></div>
          <div><dt>Wrapped</dt><dd>${wrapped} of ${mine.length}</dd></div>
        </dl>
        <div class="rep-check" aria-label="Want, need, wear, read">
          ${checklistFor(k, kidGifts).map(({ cat, items }) => `<span class="${items.length ? "done" : "missing"}">${items.length ? "✓" : "–"} ${cat}</span>`).join("")}
        </div>
        ${groups.length ? groups.map(([src, l]) => `
          <h4>${esc(src)} <span>${money(sum(l))} · ${l.length}</span></h4>
          <ul class="rep-gifts">${l.map(giftLine).join("")}</ul>`).join("") : `<p class="empty">No gifts yet.</p>`}
      </section>`;
  };
  return `
    <section class="panel report-panel" aria-labelledby="h-report">
      <div class="panel-head">
        <h2 id="h-report">Report ${state.year}</h2>
        <button class="btn btn-small rep-print" type="button" data-action="print">Print / PDF</button>
      </div>
      <p class="kicker rep-note">Balance counts Us + Santa only. Grandparent gifts are listed for reference.</p>
      <div class="report">
        ${KIDS.map(column).join("")}
      </div>
      ${familyGifts.length ? `
        <section class="rep-family" aria-labelledby="rep-family">
          <h4 id="rep-family">Family <span>${money(sum(familyGifts))} · ${familyGifts.length}</span></h4>
          <ul class="rep-gifts">${familyGifts.map((g) => `
            <li>
              <span class="rg-name">${esc(g.item)} <em>${esc(g.source)}</em></span>
              <span class="rg-price">${money(g.price)}</span>
              <span class="pill status-${esc(g.status)}">${esc(g.status)}</span>
            </li>`).join("")}</ul>
        </section>` : ""}
    </section>`;
}

function renderInstallHint() {
  const how = IS_IOS
    ? "tap <strong>Share</strong> in Safari, then <strong>Add to Home Screen</strong>."
    : "open the browser menu and choose <strong>Add to Home screen</strong> or <strong>Install app</strong>.";
  return `
    <div class="notice install-hint">
      <span>To use this as an app with no browser bar, ${how}</span>
      <button type="button" class="linkish" data-action="dismiss-install">Dismiss</button>
    </div>`;
}

function renderBalanceSummary(per, leader) {
  return `
    <section class="panel" aria-labelledby="h-balance">
      <div class="panel-head">
        <h2 id="h-balance">Balance</h2>
        <span class="kicker">Us + Santa only · ${state.year}</span>
      </div>
      <table class="summary-table">
        <thead><tr><th scope="col">Child</th><th scope="col">Spent</th><th scope="col">Gifts</th></tr></thead>
        <tbody>
          ${KIDS.map((k) => `
            <tr>
              <th scope="row">${esc(k)}${k === leader ? " <span class='sr-only'>(most)</span>" : ""}</th>
              <td class="big">${money(per[k].spend)}</td>
              <td class="big">${per[k].count}</td>
            </tr>`).join("")}
        </tbody>
      </table>
      <ul class="behind">
        ${KIDS.map((k) => `<li>${esc(behindText(k, per, leader))}</li>`).join("")}
      </ul>
    </section>`;
}

function renderKidCards(per, kidGifts) {
  return `
    <section class="panel" aria-labelledby="h-kids">
      <div class="panel-head">
        <h2 id="h-kids">Each child</h2>
        <span class="kicker">Want · Need · Wear · Read from Us</span>
      </div>
      <div class="cards">
        ${KIDS.map((k) => {
          const t = per[k];
          const list = checklistFor(k, kidGifts);
          return `
            <article class="card" aria-label="${esc(k)}">
              <h3>${esc(k)}</h3>
              <div class="stat"><span class="num">${money(t.spend)}</span><span class="lbl">${plural(t.count, "gift")} toward balance</span></div>
              <hr>
              <ul class="checklist">
                ${list.map(({ cat, items }) => `
                  <li class="${items.length ? "done" : "missing"}">
                    <span class="box" aria-hidden="true">${items.length ? "✓" : ""}</span>
                    <span class="what">${cat}</span>
                    <span class="items">${items.length ? esc(items.map((g) => g.item).join(", ")) : "nothing yet"}</span>
                  </li>`).join("")}
              </ul>
              <hr>
              ${GRAND_SOURCES.map((s) => `
                <div class="muted-row"><span>${esc(s)}</span><span>${money(t.bySource[s]?.spend || 0)} · ${t.bySource[s]?.count || 0}</span></div>`).join("")}
              <div class="muted-row" style="font-weight:600"><span>Grandparents total</span><span>${money(t.grandSpend)} · ${plural(t.grandCount, "gift")}</span></div>
            </article>`;
        }).join("")}
      </div>
    </section>`;
}

function renderChart(per) {
  const W = 360, LABEL = 66, PAD_R = 58, ROW = 28, GAP = 12, TOP = 4;
  const H = TOP + KIDS.length * (ROW + GAP);
  const plotW = W - LABEL - PAD_R;
  const max = Math.max(1, ...KIDS.map((k) => per[k].total));
  const x = (v) => (v / max) * plotW;

  const rows = KIDS.map((k, ri) => {
    const y = TOP + ri * (ROW + GAP);
    let cursor = 0;
    const segs = SOURCE_NAMES.map((s, si) => {
      const v = per[k].bySource[s]?.spend || 0;
      if (v <= 0) return "";
      const w = x(v);
      const x0 = LABEL + x(cursor);
      cursor += v;
      const key = `${k}|${s}`;
      const active = state.chartActive === key ? "active" : "";
      const label = w > 40 ? `<text x="${x0 + 6}" y="${y + ROW / 2 + 4}" fill="${SERIES_TEXT_WHITE.has(si) ? "#fff" : "#000"}" pointer-events="none">${money(v)}</text>` : "";
      return `<g class="seg ${active}" data-chart="${esc(key)}" tabindex="0" role="button" aria-label="${esc(k)}, ${esc(s)}: ${money(v)}">
          <rect x="${x0}" y="${y}" width="${w}" height="${ROW}" fill="${seriesVar(si)}"><title>${esc(k)} · ${esc(s)} · ${money(v)}</title></rect>
          ${label}
        </g>`;
    }).join("");
    const total = per[k].total;
    return `
      <text class="axis-label" x="0" y="${y + ROW / 2 + 5}">${esc(k)}</text>
      <line x1="${LABEL}" y1="${y}" x2="${LABEL}" y2="${y + ROW}" stroke="#797979" stroke-width="1"/>
      ${segs}
      <text class="total" x="${LABEL + x(total) + 6}" y="${y + ROW / 2 + 5}">${money(total)}</text>`;
  }).join("");

  let caption = "Tap a bar segment for details.";
  if (state.chartActive) {
    const [k, s] = state.chartActive.split("|");
    const bs = per[k]?.bySource[s];
    if (bs) caption = `${k} · ${s} · ${money(bs.spend)} (${plural(bs.count, "gift")})`;
  }

  return `
    <section class="panel" aria-labelledby="h-chart">
      <div class="panel-head">
        <h2 id="h-chart">Spending by source</h2>
        <span class="kicker">All sources, per child</span>
      </div>
      <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Stacked bars of each child's spending by source">
        ${rows}
      </svg>
      <div class="chart-caption" aria-live="polite">${esc(caption)}</div>
      <ul class="legend" aria-label="Legend">
        ${SOURCE_NAMES.map((s, i) => `<li><span class="swatch" style="background:${seriesVar(i)}"></span>${esc(s)}</li>`).join("")}
      </ul>
      <details class="table-view">
        <summary>Show as table</summary>
        <table class="data-table">
          <thead><tr><th>Child</th>${SOURCE_NAMES.map((s) => `<th>${esc(s)}</th>`).join("")}<th>Total</th></tr></thead>
          <tbody>
            ${KIDS.map((k) => `<tr><td>${esc(k)}</td>${SOURCE_NAMES.map((s) => `<td>${money(per[k].bySource[s]?.spend || 0)}</td>`).join("")}<td>${money(per[k].total)}</td></tr>`).join("")}
          </tbody>
        </table>
      </details>
    </section>`;
}

function renderFamily(familyGifts) {
  const total = familyGifts.reduce((a, g) => a + (Number(g.price) || 0), 0);
  return `
    <section class="panel" aria-labelledby="h-family">
      <div class="panel-head">
        <h2 id="h-family">Family gifts</h2>
        <span class="kicker">${money(total)} · ${plural(familyGifts.length, "gift")} · not in the balance</span>
      </div>
      ${familyGifts.length ? `
        <ul class="plain-list">
          ${familyGifts.map((g) => `
            <li data-edit="${esc(g.id)}" tabindex="0" role="button">
              <span><strong>${esc(g.item)}</strong><span class="sub">${esc(g.source)}${g.store ? " · " + esc(isUrl(g.store) ? hostOf(g.store) : g.store) : ""}</span></span>
              <span style="text-align:right">${money(g.price)}<span class="sub">${statusButton(g)}</span></span>
            </li>`).join("")}
        </ul>` : `<p class="empty">No family gifts yet.</p>`}
    </section>`;
}

function renderStatus(gifts) {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const g of gifts) if (counts[g.status] !== undefined) counts[g.status] += 1;
  const total = gifts.length || 1;
  const colors = ["var(--status-idea)", "var(--status-ordered)", "var(--status-arrived)", "var(--status-wrapped)"];
  return `
    <section class="panel" aria-labelledby="h-status">
      <div class="panel-head">
        <h2 id="h-status">Progress</h2>
        <span class="kicker">${plural(gifts.length, "gift")} in ${state.year}</span>
      </div>
      <div class="status-bar" aria-hidden="true">
        ${STATUSES.map((s, i) => `<span style="flex:${counts[s]} 1 0;background:${colors[i]}" title="${s}: ${counts[s]}"></span>`).join("")}
      </div>
      <ul class="status-list">
        ${STATUSES.map((s, i) => `<li><span class="num">${counts[s]}</span><span class="lbl"><span class="swatch" style="background:${colors[i]}"></span>${s}</span></li>`).join("")}
      </ul>
    </section>`;
}

// Share / copy. The phone's share sheet when there is one (Messages, Mail,
// WhatsApp…), otherwise the clipboard.
function giftText(g) {
  const bits = [g.item, Number(g.price) ? money(g.price) : null, g.store && !isUrl(g.store) ? g.store : null].filter(Boolean).join(" · ");
  return `For ${g.recipient}: ${bits}${isUrl(g.store) ? `\n${g.store}` : ""}`;
}
function kidListText(kid) {
  const mine = giftsForYear().filter((g) => g.recipient === kid);
  const line = (g) => `• ${g.item}${Number(g.price) ? ` · ${money(g.price)}` : ""}${g.source !== US ? ` (${g.source})` : ""}${isUrl(g.store) ? `\n  ${g.store}` : g.store ? ` · ${g.store}` : ""}`;
  return `${kid}'s list ${state.year}\n${mine.map(line).join("\n")}`;
}
async function shareText(title, text) {
  if (navigator.share) {
    try { await navigator.share({ title, text }); return; }
    catch (err) { if (err?.name === "AbortError") return; }
  }
  try { await navigator.clipboard.writeText(text); toast("Copied. Paste it into a text."); }
  catch { showCopyBox(title, text); }
}
// Last resort when neither the share sheet nor the clipboard is available:
// the text in a box, selected, with a Copy button.
function showCopyBox(title, text) {
  const existing = document.getElementById("copybox");
  if (existing) existing.remove();
  const dlg = document.createElement("dialog");
  dlg.className = "sheet copybox";
  dlg.id = "copybox";
  dlg.innerHTML = `
    <div class="sheet-body">
      <div class="sheet-head"><h2 style="margin:0">${esc(title)}</h2><button class="btn btn-small" type="button" data-copy-close>Close</button></div>
      <p class="kicker">Copy this and paste it into a text.</p>
      <textarea class="copy-text" rows="6" readonly>${esc(text)}</textarea>
      <div class="sheet-actions"><span class="spacer"></span><button class="btn btn-primary" type="button" data-copy-go>Copy</button></div>
    </div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.querySelector("[data-copy-close]").addEventListener("click", () => dlg.close());
  dlg.querySelector("[data-copy-go]").addEventListener("click", async () => {
    const ta = dlg.querySelector("textarea");
    ta.focus(); ta.select();
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch { try { ok = document.execCommand("copy"); } catch { ok = false; } }
    toast(ok ? "Copied." : "Select the text and copy it.");
    if (ok) dlg.close();
  });
  dlg.showModal();
  dlg.querySelector("textarea").select();
}

// Tappable status pill: advances Idea → Ordered → Arrived → Wrapped → Idea.
function statusButton(g) {
  return `<button type="button" class="pill pill-btn status-${esc(g.status)}" data-advance="${esc(g.id)}" data-stop aria-label="${esc(g.item)}: ${esc(g.status)}. Tap to mark ${esc(nextStatus(g.status))}">${esc(g.status)}</button>`;
}

function filteredSortedGifts() {
  const f = state.filters;
  let rows = giftsForYear().filter((g) =>
    (!f.recipient || g.recipient === f.recipient) &&
    (!f.source || g.source === f.source) &&
    (!f.status || g.status === f.status));
  const { col, asc } = state.sort;
  const dir = asc ? 1 : -1;
  const rank = {
    recipient: (g) => RECIPIENTS.indexOf(g.recipient),
    source: (g) => sourceIndex(g.source),
    status: (g) => STATUSES.indexOf(g.status),
    price: (g) => Number(g.price) || 0,
    item: (g) => (g.item || "").toLowerCase(),
    category: (g) => (g.category ? CATEGORIES.indexOf(g.category) : 99),
    bought_by: (g) => g.bought_by || "~",
    created_at: (g) => g.created_at || "",
  }[col] || ((g) => g[col]);
  rows.sort((a, b) => { const x = rank(a), y = rank(b); return (x > y ? 1 : x < y ? -1 : 0) * dir; });
  return rows;
}

function renderGiftTable() {
  const rows = filteredSortedGifts();
  const total = rows.reduce((a, g) => a + (Number(g.price) || 0), 0);
  const sel = (name, label, options, value) => `
    <label><span class="sr-only">${label}</span>
      <select data-filter="${name}" aria-label="${label}">
        <option value="">All ${label.toLowerCase()}</option>
        ${options.map((o) => `<option value="${esc(o)}" ${o === value ? "selected" : ""}>${esc(o)}</option>`).join("")}
      </select>
    </label>`;
  const th = (col, label, cls = "") => {
    const active = state.sort.col === col;
    const arrow = active ? (state.sort.asc ? "▲" : "▼") : "";
    return `<th scope="col" class="${cls}" aria-sort="${active ? (state.sort.asc ? "ascending" : "descending") : "none"}"><button type="button" data-sort="${col}">${label} <span aria-hidden="true">${arrow}</span></button></th>`;
  };
  const SORTS = [
    ["created_at:desc", "Newest first"], ["item:asc", "Name A–Z"], ["price:desc", "Price: high to low"],
    ["price:asc", "Price: low to high"], ["recipient:asc", "By child"], ["status:asc", "By status"],
  ];
  const sortValue = `${state.sort.col}:${state.sort.asc ? "asc" : "desc"}`;
  const meta = (g) => [g.recipient, g.source, g.category, g.store ? (isUrl(g.store) ? hostOf(g.store) : g.store) : null].filter(Boolean).map(esc).join(" · ");
  return `
    <section class="panel" aria-labelledby="h-gifts">
      <div class="panel-head">
        <h2 id="h-gifts">Gifts</h2>
        <span class="kicker">${plural(rows.length, "gift")} · ${money(total)} · ${state.year}</span>
      </div>
      <div class="filters">
        ${sel("recipient", "Recipients", RECIPIENTS, state.filters.recipient)}
        ${sel("source", "Sources", SOURCE_NAMES, state.filters.source)}
        ${sel("status", "Statuses", STATUSES, state.filters.status)}
        <label><span class="sr-only">Sort</span>
          <select data-sort-select aria-label="Sort">
            ${SORTS.map(([v, l]) => `<option value="${v}" ${v === sortValue ? "selected" : ""}>${l}</option>`).join("")}
          </select>
        </label>
      </div>
      ${rows.length ? `
      <ul class="gift-list">
        ${rows.map((g) => `
          <li data-edit="${esc(g.id)}" tabindex="0">
            <div class="gl-main">
              <span class="item">${esc(g.item)}</span>
              <span class="sub">${meta(g)}</span>
              ${g.notes ? `<span class="sub note">${esc(g.notes)}</span>` : ""}
            </div>
            <div class="gl-side">
              <span class="price">${money(g.price)}</span>
              ${statusButton(g)}
            </div>
          </li>`).join("")}
      </ul>
      <div class="table-wrap">
        <table class="gift-table">
          <thead><tr>
            ${th("item", "Item")}${th("recipient", "For")}${th("source", "From")}${th("category", "Category")}${th("price", "Price", "num")}${th("status", "Status")}${th("bought_by", "Bought by")}
          </tr></thead>
          <tbody>
            ${rows.map((g) => `
              <tr data-edit="${esc(g.id)}" tabindex="0">
                <td><span class="item">${esc(g.item)}</span>
                  ${g.store ? `<span class="sub">${isUrl(g.store) ? `<a href="${esc(g.store)}" target="_blank" rel="noopener noreferrer" data-stop>${esc(hostOf(g.store))}</a>` : esc(g.store)}</span>` : ""}
                  ${g.notes ? `<span class="sub">${esc(g.notes)}</span>` : ""}
                </td>
                <td>${esc(g.recipient)}</td>
                <td>${esc(g.source)}</td>
                <td>${esc(g.category || "")}</td>
                <td class="num">${money(g.price)}</td>
                <td>${statusButton(g)}</td>
                <td>${esc(g.bought_by || "")}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>` : `<p class="empty">No gifts match.</p>`}
    </section>`;
}

// ---------------------------------------------------------------------------
// Add / edit sheet
// ---------------------------------------------------------------------------
function openSheet(id) {
  const g = id ? state.gifts.find((x) => x.id === id) : null;
  state.editing = id || "new";
  const v = g || { recipient: KIDS[0], item: "", source: US, price: "", category: "", status: "Idea", bought_by: "", store: "", notes: "", year: state.year };
  const radios = (name, options, value, labels) => `
    <div class="segmented" role="radiogroup">
      ${options.map((o) => `<label><input type="radio" name="${name}" value="${esc(o)}" ${o === value ? "checked" : ""}><span>${esc(labels ? labels(o) : o)}</span></label>`).join("")}
    </div>`;

  sheetRoot.innerHTML = `
    <dialog class="sheet" id="sheet" aria-labelledby="sheet-title">
      <form id="gift-form" method="dialog" novalidate>
        <div class="sheet-head">
          <h2 id="sheet-title" style="margin:0">${g ? "Edit gift" : "Add gift"}</h2>
          <span class="sheet-head-actions">
            ${g ? `<button class="btn btn-small" type="button" data-action="share" aria-label="Share this gift">Share</button>` : ""}
            <button class="btn btn-small" type="button" data-action="close">Close</button>
          </span>
        </div>
        <fieldset><legend>For</legend>${radios("recipient", RECIPIENTS, v.recipient)}</fieldset>
        <label class="field"><span>Item</span><input type="text" name="item" value="${esc(v.item)}" required autocomplete="off" enterkeyhint="next"></label>
        <label class="field"><span>From</span>
          <select name="source">${SOURCE_NAMES.map((s) => `<option value="${esc(s)}" ${s === v.source ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
        </label>
        <div class="row">
          <label class="field"><span>Price</span><span class="price-input"><input type="number" name="price" inputmode="decimal" step="0.01" min="0" value="${esc(v.price)}" placeholder="0"></span></label>
          <label class="field"><span>Year</span><input type="number" name="year" inputmode="numeric" min="2000" max="2100" value="${esc(v.year)}"></label>
        </div>
        <fieldset id="category-field" ${v.source === US ? "" : "hidden"}><legend>Category (gifts from Us)</legend>
          ${radios("category", CATEGORIES, v.category || "")}
        </fieldset>
        <fieldset><legend>Status</legend>${radios("status", STATUSES, v.status)}</fieldset>
        <label class="field"><span>Bought by</span>
          <select name="bought_by"><option value="">—</option>${BUYERS.map((b) => `<option value="${esc(b)}" ${b === v.bought_by ? "selected" : ""}>${esc(b)}</option>`).join("")}</select>
        </label>
        <label class="field"><span>Store or link</span><input type="text" name="store" value="${esc(v.store)}" autocomplete="off" inputmode="url" placeholder="Paste a link to fill in name and price"></label>
        <div class="lookup" id="lookup" hidden></div>
        <label class="field"><span>Notes</span><textarea name="notes" rows="2">${esc(v.notes)}</textarea></label>
        <div class="sheet-actions">
          ${g ? `<button class="btn btn-danger" type="button" data-action="delete">Delete</button>` : ""}
          <span class="spacer"></span>
          <button class="btn" type="button" data-action="close">Cancel</button>
          <button class="btn btn-primary" type="submit">Save</button>
        </div>
      </form>
    </dialog>`;
  const dlg = document.getElementById("sheet");
  dlg.addEventListener("close", () => { state.editing = null; sheetRoot.innerHTML = ""; });
  dlg.showModal();
  resetLookup();
  if (!g) dlg.querySelector("[name=store]").focus();
}

// ---------------------------------------------------------------------------
// Link lookup: paste a store link, the fetch-product edge function returns the
// page's product name and price, and empty fields get filled in.
// ---------------------------------------------------------------------------
const lookup = { seq: 0, timer: null, lastUrl: null, found: null, filled: { item: null, price: null } };

function resetLookup() {
  clearTimeout(lookup.timer);
  lookup.seq++;
  Object.assign(lookup, { timer: null, lastUrl: null, found: null, filled: { item: null, price: null } });
}

function scheduleLookup(input) {
  clearTimeout(lookup.timer);
  const url = input.value.trim();
  if (!isUrl(url) || url === lookup.lastUrl) return;
  lookup.timer = setTimeout(() => runLookup(url), 500);
}

function lookupStatus(html, kind = "") {
  const el = document.getElementById("lookup");
  if (!el) return;
  el.hidden = false;
  el.className = "lookup" + (kind ? ` lookup-${kind}` : "");
  el.innerHTML = html;
}

function applyLookup(data, force) {
  const form = document.getElementById("gift-form");
  if (!form) return [];
  const itemEl = form.querySelector("[name=item]");
  const priceEl = form.querySelector("[name=price]");
  const filled = [];
  if (data.title && (force || !itemEl.value.trim() || itemEl.value === lookup.filled.item)) {
    itemEl.value = data.title; lookup.filled.item = data.title; filled.push("name");
  }
  if (data.price && (force || priceEl.value === "" || Number(priceEl.value) === lookup.filled.price)) {
    priceEl.value = data.price; lookup.filled.price = data.price; filled.push("price");
  }
  return filled;
}

async function runLookup(url) {
  if (!document.getElementById("gift-form")) return;
  const seq = ++lookup.seq;
  lookup.lastUrl = url;
  lookup.found = null;
  lookupStatus(`Looking up ${esc(hostOf(url))}…`);

  let data = null, error = null;
  try {
    ({ data, error } = await state.client.functions.invoke("fetch-product", { body: { url } }));
  } catch (err) { error = err; }
  if (seq !== lookup.seq || !document.getElementById("gift-form")) return;

  const retry = `<button type="button" class="linkish" data-action="lookup">Try again</button>`;
  if (error) {
    const status = error?.context?.status;
    const msg = status === 404 ? "Link lookup is not set up yet (see SETUP.md, step 8)."
      : status === 401 || status === 403 ? "Lookup not allowed for this account."
      : "Could not reach the lookup service.";
    lookupStatus(`${esc(msg)} ${retry}`, "warn");
    return;
  }
  if (!data || data.error) {
    lookupStatus(`${esc(data?.error || "Lookup failed")}. Enter the name and price yourself. ${retry}`, "warn");
    return;
  }
  if (!data.title && !data.price) {
    lookupStatus(`Couldn't find a name or price on that page. Enter them yourself.`, "warn");
    return;
  }

  lookup.found = data;
  const host = esc(data.host || hostOf(url));
  const filled = applyLookup(data, false);
  const summary = [data.title ? `“${esc(data.title)}”` : null, data.price ? esc(money(data.price)) : null].filter(Boolean).join(", ");
  if (filled.length) {
    const missing = data.title && !data.price ? " The page doesn't show a price, so enter it." : !data.title && data.price ? " Add the name." : "";
    lookupStatus(`Filled in the ${filled.join(" and ")} from ${host}.${missing}`, "ok");
  } else {
    lookupStatus(`Found ${summary} on ${host}. <button type="button" class="linkish" data-action="lookup-apply">Use it</button>`);
  }
}

function closeSheet() {
  const dlg = document.getElementById("sheet");
  if (dlg?.open) dlg.close();
}

function readForm(form) {
  const fd = new FormData(form);
  const source = fd.get("source");
  const item = String(fd.get("item") || "").trim();
  const priceRaw = String(fd.get("price") || "").trim();
  const price = priceRaw === "" ? 0 : Math.round(Number(priceRaw) * 100) / 100;
  const year = parseInt(fd.get("year"), 10);
  return {
    values: {
      recipient: fd.get("recipient"),
      item,
      source,
      price: Number.isFinite(price) && price >= 0 ? price : NaN,
      category: source === US ? (fd.get("category") || null) : null,
      status: fd.get("status"),
      bought_by: fd.get("bought_by") || null,
      store: String(fd.get("store") || "").trim() || null,
      notes: String(fd.get("notes") || "").trim() || null,
      year: Number.isFinite(year) ? year : THIS_YEAR,
    },
  };
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
document.addEventListener("submit", async (e) => {
  if (e.target.id === "login-form") {
    e.preventDefault();
    const fd = new FormData(e.target);
    state.busy = true; state.authError = null; render();
    const { error } = await state.client.auth.signInWithPassword({ email: String(fd.get("email")).trim(), password: fd.get("password") });
    state.busy = false;
    if (error) { state.authError = error.message; render(); }
    return;
  }
  if (e.target.id === "gift-form") {
    e.preventDefault();
    const { values } = readForm(e.target);
    if (!values.item) { e.target.querySelector("[name=item]").focus(); toast("Give the gift a name"); return; }
    if (!Number.isFinite(values.price)) { e.target.querySelector("[name=price]").focus(); toast("Price must be a number"); return; }
    const id = state.editing === "new" ? null : state.editing;
    const ok = await saveGift(values, id);
    if (ok) { if (values.year !== state.year) state.year = values.year; closeSheet(); render(); }
  }
});

document.addEventListener("click", async (e) => {
  const adv = e.target.closest("[data-advance]");
  if (adv) { e.stopPropagation(); const g = state.gifts.find((x) => x.id === adv.dataset.advance); if (g) setStatus(g.id, nextStatus(g.status)); return; }
  const wrapBtn = e.target.closest("[data-wrap]");
  if (wrapBtn) { const g = state.gifts.find((x) => x.id === wrapBtn.dataset.wrap); if (g) setStatus(g.id, g.status === "Wrapped" ? "Arrived" : "Wrapped"); return; }
  if (e.target.closest("[data-action=undo]")) { const fn = toastUndo; toastUndo = null; document.querySelector(".toast")?.remove(); if (fn) fn(); return; }

  const stop = e.target.closest("[data-stop]");
  if (stop) { e.stopPropagation(); return; }

  const actionEl = e.target.closest("[data-action]");
  if (actionEl) {
    const action = actionEl.dataset.action;
    if (action === "signout") { await state.client.auth.signOut(); return; }
    if (action === "add") { openSheet(null); return; }
    if (action === "print") { window.print(); return; }
    if (action === "share") {
      const g = state.gifts.find((x) => x.id === state.editing);
      if (g) shareText(g.item, giftText(g));
      return;
    }
    if (action === "dismiss-install") {
      state.installHint = false;
      try { localStorage.setItem("installHintDismissed", "1"); } catch { /* private mode */ }
      render();
      return;
    }
    if (action === "close") { closeSheet(); return; }
    if (action === "lookup") {
      const url = document.querySelector("#gift-form [name=store]")?.value.trim();
      if (isUrl(url)) runLookup(url);
      return;
    }
    if (action === "lookup-apply") {
      if (lookup.found) { applyLookup(lookup.found, true); lookupStatus(`Filled in from ${esc(lookup.found.host || "the link")}.`, "ok"); }
      return;
    }
    if (action === "delete") {
      const id = state.editing;
      const g = state.gifts.find((x) => x.id === id);
      if (g && confirm(`Delete "${g.item}"?`)) { if (await deleteGift(id)) { closeSheet(); render(); } }
      return;
    }
  }

  const shareKid = e.target.closest("[data-share-kid]");
  if (shareKid) { shareText(`${shareKid.dataset.shareKid}'s list`, kidListText(shareKid.dataset.shareKid)); return; }

  const tabBtn = e.target.closest("[data-view]");
  if (tabBtn) {
    if (state.view !== tabBtn.dataset.view) { state.view = tabBtn.dataset.view; render(); window.scrollTo(0, 0); }
    return;
  }

  const sortBtn = e.target.closest("[data-sort]");
  if (sortBtn) {
    const col = sortBtn.dataset.sort;
    if (state.sort.col === col) state.sort.asc = !state.sort.asc;
    else state.sort = { col, asc: col !== "price" && col !== "created_at" };
    render();
    return;
  }

  const seg = e.target.closest("[data-chart]");
  if (seg) { state.chartActive = state.chartActive === seg.dataset.chart ? null : seg.dataset.chart; render(); return; }

  const row = e.target.closest("[data-edit]");
  if (row) { openSheet(row.dataset.edit); }
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const t = e.target;
  if (t.matches("[data-edit], [data-chart]")) { e.preventDefault(); t.click(); }
});

document.addEventListener("input", (e) => {
  if (e.target.matches("#gift-form [name=store]")) scheduleLookup(e.target);
});

document.addEventListener("change", (e) => {
  const t = e.target;
  if (t.matches("[data-action=year]")) { state.year = Number(t.value); render(); return; }
  if (t.matches("[data-filter]")) { state.filters[t.dataset.filter] = t.value; render(); return; }
  if (t.matches("[data-sort-select]")) {
    const [col, dir] = t.value.split(":");
    state.sort = { col, asc: dir === "asc" };
    render();
    return;
  }
  if (t.matches("#gift-form [name=source]")) {
    const fs = document.getElementById("category-field");
    const isUs = t.value === US;
    fs.hidden = !isUs;
    if (!isUs) fs.querySelectorAll("input[type=radio]").forEach((r) => (r.checked = false));
  }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(async function boot() {
  if ("serviceWorker" in navigator && !ENV.MOCK) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
  try {
    state.client = await makeClient();
  } catch (err) {
    app.innerHTML = `<div class="login"><h1>ChristmasListmas</h1><div class="error">Could not start: ${esc(err.message)}</div></div>`;
    return;
  }
  const { data } = await state.client.auth.getSession();
  state.session = data?.session || null;
  render();

  async function onSignedIn() {
    await checkMembership();
    render();
    if (state.member) {
      subscribeRealtime();
      await loadGifts();
      if (pendingSharedLink) {
        const url = pendingSharedLink; pendingSharedLink = null;
        openSheet(null);
        const store = document.querySelector("#gift-form [name=store]");
        if (store) { store.value = url; runLookup(url); }
      }
    }
  }

  if (state.session) onSignedIn();

  state.client.auth.onAuthStateChange((event, session) => {
    const had = !!state.session;
    state.session = session;
    if (session && !had) { state.authError = null; onSignedIn(); }
    else if (!session) { state.member = null; state.gifts = []; unsubscribeRealtime(); closeSheet(); render(); }
  });
})();
