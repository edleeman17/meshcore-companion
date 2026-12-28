// MeshCore Companion PWA: chats, contacts, map, signal stats and radio panel over the bridge API (/api/*).
const $ = (s) => document.querySelector(s);
// Safari ignores user-scalable=no, so stop pinch-zoom here (maps handle their own gestures)
for (const ev of ["gesturestart", "gesturechange"]) document.addEventListener(ev, (e) => { if (!e.target.closest?.(".leaflet-container")) e.preventDefault(); }, { passive: false });
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// The last good copy of the screens' data (state, chats, contacts, recent threads)
// is kept in the Cache API, so the app paints straight away on open — even with
// the bridge slow or unreachable — and the fresh copy replaces it a moment later.
// Off when sign-in is on: nothing shows before the passkey.
const API_CACHE = "mesh-api";
const SNAP_RE = /^\/(state|conversations|contacts|pending|delivery|trust|nearby\?hours=24|messages\/(dm|chan)\/[^/?]+)$/;
const snapOn = () => lsGet("auth-on") !== "1";
const api = async (path, opts = {}) => {
  const r = await fetch("/api" + path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && j.auth) showGate();      // signed out or revoked: back to the sign-in screen
    throw new Error(j.detail || r.statusText);
  }
  if (!opts.method && SNAP_RE.test(path) && snapOn() && self.caches) {
    const copy = r.clone();
    caches.open(API_CACHE).then((c) => c.put("/api" + path, copy)).catch(() => {});
  }
  return r.json();
};
// The saved copy of a GET, or null. Resolves in a few ms.
const peek = async (path) => {
  if (!snapOn() || !self.caches) return null;
  try { const r = await caches.match("/api" + path, { cacheName: API_CACHE }); return r ? await r.json() : null; }
  catch { return null; }
};
const forgetSnapshot = () => self.caches?.delete(API_CACHE).catch(() => {});
// Over-the-air round-trips to a node (login, status, telemetry, trace, path
// discovery) often time out on the first try over a marginal link — retry.
const apiOTA = async (path, opts = {}, tries = 4) => {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await api(path, opts); } catch (e) { last = e; }
  }
  throw last;
};
// 1-byte vs 2-byte MeshCore path hashes, from the hash size seen in a node's adverts.
const hashBadge = (hs) => hs === 2
  ? `<span class="chip q-good" title="2-byte path hashes (newer MeshCore — far fewer routing collisions as the mesh grows)">2-byte</span>`
  : hs === 1 ? `<span class="chip" title="Classic 1-byte path hashes">1-byte</span>` : "";
const ago = (ms) => {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};
const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } };
// One SNR scale for the whole app (SF8 decodes down to about -12.5 dB).
const SNR_SCALE = "0 dB or more strong · down to −7 good · −7 to −12 marginal · below −12 mostly lost";
const snrGrade = (snr) => snr == null ? { cls: "", word: "", leg: "wait" }
  : snr >= 0 ? { cls: "q-good", word: "strong", leg: "ok" }
  : snr >= -7 ? { cls: "q-good", word: "good", leg: "ok" }
  : snr >= -12 ? { cls: "q-ok", word: "marginal", leg: "maybe" }
  : { cls: "q-bad", word: "weak", leg: "bad" };
const qClass = (snr) => snrGrade(snr).cls;
const qWord = (snr) => snrGrade(snr).word;
const hopsText = (n) => n == null ? "" : n === 0 ? "direct" : `${n} hop${n === 1 ? "" : "s"}`;
// SNR as coloured text on the data lines (q-good-t / q-ok-t / q-bad-t).
const snrT = (snr) => snr == null ? "" : (snrGrade(snr).cls || "q") + "-t";
// A route as names, kept short: "A → B → C → D" becomes "A … D".
const shortVia = (names) => { const n = String(names || "").split(/\s*→\s*/).filter(Boolean); return n.length > 2 ? `${n[0]} … ${n.at(-1)}` : n.join(" → "); };
const muteIco = `<svg class="mute-ico" viewBox="0 0 24 24" role="img" aria-label="muted"><path d="M6 8a6 6 0 0 1 9.3-5M18 8c0 7 3 9 3 9H9M13.7 21a2 2 0 0 1-3.4 0M3 3l18 18"/></svg>`;
const TYPES = { 1: "person", 2: "repeater", 3: "room", 4: "sensor" };
// First visible character of a name, emoji-safe ("📡basecamp" → "📡", not half a surrogate pair).
const seg = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter() : null;
const initial = (name) => {
  const s = String(name || "?").trim() || "?";
  const first = seg ? seg.segment(s)[Symbol.iterator]().next().value.segment : Array.from(s)[0];
  return /\p{L}/u.test(first) ? first.toUpperCase() : first;
};
// A stable colour per name (FNV-1a hash -> hue), so the same person looks the
// same in channels, chats and contacts. Saturation/lightness come from the theme.
const hueOf = (name) => {
  let h = 2166136261;
  for (const ch of String(name || "")) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return (h >>> 0) % 360;
};
const tint = (name) => ` style="--h:${hueOf(name)}"`;
// Avatar tile: neutral (colour is kept for status), the node type as the glyph
// for repeaters / rooms / sensors, the name's first letter for people.
const TYPE_GLYPH = { 2: "◆", 3: "▣", 4: "◇" };
const av = (name, type, extra = "", big = false) =>
  `<span class="badge${big ? " big" : ""}${TYPE_GLYPH[type] ? " glyph" : ""}">${TYPE_GLYPH[type] || esc(initial(name))}${extra}</span>`;
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// Toasts replace alert(): iOS home-screen apps can suppress native dialogs.
let toastTimer;
function toast(msg, kind = "") {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast " + kind; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.add("leaving"); toastTimer = setTimeout(() => (t.hidden = true), 180); }, kind === "err" ? 5000 : 3000);
}
const fail = (err, what = "") => toast(`${what}${what ? ": " : ""}${err?.message || err}`, "err");

// In-app confirm (replaces confirm()). Resolves true/false.
function confirmSheet(title, body, ok = "Confirm", danger = false) {
  return new Promise((resolve) => {
    showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${esc(title)}</h3>${body ? `<p>${esc(body)}</p>` : ""}
      <div class="actions"><button type="button" class="btn ${danger ? "danger" : "primary"}" id="cf-ok">${esc(ok)}</button>
      <button type="button" class="btn" id="cf-no">Cancel</button></div>`, { noClose: true });
    const done = (v) => { $("#sheet").close(); resolve(v); };
    $("#cf-ok").onclick = () => done(true);
    $("#cf-no").onclick = () => done(false);
    $("#sheet").addEventListener("cancel", () => resolve(false), { once: true });
  });
}

// Each navigation bumps this; async views drop their render if you've moved on.
let nav = 0;

const S = { state: null, contacts: [], convs: [], route: ["chats"], thread: [], range: "24h", stats: null };

// ---------- routing ----------
// Desktop (wide) layout: a sidebar instead of bottom tabs, and Chats/Contacts as
// two panes (list left, open conversation/contact right). Below the breakpoint
// everything behaves exactly as the phone layout.
const wideMq = matchMedia("(min-width: 64rem)");
let wide = wideMq.matches;
document.body.classList.toggle("wide", wide);
const isSplit = () => document.body.classList.contains("split");

// ---------- motion ----------
// Screens slide in the way you're heading: deeper pages from the right, back
// from the left, tabs from the side of the tab you picked. Only the incoming
// screen moves, so it never waits on the outgoing one. Off for reduced motion.
const calmMq = matchMedia("(prefers-reduced-motion: reduce)");
const TAB_ORDER = ["chats", "contacts", "map", "signal", "radio"];
const tabOf = (p) => ["dm", "chan", "chess"].includes(p[0]) ? "chats" : p[0] === "contact" ? "contacts" : p[0] === "placement" ? "signal" : p[0];
const depthOf = (p) => ["dm", "chan", "contact", "placement", "chess"].includes(p[0]) || (["signal", "radio"].includes(p[0]) && p[1]) ? 1 : 0;
const MOVES = {
  push: { x: 32, ms: 240 }, pop: { x: -32, ms: 240 },
  next: { x: 16, ms: 200 }, prev: { x: -16, ms: 200 }, swap: { x: 0, ms: 160 },
};
function motion(el, x, ms, extra = {}) {
  if (calmMq.matches || !el?.animate) return;
  el.animate([{ opacity: 0, transform: `translateX(${x}px)`, ...extra }, { opacity: 1, transform: "none" }],
    { duration: ms, easing: "cubic-bezier(.2, .8, .2, 1)" });
}
const shownPanes = () => new Set([...document.querySelectorAll(".view, .subpage, .sub-home")].filter((v) => !v.hidden && !v.closest("[hidden]")));
const routeParts = () => (location.hash.replace(/^#\/?/, "") || "chats").split("/").map(decodeURIComponent);
function navKind(from, to) {
  const fd = depthOf(from), td = depthOf(to), ft = TAB_ORDER.indexOf(tabOf(from)), tt = TAB_ORDER.indexOf(tabOf(to));
  return td > fd ? "push" : td < fd ? "pop" : ft !== tt ? (tt > ft ? "next" : "prev") : "swap";
}
// On phones, where the browser can (Safari 18+, Chrome 111+), both screens move
// like a native stack: the old one slides away as the new one comes over it.
// The page is snapshotted, so the browser does the work off the main thread.
let inVT = false, navWait = null, lastSlide = -1e9;
const canVT = () => !!document.startViewTransition && !wide && !calmMq.matches;
// iOS edge-swipe back/forward already slides the page in itself; animating again
// afterwards plays a second, backwards-looking slide. The browser says so where
// it can (hasUAVisualTransition); otherwise a touch that began at the screen's
// edge just before the history step means it was the swipe.
let edgeTouch = -1e9, uaSwiped = false;
addEventListener("touchstart", (e) => {
  const x = e.touches[0]?.clientX ?? 99;
  if (x < 24 || x > innerWidth - 24) edgeTouch = performance.now();
}, { passive: true, capture: true });
addEventListener("popstate", (e) => {
  uaSwiped = !!e.hasUAVisualTransition || performance.now() - edgeTouch < 1500;
});
function navigate() {
  const from = S.route, to = routeParts();
  if (uaSwiped) { uaSwiped = false; edgeTouch = -1e9; return go(true); }
  if (!canVT() || !nav || from.join("/") === to.join("/")) return go();
  const root = document.documentElement;
  root.dataset.nav = navKind(from, to);
  inVT = true; lastSlide = performance.now();
  const vt = document.startViewTransition(async () => {
    go();
    // A conversation not in memory yet: give it a moment so the slide shows
    // messages rather than "Loading…" (the prefetch on touch usually has them).
    const w = navWait; navWait = null;
    if (w) await Promise.race([w, new Promise((r) => setTimeout(r, 120))]);
  });
  vt.ready.catch(() => {});   // skipped when another tap starts a new one
  vt.finished.finally(() => { inVT = false; delete root.dataset.nav; });
}
function animateNav(from, to, before) {
  if (!from) { moveTabMark(false); return; }
  const fd = depthOf(from), td = depthOf(to), ft = TAB_ORDER.indexOf(tabOf(from)), tt = TAB_ORDER.indexOf(tabOf(to));
  const kind = navKind(from, to);
  const { x, ms } = MOVES[kind];
  if (inVT) {   // the page itself is moving in the transition; the live header just follows
    motion($("#title"), Math.sign(x) * 10, ms);
    if (fd === 0 && td === 1 && !$("#back").hidden) motion($("#back"), -8, ms + 60);
    moveTabMark(ft !== tt); return;
  }
  const now = shownPanes();
  // Animate only the outermost pane that just appeared (a subpage inside a newly
  // shown section moves with it).
  let entering = [...now].filter((v) => !before.has(v) && ![...now].some((o) => o !== v && !before.has(o) && o.contains(v)));
  // Same screen, new contents (one conversation to another): fade the contents.
  if (!entering.length && from.join("/") !== to.join("/")) entering = [...now].filter((v) => v.matches(".view")).slice(-1);
  for (const v of entering) {
    // The conversation holds the fixed composer, which a transform would drag
    // along, so its messages move instead.
    if (v.id === "v-thread") { motion($("#msgs"), x, ms); motion($("#thread-info"), x, ms); }
    else if (v.id === "v-map") motion(v, 0, ms);
    else motion(v, x, ms);
  }
  if (kind !== "swap" || entering.length) motion($("#title"), Math.sign(x) * 10, ms);
  if (fd === 0 && td === 1 && !$("#back").hidden) motion($("#back"), -8, ms + 60);
  moveTabMark(ft !== tt);
}
// The active-tab marker slides between tabs instead of jumping.
const tabMark = document.createElement("span");
tabMark.className = "tab-mark"; tabMark.setAttribute("aria-hidden", "true");
$(".tabs").append(tabMark);
function moveTabMark(bump) {
  const a = $(".tabs a.on"); if (!a) { tabMark.hidden = true; return; }
  tabMark.hidden = false;
  if (!a.offsetWidth) return;   // tabs hidden (in a conversation on a phone): keep its place
  const vertical = wide;
  Object.assign(tabMark.style, vertical
    ? { transform: `translateY(${a.offsetTop}px)`, height: a.offsetHeight + "px", width: "" }
    : { transform: `translateX(${a.offsetLeft}px)`, width: a.offsetWidth + "px", height: "" });
  if (bump && !calmMq.matches) {
    a.querySelector("svg")?.animate([{ transform: "scale(.8)" }, { transform: "translateY(-2px) scale(1.25)" }, { transform: "translateY(-1px) scale(1.12)" }],
      { duration: 320, easing: "ease-out" });
    navigator.vibrate?.(4);
  }
}
window.addEventListener("resize", () => moveTabMark(false));
requestAnimationFrame(() => requestAnimationFrame(() => tabMark.classList.add("ready")));   // no slide in from 0 on first paint

// A list's rows stagger in the first time it fills, then never again: replaying
// it on every visit (and again when fresh data re-renders the rows a moment
// later) is what made screens flicker. The screen's slide is the entrance now.
const settleObs = new MutationObserver((muts) => {
  for (const { target: l } of muts) {
    if (l.classList.contains("settled") || l.settling || !l.children.length) continue;
    // Filled by a screen that slid in: Safari may have snapshotted it mid-fade.
    if (performance.now() - lastSlide < 800) { l.classList.add("settled"); continue; }
    l.settling = setTimeout(() => l.classList.add("settled"), 600);
  }
});
document.querySelectorAll(".list").forEach((l) => settleObs.observe(l, { childList: true }));
function go(still = false) {
  const from = nav && !still ? S.route : null, before = shownPanes();
  nav++;
  $("#sheet").open && $("#sheet").close();
  closeMsgMenu();
  const parts = routeParts();
  S.route = parts;
  const tab = ["dm", "chan", "chess"].includes(parts[0]) ? "chats" : parts[0] === "contact" ? "contacts"
    : parts[0] === "placement" ? "signal" : parts[0];
  const split = wide && (tab === "chats" || tab === "contacts") && parts[0] !== "chess";
  document.querySelectorAll(".view").forEach((v) => (v.hidden = true));
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  $("#back").hidden = !(["dm", "chan", "contact", "placement", "chess"].includes(parts[0]) || (["signal", "radio"].includes(parts[0]) && parts[1])) || split;
  $("#info").hidden = !["dm", "chan"].includes(parts[0]);
  $("#mute-btn").hidden = !["dm", "chan"].includes(parts[0]);
  $("#chess-btn").hidden = parts[0] !== "dm" || S.contacts.find((c) => c.prefix === parts[1])?.type !== 1;
  $("#finder").open && $("#finder").close();
  $("#thread-info").hidden = true;
  document.body.classList.toggle("in-thread", ["dm", "chan"].includes(parts[0]));
  document.body.classList.toggle("in-map", tab === "map");
  document.body.classList.toggle("split", split);
  // All views share one scroll container: start every non-conversation view at
  // the top (conversations jump to the newest message themselves). Split panes
  // scroll on their own, so the list keeps its place.
  if (split) { $("#v-contact").scrollTop = 0; $("#v-pick").scrollTop = 0; }
  else if (!["dm", "chan"].includes(parts[0])) document.querySelector("main").scrollTop = 0;
  if (split) {
    $(tab === "chats" ? "#v-chats" : "#v-contacts").hidden = false;
    if (tab === "chats") loadConvs(); else loadContacts();
    if (parts[0] === "chats" || parts[0] === "contacts") {
      $("#v-pick").hidden = false;
      $("#pick-text").textContent = tab === "chats" ? "Pick a conversation." : "Pick a contact to see its details.";
      $("#title").textContent = tab === "chats" ? "Chats" : "Contacts";
    }
  }
  if (parts[0] === "dm" || parts[0] === "chan") openThread(parts[0], parts[1]);
  else if (parts[0] === "contact") openContact(parts[1]);
  else if (parts[0] === "placement") { $("#v-placement").hidden = false; $("#title").textContent = "Placement"; openPlacement(); }
  else if (parts[0] === "chess") { $("#v-chess").hidden = false; $("#title").textContent = `Chess · ${contactName(parts[1])}`; CH.sel = null; loadChess(); }
  else if (tab === "contacts") { if (!split) { $("#v-contacts").hidden = false; $("#title").textContent = "Contacts"; loadContacts(); } }
  else if (tab === "map") { $("#v-map").hidden = false; $("#title").textContent = "Map"; showMap(); }
  else if (tab === "signal") { showSub("signal", parts[1]); loadStats(); if (parts[1] === "packets") loadPackets(); }
  else if (tab === "radio") { showSub("radio", parts[1]); renderRadio(); fillSettings(); fillFilters(); loadStats(); renderBatteryList(); if (parts[1] === "about") loadAbout(); if (parts[1] === "signing") loadSigning(); if (parts[1] === "account") loadAccount(); }
  else if (!split) { $("#v-chats").hidden = false; $("#title").textContent = "MeshCore"; loadConvs(); }
  syncMuteBtn(); showTicker(); drawAir();
  animateNav(from, parts, before);
}
// Signal and Radio open on a short menu; each feature is its own page (#/signal/charts).
function showSub(view, sub) {
  const sec = $(`#v-${view}`);
  sec.hidden = false;
  const page = sub && sec.querySelector(`.subpage[data-sub="${CSS.escape(sub)}"]`);
  sec.querySelector(".sub-home").hidden = !!page;
  sec.querySelectorAll(".subpage").forEach((d) => (d.hidden = d !== page));
  $("#title").textContent = page ? page.dataset.title : view === "signal" ? "Signal" : "Radio";
  page?.querySelector(".range-slot")?.append($("#range"));   // one range picker, shared
}

wideMq.addEventListener?.("change", () => {
  wide = wideMq.matches;
  document.body.classList.toggle("wide", wide);
  go();
  window.dispatchEvent(new Event("resize"));   // charts re-measure
});

// Refresh what's on screen without re-routing or moving the scroll position
// (used when the app comes back to the foreground or the stream recovers).
async function refreshView() {
  const [view, id] = S.route, my = nav;
  try {
    if (view === "dm" || view === "chan") {
      const rows = await api(`/messages/${view}/${encodeURIComponent(id)}${showHidden ? "?hidden=true" : ""}`);
      if (my !== nav) return;
      S.thread = rows; renderThread(); markRead(view, id);
      if (isSplit()) loadConvs();
    } else if (view === "contacts" || (view === "contact" && isSplit())) loadContacts();
    else if (view === "signal" || view === "radio") { if (view === "radio") renderRadio(); loadStats(); }
    else if (view === "map") showMap();
    else if (view === "placement") openPlacement();
    else if (view === "chess") loadChess();
    else if (view !== "contact") loadConvs();
  } catch { /* offline: the banner says so */ }
}
window.addEventListener("hashchange", navigate);
$("#back").onclick = () => (location.hash = ["signal", "radio"].includes(S.route[0]) ? `#/${S.route[0]}`
  : S.route[0] === "chess" ? `#/dm/${S.route[1]}`
  : { contact: "#/contacts", placement: "#/signal" }[S.route[0]] || "#/chats");
// Keyboard (desktop): Esc closes the open conversation/contact, "/" jumps to search.
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || $("#sheet").open) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  if (e.key === "Escape" && ["dm", "chan", "contact", "placement", "chess"].includes(S.route[0])) { e.preventDefault(); $("#back").click(); }
  else if (e.key === "/" && ["chats", "dm", "chan"].includes(S.route[0]) && !$("#v-chats").hidden) { e.preventDefault(); $("#search").focus(); }
});

// ---------- chats ----------
const contactName = (prefix) => S.contacts.find((c) => c.prefix === prefix)?.name || prefix.slice(0, 8);
const chanName = (idx) => S.state?.channels?.[idx] || (idx === "0" ? "Public" : `Channel ${idx}`);

// "Last heard": MeshCore has no presence, so this is the latest sign of life the
// bridge saw — an advert, a DM, a channel post or a delivery receipt.
function presence(c) {
  const ts = c?.heard?.[0] ? c.heard[0] * 1000 : 0;
  if (!ts) return null;
  const age = Date.now() - ts;
  return { cls: age < 15 * 60e3 ? "p-on" : age < 2 * 3600e3 ? "p-recent" : "p-off",
    text: `heard ${age < 60e3 ? "just now" : ago(ts) + " ago"}`, how: c.heard[1] || "" };
}
const presenceDot = (c) => { const p = presence(c); return p ? `<i class="pdot ${p.cls}" title="${esc(p.text + (p.how ? " · " + p.how : ""))}"></i>` : ""; };
const contactByPrefix = (prefix) => S.contacts.find((c) => c.prefix === prefix);

// A DM on a saved (direct) route arrives with an empty path: each repeater strips
// itself as it forwards. Our own saved route to them, reversed, is the best guess.
const likelyRoute = (m) => {
  const r = m.kind === "dm" && m.direction === "in" && m.path_len == null && contactByPrefix(m.peer)?.route;
  return r?.length ? [...r].reverse() : null;
};

const routeText = (c) => c.path_len < 0 ? "no fixed route" : c.path_len === 0 ? "direct" : `${c.path_len} hop${c.path_len === 1 ? "" : "s"}`;
// The list's preview line says who spoke last: "You: …", or the sender in a channel.
function lastLine(c) {
  if (!c.last_text) return "&nbsp;";
  const r = parseReaction(c.last_text);
  const who = c.last_dir === "out" ? "You" : c.kind === "chan" ? c.last_sender : "";
  const by = !who ? "" : who === "You" ? `<span class="by">You${r ? "" : ":"}</span> `
    : `<span class="by tint"${tint(who)}>${esc(who)}${r ? "" : ":"}</span> `;
  return by + (r ? `${who ? "reacted" : "Reacted"} ${esc(r.emoji)}` : esc(mecpSummary(c.last_text) || c.last_text));
}
// The data line under a chat: how its last message travelled, or how yours went out.
function convMeta(c) {
  const m = c.last_meta; if (!m) return "";
  if (c.last_dir === "out") {
    if (m.status === "delivered") return `<span class="q-good-t">✓ delivered</span>`;
    if (m.status === "failed") return `<span class="q-bad-t">✗ ${m.echoes ? "no receipt" : "not sent"}</span>`;
    if (m.status === "queued") return "queued…";
    if (m.echoes) return `<span class="q-good-t">✓ on mesh · ↺ ×${m.echoes}</span>`;
    return m.status === "sending" ? "sending…" : "sent";
  }
  const bits = [];
  if (m.path_len != null) bits.push(m.path_len === 0 ? "direct" : hopsText(m.path_len) + (m.path_names ? ` via ${esc(shortVia(m.path_names))}` : ""));
  if (m.snr != null) bits.push(`<span class="${snrT(m.snr)}">SNR ${fmtDb(m.snr)}</span>`);
  return bits.join(" · ");
}
const convRow = (c) => {
  const name = c.kind === "chan" ? chanName(c.peer) : c.name || contactName(c.peer);
  const muted = c.muted_until != null;
  const cls = (c.unread ? " unread" : "") + (muted ? " muted-conv" : "");
  const cur = S.route[0] === c.kind && S.route[1] === c.peer ? ` aria-current="true"` : "";
  const meta = convMeta(c);
  // Phones drop this line to fit more chats; a failed send keeps it so it isn't missed.
  const keep = c.last_dir === "out" && c.last_meta?.status === "failed";
  return `<a href="#/${c.kind}/${esc(c.peer)}" class="${cls.trim()}"${cur}>
    ${c.kind === "chan" ? `<span class="badge chan">#</span>` : av(name, contactByPrefix(c.peer)?.type, presenceDot(contactByPrefix(c.peer)))}
    <span class="meta"><div class="name">${esc(name)}${muted ? muteIco : ""}</div><div class="last">${lastLine(c)}</div>${meta ? `<div class="row-meta${keep ? "" : " opt"}">${meta}</div>` : ""}</span>
    <span class="when">${c.last_ts ? ago(c.last_ts) : ""}${c.mentions || c.unread ? `<span class="marks">${c.mentions ? '<span class="at" title="You were mentioned">@</span>' : ""}${c.unread ? `<span class="count-badge">${c.unread}</span>` : ""}</span>` : ""}</span></a>`;
};

// Contacts change rarely (the stream says when): refetch at most every 30 s.
let contactsAt = 0, contactsP = null;
function refreshContacts(force = false) {
  if (!force && contactsP) return contactsP;
  if (!force && Date.now() - contactsAt < 30_000) return Promise.resolve(S.contacts);
  contactsP = api("/contacts").then((c) => { S.contacts = c; contactsAt = Date.now(); return c; })
    .finally(() => { contactsP = null; });
  return contactsP;
}
async function loadConvs() {
  const my = nav;
  // Saved copy first, so the list is there the instant the app opens.
  if (!S.convs.length) { const c = await peek("/conversations"); if (c && !S.convs.length && my === nav) { S.convs = c; renderConvs(); } }
  const ct = refreshContacts().catch(() => null);
  try { S.convs = await api("/conversations"); }
  catch (err) {
    if (!S.convs.length) $("#convs").innerHTML = `<p class="empty">Can't reach the bridge right now. Your chats will appear when it's back.</p>`;
    return;
  }
  renderConvs();
  loadDiscovered();
  const before = S.contacts;
  ct.then(() => { if (S.contacts !== before && $("#convs").offsetParent) renderConvs(); });
}
function renderConvs() {
  const notify = new Set(S.state?.notify_channels || []);
  setBadge(S.convs.reduce((n, c) => n + (c.muted_until != null ? 0 : c.kind === "dm" || notify.has(c.peer) ? c.unread : c.mentions), 0));
  syncMuteBtn();
  const seen = new Set(S.convs.map((c) => `${c.kind}:${c.peer}`));
  // Unread conversations first, then newest first.
  const isUnread = (c) => c.unread > 0 || c.mentions > 0 ? 1 : 0;
  const active = [...S.convs].sort((a, b) => isUnread(b) - isUnread(a) || (b.last_ts || 0) - (a.last_ts || 0));
  const quiet = Object.keys(S.state?.channels || {}).filter((idx) => !seen.has(`chan:${idx}`))
    .map((idx) => ({ kind: "chan", peer: idx, last_text: "No messages yet", last_ts: 0 }));
  $("#convs").innerHTML = active.map(convRow).join("")
    || `<p class="empty">No messages yet. Join a channel with <b>+ Channel</b>, or message a contact below.</p>`;
  $("#quiet-wrap").hidden = !quiet.length;
  $("#quiet-count").textContent = quiet.length ? `(${quiet.length})` : "";
  $("#quiet").innerHTML = quiet.map(convRow).join("");
  const people = S.contacts.filter((c) => c.type === 1 && !seen.has(`dm:${c.prefix}`));
  $("#people-wrap").hidden = !people.length;
  $("#people").innerHTML = people.map((c) => `<a href="#/dm/${c.prefix}"${S.route[0] === "dm" && S.route[1] === c.prefix ? ` aria-current="true"` : ""}>
      ${av(c.name, 1)}
      <span class="meta"><div class="name">${esc(c.name)}</div><div class="last">${routeText(c)}</div></span></a>`).join("");
}
const loadConvsSoon = debounce(() => { if (S.route[0] === "chats" || (isSplit() && ["dm", "chan"].includes(S.route[0]))) loadConvs(); }, 500);

const setBadge = (n) => { try { n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.(); } catch { /* unsupported */ } };
const markRead = (kind, peer) => api("/read", { method: "POST", body: JSON.stringify({ kind, peer }) })
  .then((r) => { setBadge(r.badge); if (isSplit()) loadConvsSoon(); }).catch(() => {});

let searchTimer;
$("#search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = $("#search").value.trim();
  const searching = q.length >= 2;
  $("#results").hidden = !searching; $("#chat-home").hidden = searching;
  $("#people-wrap").hidden = searching || !$("#people").children.length;
  if (!searching) return;
  searchTimer = setTimeout(async () => {
    try {
      const rows = await api(`/search?q=${encodeURIComponent(q)}`);
      $("#results").innerHTML = rows.map((m) => `<a href="#/${m.kind}/${esc(m.peer)}">
        ${m.kind === "chan" ? `<span class="badge chan">#</span>` : av(m.where)}
        <span class="meta"><div class="name">${esc(m.where)}${m.sender && m.kind === "chan" ? ` · ${esc(m.sender)}` : ""}</div>
        <div class="last">${esc(m.text)}</div></span><span class="when">${ago(m.ts)}</span></a>`).join("") || `<p class="empty">No messages match "${esc(q)}".</p>`;
    } catch (err) { fail(err, "Search failed"); }
  }, 250);
});

async function loadDiscovered() {
  let rows;
  try { rows = await api("/channels/discovered"); } catch { return; }
  const found = rows.filter((r) => r.name), unknown = rows.filter((r) => !r.name);
  $("#discovered").innerHTML = found.map((r) => `<label>
      <span class="badge chan">#</span>
      <span class="meta"><div class="name">${esc(r.name)}</div>
      <div class="last">${r.count} message${r.count === 1 ? "" : "s"} heard · last ${ago(r.last_ts)} ago</div></span>
      <button class="btn primary sm" data-join="${esc(r.name)}">Join</button></label>`).join("")
    + (unknown.length ? `<p class="hint">${unknown.length} more active channel${unknown.length === 1 ? " is" : "s are"} private or under a name nobody's guessed yet (${unknown.reduce((n, r) => n + r.count, 0)} messages heard). Try a name:</p>` : "")
    || `<p class="hint">Listening… public channels appear here as they're heard.</p>`;
  $("#disc-note").textContent = found.length ? `(${found.length} to join)` : "";
}
$("#discovered").addEventListener("click", async (e) => {
  const name = e.target.dataset.join; if (!name) return;
  e.preventDefault();
  try { const r = await api("/channels", { method: "POST", body: JSON.stringify({ name }) }); await refreshState(); toast(`Joined ${name}`); location.hash = `#/chan/${r.idx}`; }
  catch (err) { fail(err, "Couldn't join"); }
});
$("#guess").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("#guess-name").value.trim(); if (!name) return;
  try {
    const r = await api("/channels/guess", { method: "POST", body: JSON.stringify({ name }) });
    toast(r.found ? `${r.name} is active — ${r.count} messages heard. Tap Join.` : `${r.name} hasn't been heard yet. It'll be checked against new traffic.`);
    $("#guess-name").value = ""; loadDiscovered();
  } catch (err) { fail(err, "Couldn't check"); }
};

let showHidden = false;
async function loadHiddenBar(kind, peer) {
  let hidden = 0;
  try { ({ hidden } = await api(`/messages/${kind}/${encodeURIComponent(peer)}/hidden-count`)); } catch { /* optional */ }
  if (S.route[0] !== kind || S.route[1] !== peer) return;
  const bar = $("#hidden-bar");
  bar.hidden = !hidden;
  bar.innerHTML = hidden ? `${hidden} message${hidden === 1 ? "" : "s"} hidden by spam filters · <a href="#" id="toggle-hidden">${showHidden ? "hide them" : "show"}</a>` : "";
  $("#toggle-hidden")?.addEventListener("click", (e) => { e.preventDefault(); showHidden = !showHidden; openThread(kind, peer); });
}

// Recent conversations kept in memory so reopening one is instant, and a fetch
// started when a finger lands on a chat row (it's usually done by the tap).
const threadCache = new Map(), prefetched = new Map();
function fetchThread(kind, peer) {
  const url = `/messages/${kind}/${encodeURIComponent(peer)}${showHidden ? "?hidden=true" : ""}`;
  const pre = prefetched.get(url); prefetched.delete(url);
  return pre && Date.now() - pre.t < 4000 ? pre.p : api(url);
}
document.addEventListener("pointerdown", (e) => {
  const a = e.target.closest?.('a[href^="#/dm/"], a[href^="#/chan/"]'); if (!a) return;
  const [, kind, peer] = a.getAttribute("href").split("/");
  const url = `/messages/${kind}/${peer}${showHidden ? "?hidden=true" : ""}`;
  if (prefetched.has(url)) return;
  const p = api(url); p.catch(() => {});
  prefetched.set(url, { p, t: Date.now() });
}, { passive: true });
async function openThread(kind, peer) {
  const my = nav;
  $("#v-thread").hidden = false;
  showSignToggle();
  $("#title").textContent = kind === "chan" ? chanName(peer) : contactName(peer);
  const pr = kind === "dm" && presence(contactByPrefix(peer));
  if (pr) $("#title").insertAdjacentHTML("beforeend", ` <small class="presence ${pr.cls}" title="${esc(pr.how)}">${esc(pr.text)}</small>`);
  const key = `${kind}:${peer}`, cached = threadCache.get(key);
  // Show what we had straight away, at the bottom; the fresh copy replaces it
  // in place a moment later. That includes the chat you had open last time:
  // its rows are still here, but the screen in between scrolled the page.
  let early = false;
  if (S.threadKey !== key) {
    S.threadKey = key; S.seen = null; clearReply();
    if (cached) S.thread = cached;
    else { S.thread = []; $("#msgs").innerHTML = `<p class="empty">Loading…</p>`; }
  }
  if (S.thread.length) { S.lastRead = 0; renderThread(true); early = true; }
  const readP = api(`/read/${kind}/${encodeURIComponent(peer)}`).then((r) => r.last_read || 0, () => 0);
  const rowsP = fetchThread(kind, peer);
  if (!early) {
    // Not in memory: the saved copy from last time paints in a few ms; the fresh one follows.
    const savedP = showHidden ? Promise.resolve(false) : peek(`/messages/${kind}/${encodeURIComponent(peer)}`).then((saved) => {
      if (!saved?.length || my !== nav || S.thread.length) return false;
      S.thread = saved; S.lastRead = 0; renderThread(true); early = true; return true;
    });
    navWait = savedP.then((ok) => ok || Promise.all([readP, rowsP])).then(() => new Promise(requestAnimationFrame), () => {});
  }
  const last = await readP;
  if (my !== nav) return;
  S.lastRead = last;
  markRead(kind, peer);   // advances read to now; S.lastRead holds where we were
  let rows;
  try { rows = await rowsP; }
  catch { if (my === nav && !early) $("#msgs").innerHTML = `<p class="empty">Can't load messages — the bridge isn't reachable.</p>`; return; }
  if (my !== nav) return;
  S.thread = rows;
  // Land on the first unread message, unless you've already scrolled up from the bottom.
  renderThread(!early || nearBottom());
  loadHiddenBar(kind, peer);
}

// ---------- reactions ----------
// MeshCore has no reaction packet, so a reaction is an ordinary short message any
// client can read: "@[Alice] 👍" in a channel (or a room), just "👍" in a DM, plus
// ` "quote…"` when it's for an older message than their latest. This app folds
// them under the message they're for; other apps show them as a normal message.
const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const QUOTE_MAX = 24;
const EMOJI_RE = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\uFE0F|\u200D)+$/u;
const REACT_RE = /^(?:@\[([^\]]{1,32})\] )?(\S{1,16})(?: "(.{1,40})")?$/su;
const isEmoji = (t) => EMOJI_RE.test(t) && (!seg || [...seg.segment(t)].length === 1);
function parseReaction(t) {
  const m = REACT_RE.exec(String(t || "").trim());
  if (!m || !isEmoji(m[2])) return null;
  return { to: m[1] || null, emoji: m[2], quote: m[3] ? m[3].replace(/…$/, "") : null };
}
// The message a reaction (row i of rows, parsed as p) is for: the latest earlier
// message from whoever it names (you, if it names your radio), matching the quote.
function reactionTarget(rows, r, p, i) {
  const me = S.state?.name;
  const from = (m) => p.to ? (p.to === me ? m.direction === "out" : m.direction === "in" && m.sender === p.to)
    : r.kind === "chan" ? m.sender !== r.sender || m.direction !== r.direction
    : m.direction !== r.direction;
  for (let j = i - 1; j >= Math.max(0, i - 300); j--) {
    const m = rows[j];
    if (from(m) && !parseReaction(m.text) && (!p.quote || m.text.startsWith(p.quote))) return m;
  }
  return null;
}
// Whose name a reaction to m carries: channel and room posts name their author.
const reactTo = (m) => m.kind === "chan" || (m.sender && m.sender !== contactName(m.peer)) ? m.sender : null;
function reactionText(m, emoji) {
  const to = reactTo(m), p = { to, emoji, quote: null };
  const mine = { kind: m.kind, direction: "out", sender: S.state?.name };
  const latest = reactionTarget(S.thread, mine, p, S.thread.length) === m;
  const quote = latest ? "" : m.text.length > QUOTE_MAX ? m.text.slice(0, QUOTE_MAX).trimEnd() + "…" : m.text;
  return (to ? `@[${to}] ` : "") + emoji + (quote ? ` "${quote}"` : "");
}
// Reactions grouped onto their target message id; their own rows are hidden.
// A reaction of yours that failed stays a normal bubble so it can be resent.
// Each person counts once per emoji, so a repeat (or a resend) doesn't inflate it.
function groupReactions(rows) {
  const on = new Map(), hide = new Set();
  rows.forEach((m, i) => {
    const p = parseReaction(m.text);
    if (!p || (m.direction === "out" && m.status === "failed")) return;
    const t = reactionTarget(rows, m, p, i); if (!t) return;
    hide.add(m.id);
    if (!on.has(t.id)) on.set(t.id, []);
    const list = on.get(t.id), mine = m.direction === "out";
    const who = mine ? "You" : m.sender || contactName(m.peer);
    const r = { id: m.id, ts: m.ts, emoji: p.emoji, mine, pending: m.status === "sending", who };
    const dup = list.findIndex((x) => x.emoji === r.emoji && x.mine === mine && x.who === who);
    if (dup < 0) list.push(r); else list[dup] = { ...r, id: list[dup].id };   // keep its place, take the latest
  });
  return { on, hide };
}
const byEmoji = (list) => {
  const by = new Map();
  for (const r of list) { if (!by.has(r.emoji)) by.set(r.emoji, []); by.get(r.emoji).push(r); }
  return by;
};
function reactsHtml(list, fresh, msgId) {
  if (!list?.length) return "";
  return `<div class="reacts">${[...byEmoji(list)].map(([emoji, rs]) => {
    const cls = (rs.some((r) => r.mine) ? " mine" : "") + (rs.every((r) => r.pending) ? " pending" : "");
    const anim = rs.some((r) => fresh.has(r.id)) ? "" : ` style="animation:none"`;
    const names = rs.map((r) => r.who).join(", ");
    return `<button type="button" class="react${cls}"${anim} data-reacts="${msgId}" data-emoji="${esc(emoji)}" title="${esc(names)}" aria-label="${esc(`${emoji} ${rs.length}: ${names}`)}">${emoji}${rs.length > 1 ? `<b>${rs.length}</b>` : ""}</button>`;
  }).join("")}</div>`;
}
// Who reacted to a message: the tapped emoji first, then the rest, newest first in each.
function reactionDetails(msgId, first) {
  const list = S.reacts?.get(msgId); if (!list?.length) return;
  const groups = [...byEmoji(list)].sort(([a], [b]) => (b === first) - (a === first));
  const when = (ts) => new Date(ts).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  showSheet(`<h3 tabindex="-1">Reactions</h3>` + groups.map(([emoji, rs]) =>
    `<section class="react-who"><h4><span>${emoji}</span> ${rs.length}</h4><ul>${[...rs].sort((a, b) => b.ts - a.ts).map((r) =>
      `<li><span class="name${r.mine ? "" : " tint"}"${r.mine ? "" : tint(r.who)}>${esc(r.who)}</span>${r.pending ? `<span class="muted">sending…</span>` : `<time>${when(r.ts)}</time>`}</li>`).join("")}</ul></section>`).join(""));
}

// Inline contact cards people paste in chat: <64-hex pubkey:type:name>
const CARD_RE = /&lt;([0-9a-fA-F]{64}):([1-4]):([^&]{1,32}?)&gt;/g;
const cardHtml = ([, key, type, name]) => {
  const known = S.contacts.some((c) => c.public_key === key.toLowerCase());
  const mine = key.toLowerCase() === S.state?.public_key?.toLowerCase();
  return `<span class="card-chip" data-card-key="${key}" data-card-type="${type}" data-card-name="${name}">👤 ${name} <span class="tag">${TYPES[type] || ""}</span> ${mine ? "<b>you</b>" : known ? "<b>✓ in contacts</b>" : "<button>Add</button>"}</span>`;
};
// meshcore:// links in chat (the official app's share links): contact/add and
// advert links become the same Add chip as a card, channel/add a Join button.
// Matched on escaped text, so "&" arrives as "&amp;".
const MESH_LINK_RE = /meshcore:\/\/[^\s<>"']+/gi;
const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
function meshLinkHtml(escaped) {
  const tail = escaped.match(/[.,;:!?)\]]+$/)?.[0] || "";   // sentence punctuation isn't part of the link
  const uri = unesc(tail ? escaped.slice(0, -tail.length) : escaped);
  const keep = () => escaped;
  const m = uri.match(/^meshcore:\/\/(contact|channel)\/add\?(.+)$/i);
  if (m) {
    let q; try { q = new URLSearchParams(m[2]); } catch { return keep(); }
    if (m[1].toLowerCase() === "contact") {
      const key = (q.get("public_key") || "").toLowerCase(), type = q.get("type") || "1";
      if (!/^[0-9a-f]{64}$/.test(key) || !/^[1-4]$/.test(type)) return keep();
      return cardHtml([, key, type, esc((q.get("name") || key.slice(0, 8)).slice(0, 32))]) + esc(tail);
    }
    const name = (q.get("name") || "").trim(); if (!name) return keep();
    const idx = Object.entries(S.state?.channels || {}).find(([, n]) => n.toLowerCase() === name.toLowerCase())?.[0];
    return (idx != null ? `<a class="chan-link" href="#/chan/${idx}">${esc(name)}</a>`
      : `<button type="button" class="join-chan" data-mesh-uri="${esc(uri)}" title="Join ${esc(name)}">${esc(name)} · Join</button>`) + esc(tail);
  }
  const hex = uri.replace(/^meshcore:\/\//i, "");
  const info = /^([0-9a-f]{2}){100,}$/i.test(hex) ? decodeAdvertUri(hex) : null;
  if (!info?.key) return keep();
  const known = S.contacts.some((c) => c.public_key === info.key), mine = info.key === S.state?.public_key?.toLowerCase();
  return `<span class="card-chip">👤 ${esc(info.name || info.key.slice(0, 8))} <span class="tag">${TYPES[info.type] || ""}</span> ${mine ? "<b>you</b>" : known ? "<b>✓ in contacts</b>" : `<button type="button" data-mesh-uri="${esc(uri)}">Add</button>`}</span>${esc(tail)}`;
}
// "#name" in a message: a link when you're in that channel, else a Join button.
const HASHTAG_RE = /(^|[\s(,;:!?])#([\p{L}\p{N}_-]{2,30})/gu;
function tagChannels(html) {
  const mine = new Map(Object.entries(S.state?.channels || {}).map(([i, n]) => [n.toLowerCase(), i]));
  return html.replace(HASHTAG_RE, (all, pre, name) => {
    const tag = "#" + name, idx = mine.get(tag.toLowerCase());
    return pre + (idx != null ? `<a class="chan-link" href="#/chan/${idx}">${tag}</a>`
      : `<button type="button" class="join-chan" data-join-chan="${tag}" title="Join ${tag}">${tag} · Join</button>`);
  });
}
// Web links. Matched on escaped text too, so stop at an escaped quote or bracket.
const WEB_LINK_RE = /https?:\/\/(?:(?!&(?:lt|gt|quot);)[^\s<>"])+/gi;
function trimLink(l) {   // sentence punctuation isn't part of the link; a ")" is if it was opened inside
  for (;;) {
    const c = l.at(-1);
    if (/[.,;:!?'\]*]/.test(c) && !/&amp;$/.test(l) || (c === ")" && l.split(")").length > l.split("(").length)) l = l.slice(0, -1);
    else return l;
  }
}
const webLinkHtml = (escaped) => {
  const l = trimLink(escaped);
  return `<a class="web-link" href="${l}" target="_blank" rel="noopener noreferrer">${l}</a>${escaped.slice(l.length)}`;
};

// Link previews: the bridge reads the page's title and picture address, the
// picture itself loads from its own site. Loading one tells that site someone
// looked, and anyone on the mesh can post a link, so it waits for a tap unless
// you choose Always (Appearance; kept per device).
const PV = { got: new Map(), busy: new Set() };   // url -> card data, or { error }
const pvMode = () => { const m = lsGet("link-previews"); return ["off", "always"].includes(m) ? m : "tap"; };
const previewUrl = (t) => {
  const m = [...esc(t).matchAll(WEB_LINK_RE)].map((x) => unesc(trimLink(x[0]))).find((u) => /^https:/i.test(u));
  return m || null;
};
function previewInner(url) {
  const d = PV.got.get(url);
  if (PV.busy.has(url)) return `<span class="pv-note">Loading preview…</span>`;
  if (!d) return pvMode() === "tap" ? `<button type="button" class="btn sm" data-pv-load>Show preview</button>` : "";
  if (d.error) return `<span class="pv-note">No preview for this link</span>`;
  const img = /^https:\/\//i.test(d.image || "") ? d.image : null;
  return `<a class="pv-card" href="${esc(url)}" target="_blank" rel="noopener noreferrer">
    ${img ? `<span class="pv-img"><img src="${esc(img)}" alt="${esc(d.title || "Picture from the link")}" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>` : ""}
    <span class="pv-txt">${d.title ? `<b>${esc(d.title)}</b>` : ""}<small>${esc(d.site)}</small></span></a>`;
}
function previewHtml(m) {
  const url = pvMode() === "off" ? null : previewUrl(m.text);
  return url ? `<div class="pv" data-pv="${esc(url)}">${previewInner(url)}</div>` : "";
}
// Redraw one link's cards without moving what you're reading.
function drawPreview(url) {
  document.querySelectorAll("#msgs .pv").forEach((el) => {
    if (el.dataset.pv !== url) return;
    const sc = scroller(), stick = nearBottom(), top = sc.scrollTop, h = el.offsetHeight;
    const above = el.getBoundingClientRect().bottom < sc.getBoundingClientRect().top;
    el.innerHTML = previewInner(url);
    if (stick) sc.scrollTop = 1e9;
    else sc.scrollTop = top + (above ? el.offsetHeight - h : 0);
  });
}
async function loadPreview(url) {
  if (PV.busy.has(url) || PV.got.has(url)) return;
  PV.busy.add(url); drawPreview(url);
  let d;
  try { d = await api(`/preview?url=${encodeURIComponent(url)}`); } catch { d = { error: "offline" }; }
  PV.busy.delete(url); PV.got.set(url, d); drawPreview(url);
  if (d.error) setTimeout(() => PV.got.delete(url), 60000);   // may be retried when the chat is next drawn
}
// Always: only links that actually come into view are looked up.
const pvSeen = new IntersectionObserver((es) => es.forEach((e) => {
  if (e.isIntersecting) { pvSeen.unobserve(e.target); loadPreview(e.target.dataset.pv); }
}));
function watchPreviews() {
  pvSeen.disconnect();
  if (pvMode() === "always") document.querySelectorAll("#msgs .pv").forEach((el) => { if (!PV.got.has(el.dataset.pv)) pvSeen.observe(el); });
}
// A picture that won't load leaves just the title. (error doesn't bubble: capture it)
$("#msgs").addEventListener("error", (e) => {
  if (e.target.matches?.(".pv-img img")) e.target.closest(".pv-img").classList.add("broken");
}, true);

function renderText(t) {
  const s = esc(t), out = [];
  let at = 0;
  const hits = [...s.matchAll(CARD_RE)].map((m) => [m, cardHtml(m)])
    .concat([...s.matchAll(MESH_LINK_RE)].map((m) => [m, meshLinkHtml(m[0])]))
    .concat([...s.matchAll(WEB_LINK_RE)].map((m) => [m, webLinkHtml(m[0])]))
    .sort((a, b) => a[0].index - b[0].index);
  for (const [m, html] of hits) {
    if (m.index < at) continue;
    out.push(tagChannels(s.slice(at, m.index)), html); at = m.index + m[0].length;
  }
  out.push(tagChannels(s.slice(at)));
  return out.join("");
}

function dmStatusTip(m) {
  if (m.kind !== "dm") return m.status;
  if (m.status === "delivered") return "Their radio sent back a receipt — it arrived. No need to resend.";
  if (m.status === "queued") return "Waiting for your previous message to them to finish, so the two don't collide on air.";
  if (m.status === "sending") return m.attempts
    ? `Try ${m.attempts}: out on the mesh, waiting for a receipt. Far contacts can take a minute or two.`
    : "Handing it to the radio.";
  if (m.status === "failed") return m.echoes
    ? "A repeater rebroadcast it, but no receipt came back. Probably arrived; the receipt can get lost over several hops. A late receipt in the next 10 minutes still flips it to delivered. Resend only if they go quiet."
    : "No repeater was heard passing it on, so it never left your area. Safe to resend.";
  return m.status;
}

function chanStatusTip(m) {
  if (m.status === "failed") return "The radio couldn't send it. Resend.";
  if (m.status === "sending") return "Waiting its turn on the radio.";
  if (m.echoes) return `${m.echoes} repeater${m.echoes === 1 ? "" : "s"} rebroadcast it — it's out on the mesh. Channels have no read receipt, so this is as confirmed as delivery gets.`;
  if (Date.now() - m.ts < 60000) return "Sent to the mesh, waiting to hear a repeater carry it.";
  return "No repeater was heard rebroadcasting it, so it didn't get out of your area. Resend.";
}

// Signed-message badge. A valid signature only proves a key signed it; the
// anti-spoof part is key_state (match = key you pinned for this name, changed =
// a DIFFERENT key, the spoof alarm).
function signedChip(m) {
  if (m.key_state === "unsigned_usual") return ` <span class="chip q-ok" title="${esc(m.sender)} usually signs, and you pinned their key, but this post came with no signature. It may not be them.">⚠ unsigned · usually signs</span>`;
  if (!m.signed) return "";
  if (m.signed_ok === 1) {
    if (m.key_state === "mine") return ` <span class="verified" title="Signed with your radio's key">🔏</span>`;
    if (m.key_state === "match") return ` <span class="verified" title="Signed — key matches the one you pinned for ${esc(m.signed_name || m.sender)}">✓🔏</span>`;
    if (m.key_state === "changed") return ` <span class="chip q-bad" title="Valid signature, but a DIFFERENT key than you pinned for ${esc(m.sender)} — possible impersonator">⚠ key changed</span>`;
    if (m.key_state === "revoked") return ` <span class="chip q-bad" title="Signed with a key its owner has revoked — don't trust it">⚠ revoked key</span>`;
    if (m.key_state === "radio_only") return ` <span class="chip q-bad" title="${esc(m.sender)} has a protected signing key, but this was signed by their radio alone. Anyone with access to the radio can do that.">⚠ radio-only signature</span>`;
    return ` <span class="chip" title="Signed and valid, but you haven't pinned a key for ${esc(m.sender)} yet — open to verify">🔏 signed</span>`;
  }
  if (m.signed_ok === 0) return ` <span class="chip q-bad" title="Carries a signature that does NOT check out — ignore it">🔏✗</span>`;
  // legacy room-relay attribution (no crypto)
  return ` <span class="chip" title="Relayed with author tag ${esc(m.signed_name || m.signed)}">🔏</span>`;
}

// MECP emergency messages (@mecp/mecp in vendor/mecp.js, https://mecp.radio): codes in words, the
// position/time/people pulled out, a colour per severity, the raw text kept
// underneath so you can see exactly what went over the air.
const MECP_SEV_WORD = ["Life-threatening", "Time-critical", "Important", "Normal"];
const MECP_SEV_ICON = ["🆘", "⚠️", "🔶", "ℹ️"];
const mecpBook = () => window.MECP_EN || { severities: {}, categories: {}, codes: {} };
function mecpDuration(min) {
  if (min % 1440 === 0) return `${min / 1440}d`;
  if (min % 60 === 0) return `${min / 60}h`;
  if (min > 60) return `${Math.floor(min / 60)}h${min % 60}min`;
  return `${min}min`;
}
// Human words for a code, including the ones no codebook has.
function mecpCodeText(c) {
  const t = mecpBook().codes[c];
  if (t) return t;
  if (c[0] === "U") return "Private use (app-specific)";
  return "Unknown code";
}
// One line for a chat-list preview.
function mecpSummary(text) {
  const d = window.MECP?.decode(text); if (!d) return null;
  const v = d.conventions;
  const sev = mecpBook().severities[d.severity]?.local || ["MAYDAY", "URGENT", "SAFETY", "ROUTINE"][d.severity];
  const bits = [d.codes.map(mecpCodeText).join(", ")];
  if (v.pax) bits.push(`${v.pax} ${v.pax === 1 ? "person" : "people"}`);
  if (v.timestamp) bits.push(`at ${v.timestamp}`);
  if (v.duration) bits.push(`ETA ${mecpDuration(v.duration)}`);
  if (v.callsign) bits.push(`from ${v.callsign}`);
  return `${MECP_SEV_ICON[d.severity]} ${sev}: ${bits.join(" · ")}`;
}
function mecpFact(c) {
  const v = c.value;
  if (c.name === "pax") return `${v} ${v === 1 ? "person" : "people"}`;
  if (c.name === "gps") return `${v.lat}, ${v.lon}`;
  if (c.name === "timestamp") return v;
  if (c.name === "duration") return `ETA ${mecpDuration(v)}`;
  return { language: "@", callsign: "~", reference: "#", appDesignator: "" }[c.name] + v;
}
function mecpCard(m) {
  const d = window.MECP?.decode(m.text); if (!d) return "";
  const v = d.conventions, B = mecpBook();
  const facts = [];
  if (v.pax) facts.push(`<span>👥 ${v.pax} ${v.pax === 1 ? "person" : "people"}</span>`);
  if (v.gps) {
    const { lat, lon } = v.gps;
    const km = m.direction === "in" && S.state?.lat ? kmBetween([S.state.lat, S.state.lon], [lat, lon]) : null;
    const far = km != null ? ` · ${km.toFixed(1)} km away` : "";
    facts.push(`<a href="https://www.openstreetmap.org/?mlat=${lat}&amp;mlon=${lon}#map=15/${lat}/${lon}" target="_blank" rel="noopener">📍 ${lat}, ${lon}</a><span class="muted">${far}</span>`);
  }
  if (v.timestamp) facts.push(`<span title="Their local time; MECP carries no time zone">🕒 ${v.timestamp}</span>`);
  if (v.duration) facts.push(`<span>⏱ ETA ${mecpDuration(v.duration)}</span>`);
  if (v.callsign) facts.push(`<button type="button" class="chip callsign" data-call="${esc(v.callsign)}">📻 ${esc(v.callsign)}</button>`);
  if (v.reference) facts.push(`<span>#${esc(v.reference)}</span>`);
  if (v.language) facts.push(`<span title="Language of the note">🗣 ${esc(v.language)}</span>`);
  if (v.appDesignator) facts.push(`<span title="App that defines the U codes">app ${esc(v.appDesignator)}</span>`);
  // The note: tokens inside prose are shown in words where they sit; ones at the
  // start or end are already in the facts row, so they're dropped there.
  let note = "";
  if (d.freetext) {
    const t = d.freetext, segs = []; let at = 0;
    for (const c of d.claims) { segs.push({ text: t.slice(at, c.start) }, { claim: c }); at = c.end; }
    segs.push({ text: t.slice(at) });
    const real = segs.map((x, i) => (x.text && x.text.trim() && /[\p{L}\p{N}]/u.test(x.text) ? i : -1)).filter((i) => i >= 0);
    if (real.length) {
      const a = real[0], z = real[real.length - 1];
      note = segs.slice(a, z + 1).map((x) => x.claim ? `<span class="mecp-tok">${esc(mecpFact(x.claim))}</span>` : esc(x.text)).join("").trim();
    }
  }
  const drill = d.codes.includes("D01") ? `<span class="mecp-drill">DRILL</span>` : "";
  return `<div class="mecp sev-${d.severity}">
    <div class="mecp-h"><b>${MECP_SEV_ICON[d.severity]} ${esc(B.severities[d.severity]?.local || "")}</b> <span>${MECP_SEV_WORD[d.severity]}</span>${drill}</div>
    <ul class="mecp-codes">${d.codes.map((c) => `<li><code>${c}</code> ${esc(mecpCodeText(c).replace("[time]", v.duration ? mecpDuration(v.duration) : "time not given").replace("[N]pax", v.pax ? `${v.pax} people` : "people"))}</li>`).join("")}</ul>
    ${facts.length ? `<div class="mecp-facts">${facts.join("")}</div>` : ""}
    ${note ? `<p class="mecp-note">${note}</p>` : ""}
    <code class="mecp-raw" title="Exactly what was sent (MECP)">${esc(m.text)}</code></div>`;
}

function msgHtml(m, reacts = null, fresh = new Set()) {
  const dmFailWord = m.echoes ? "no receipt" : "not sent";
  const stWord = m.kind === "dm"
    ? { sending: m.attempts > 1 ? `sending… try ${m.attempts}` : "sending…", queued: "queued…",
        delivered: "✓ delivered", failed: `✗ ${dmFailWord}`, sent: "sent" }
    : { sending: "sending…", delivered: "✓ delivered", failed: "✗ failed", sent: "sent" };
  const st = m.direction === "out"
    ? `<span class="st-${m.status}" title="${esc(dmStatusTip(m))}">${stWord[m.status] || ""}</span>` : "";
  const sig = m.snr != null ? `<span class="${snrT(m.snr)}" title="${esc(qWord(m.snr))}">SNR ${fmtDb(m.snr)}</span>` : "";
  const rssi = m.rssi != null ? `<span>RSSI ${m.rssi}</span>` : "";
  const warn = m.warn ? `<span class="q-bad-t" title="${esc(m.warn)}">⚠ unusual route</span>` : "";
  const hops = m.direction === "in"
    ? (m.path_len != null ? `<span${m.path_names ? ` title="${esc(m.path_names)}"` : ""}>${m.path_len === 0 ? "direct" : hopsText(m.path_len) + (m.path_names ? ` via ${esc(shortVia(m.path_names))}` : "")}</span>`
      : (m.kind === "dm" ? (() => { const lr = likelyRoute(m);
          return `<span title="${lr ? `Likely via ${esc(lr.join(" → "))} (your saved route to them, reversed)` : "Arrived on an established direct route — no flood path to count"}">saved route${lr ? ` · likely ${esc(shortVia(lr.join(" → ")))}` : ""}</span>`; })() : ""))
    : "";
  const again = m.repeats > 1
    ? `<span title="${m.kind === "dm"
        ? `Their app sent this ${m.repeats} times because your delivery receipt didn't reach them`
        : `Posted ${m.repeats} times`}">received ${m.repeats} times</span>` : "";
  const rtt = m.rtt_ms ? `<span title="round trip">rtt ${(m.rtt_ms / 1000).toFixed(1)} s</span>` : "";
  const dmEcho = m.direction === "out" && m.kind === "dm" && m.status !== "delivered" && m.echoes != null
    ? `<span>${m.echoes ? `↺ repeated ×${m.echoes}` : "↺ not repeated yet"}</span>` : "";
  const chanStale = m.kind === "chan" && m.status === "sent" && !m.echoes && Date.now() - m.ts > 60000;
  const echo = m.direction === "out" && m.kind === "chan"
    ? (m.status === "sending"
        ? `<span class="st-sending live" title="Waiting its turn on the radio">⋯ sending to radio</span>`
        : m.status === "failed"
        ? `<span class="st-failed" title="${esc(chanStatusTip(m))}">✗ not sent</span>`
        : m.echoes
          ? `<span class="st-delivered" title="${esc(chanStatusTip(m))}">✓ on mesh · ↺ ×${m.echoes}${m.echo_via ? ` via ${esc(m.echo_via)}` : ""}</span>`
          : chanStale
            ? `<span class="st-failed" title="${esc(chanStatusTip(m))}">✗ not picked up</span>`
            : `<span class="st-sending live" title="${esc(chanStatusTip(m))}">↗ sent · listening for repeats</span>`)
    : "";
  const roomAuthor = m.direction === "in" && m.kind === "dm" && m.sender && m.sender !== contactName(m.peer);
  const badge = m.verified ? ` <span class="verified" title="Route matches the sender you confirmed">✓</span>` : "";
  const signedBadge = signedChip(m);
  // Every row names who it's from; channel and room authors can be tapped to mention them.
  const author = m.direction === "out" ? "You" : m.sender || contactName(m.peer);
  const canMention = m.direction === "in" && (m.kind === "chan" || roomAuthor) && m.sender;
  const who = m.direction === "out" ? `<span class="who me">You</span>`
    : `<span class="who tint"${canMention ? ` data-mention="${esc(m.sender)}"` : ""}${tint(author)}>${esc(author)}</span>`;
  // Phones show only SNR (in the head row) and drop the route line unless something is
  // wrong; tapping the message opens the full route.
  const quick = m.direction === "in" && m.snr != null ? `<span class="m-q ${snrT(m.snr)}">SNR ${fmtDb(m.snr)}</span>` : "";
  const head = `<div class="m-head"><span class="m-time">${hhmm(m.ts)}</span>${who}${m.direction === "in" ? badge + signedBadge : ""}${quick}</div>`;
  const canResend = m.direction === "out" && (m.status === "failed" ||
    (m.kind === "chan" && m.status === "sent" && !m.echoes && Date.now() - m.ts > 60000));
  const resendLabel = m.kind === "dm" && m.status === "failed" && m.echoes ? "↻ Send again anyway" : "↻ Resend";
  const resend = canResend ? `<div class="msg-actions"><button type="button" class="resend" data-resend="${m.id}">${resendLabel}</button></div>` : "";
  const failHint = m.kind === "dm" && m.status === "failed"
    ? `<p class="hint-line">${m.echoes
        ? "Reached the mesh, but no receipt came back yet. It most likely arrived, and a late receipt will still flip this to delivered. Resend only if they don't reply."
        : "No repeater picked this up, so it didn't get out. Resend."}</p>` : "";
  const chanHint = m.direction === "out" && (chanStale || (m.kind === "chan" && m.status === "failed"))
    ? `<p class="hint-line">No repeater was heard carrying this, so it didn't get out. Resend.</p>` : "";
  const arrive = fresh.has(m.id) ? " arrive" : "";
  const meta = m.direction === "in" ? hops + sig + rssi + again + warn + rtt
    : (m.kind === "chan" ? echo : st + dmEcho) + rtt;
  const usual = m.key_state === "unsigned_usual" ? " usual" : "";
  return `<div class="msg ${m.direction}${m.mention ? " mention" : ""}${usual}${m.hidden ? " is-hidden" : ""}${arrive}" data-id="${m.id}"><span class="swipe-ico" aria-hidden="true">↩</span>${head}<div class="text">${chessChip(m) || mecpCard(m) || renderText(m.text) + previewHtml(m)}</div>
    ${reactsHtml(reacts, fresh, m.id)}${meta ? `<div class="m-meta${m.direction === "in" && !m.warn ? " opt" : ""}">${meta}</div>` : ""}${failHint}${chanHint}${resend}</div>`;
}

// The sheet slides away rather than vanishing. Every close goes through this,
// including Esc and the Close button.
const sheetEl = $("#sheet"), nativeClose = HTMLDialogElement.prototype.close;
let sheetOut = null;
sheetEl.close = function (v) {
  if (sheetOut) return;
  if (!this.open || calmMq.matches || !this.animate) return nativeClose.call(this, v);
  this.classList.add("closing");
  sheetOut = this.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(1.5rem)" }],
    { duration: 150, easing: "cubic-bezier(.4, 0, 1, 1)" });
  sheetOut.onfinish = () => { sheetOut = null; this.classList.remove("closing"); nativeClose.call(this, v); };
};
sheetEl.addEventListener("cancel", (e) => { e.preventDefault(); sheetEl.close(); });
sheetEl.addEventListener("submit", (e) => {
  if (e.target.method !== "dialog") return;
  e.preventDefault(); sheetEl.close(e.submitter?.value ?? "");
});
// A short list of labelled choices; each runs once the sheet has closed.
function menuSheet(title, items) {
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${esc(title)}</h3><div class="menu-opts">${items.map(([label, hint], i) =>
    `<button type="button" class="btn" data-menu="${i}"><b>${esc(label)}</b>${hint ? `<small>${esc(hint)}</small>` : ""}</button>`).join("")}</div>`);
  $("#sheet-body").querySelectorAll("[data-menu]").forEach((b) => (b.onclick = () => { $("#sheet").close(); items[+b.dataset.menu][2](); }));
}
function showSheet(html, { noClose = false } = {}) {
  const d = $("#sheet");
  if (sheetOut) { sheetOut.cancel(); sheetOut = null; d.classList.remove("closing"); }
  $("#sheet-body").innerHTML = html;
  d.querySelector(":scope > form[method=dialog]").hidden = noClose;   // not a form inside the body
  if (!d.open) d.showModal();
  d.scrollTop = 0;
  // Focus the heading so the dialog doesn't jump to (and ring) the first button.
  (d.querySelector("[autofocus]") || d.querySelector("h3"))?.focus({ preventScroll: true });
}

// A small "where did this message go" picture: you → repeaters → them, with each
// leg coloured by what we actually know (a repeat heard, a receipt back, the SNR).
function jrNode(ico, lbl) { return `<div class="jr-node"><div class="jr-ico">${ico}</div><div class="jr-lbl">${lbl}</div></div>`; }
function jrLeg(cls, lbl) { return `<div class="jr-leg jr-${cls}"><span class="jr-leg-lbl">${lbl}</span><span class="jr-line"></span></div>`; }

function journeyHtml(m) {
  const chan = m.kind === "chan";
  if (m.direction === "out" && !chan) {
    const e = m.echoes || 0, got = m.status === "delivered", sending = m.status === "sending";
    const l1 = e ? "ok" : (sending ? "wait" : "bad");
    const l2 = got ? "ok" : (e ? "maybe" : (sending ? "wait" : "bad"));
    const say = got ? "Delivered — their radio sent back a receipt, so it definitely arrived."
      : sending ? "Sent onto the mesh — waiting to hear a receipt."
      : e ? `${e} repeater${e === 1 ? "" : "s"} rebroadcast it onto the mesh, but no receipt came back across the hops. It most likely arrived — the receipt just got lost on the way home.`
      : "No repeater was heard carrying it, so it never left your area. Resend.";
    return `<div class="journey">${jrNode("📱", "You")}${jrLeg(l1, e ? `↺ ×${e}` : (sending ? "sending…" : "no repeat"))}${jrNode("📡", "repeaters")}${jrLeg(l2, got ? "✓ receipt" : (e ? "likely got it" : (sending ? "…" : "✗ no receipt")))}${jrNode("👤", esc(contactName(m.peer)))}</div><p class="jr-say">${say}</p>`;
  }
  if (m.direction === "out" && chan) {
    const e = m.echoes || 0, sending = m.status === "sending" || (!e && Date.now() - m.ts < 60000);
    const l1 = e ? "ok" : (sending ? "wait" : "bad");
    const say = e ? `${e} repeater${e === 1 ? "" : "s"} rebroadcast it, so it's out on the mesh. Channels have no receipt — this is as confirmed as a broadcast gets.`
      : sending ? "Sent — waiting to hear a repeater carry it."
      : "No repeater was heard carrying it, so it didn't get out. Resend.";
    return `<div class="journey">${jrNode("📱", "You")}${jrLeg(l1, e ? `↺ ×${e}` : (sending ? "sending…" : "✗ no repeat"))}${jrNode("📡", "mesh")}</div><p class="jr-say">${say}</p>`;
  }
  const snr = m.snr, q = snrGrade(snr).leg;
  const lr = likelyRoute(m);
  const leglbl = (m.path_len != null ? hopsText(m.path_len) : (m.kind === "dm" ? "saved route" : "heard")) + (snr != null ? ` · ${snr} dB` : "");
  if (lr) {   // their side first: them → likely repeaters → you
    const say = `Came down a saved route, so the packet carries no hop list (each repeater removes itself as it forwards). ` +
      `Your saved route to them, reversed, is the likely path.${snr != null ? ` You heard the last hop at SNR ${snr} dB (${qWord(snr)}).` : ""}`;
    return `<div class="journey">${jrNode("👤", esc(m.sender || contactName(m.peer)))}${jrLeg("wait", "likely")}${(lr.length > 3 ? [lr[0], `+${lr.length - 2} more`, lr.at(-1)] : lr).map((n) => jrNode("📡", esc(n))).join(jrLeg("wait", ""))}${jrLeg(q, snr != null ? `${snr} dB` : "")}${jrNode("📱", "You")}</div><p class="jr-say">${say}</p>`;
  }
  const say = snr == null ? "Received." :
    `You heard this at SNR ${snr} dB (${qWord(snr)})${m.path_len ? ", over " + hopsText(m.path_len) : ""}. That's how well you hear them — not how well they hear you.`;
  return `<div class="journey">${jrNode("👤", esc(m.sender || contactName(m.peer)))}${jrLeg(q, leglbl)}${jrNode("📱", "You")}</div><p class="jr-say">${say}</p>`;
}

async function renderRoute(c) {
  const key = c.public_key;
  const cur = c.path_len < 0 ? "Flooding — radio picks a path each time (reliable, but slower and spams the mesh)"
    : c.path_len === 0 ? "Direct — 0 hops"
    : `Pinned ${c.path_len}-hop route`;
  let reps = [];
  try { reps = (await api("/nearby?hours=168")).filter((n) => n.type === 2 && n.pubkey); } catch { /* offline */ }
  const seen = new Set(), opts = [];
  for (const r of reps.sort((a, b) => (b.snr ?? -99) - (a.snr ?? -99))) {
    const h = r.pubkey.slice(0, 2);
    if (seen.has(h)) continue; seen.add(h);
    opts.push(`<option value="${h}">${esc(r.name || r.pubkey.slice(0, 8))} (${h}${r.snr != null ? ", " + r.snr + "dB" : ""})</option>`);
  }
  if (S.route[0] !== "contact" || S.route[1] !== key) return;
  $("#c-route").innerHTML = `<p class="hint">Now: <b>${cur}</b>. Normally the radio learns routes by itself — pin one only to force a path it won't pick on its own.</p>
    <form id="route-form" class="form">
      <label>Add a repeater hop (strongest first)
        <select id="route-rep"><option value="">+ pick a repeater…</option>${opts.join("")}</select></label>
      <label>Path — 2 hex characters per hop, you → them
        <input id="route-path" placeholder="e.g. dd (1 hop) or ddf3 (2 hops)" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <div class="row-actions"><button type="submit" class="btn primary">Pin route</button><button type="button" class="btn" id="route-flood">↺ Back to flood</button></div>
      <small class="hint">A pinned route skips flooding — faster and less mesh traffic, but only works while every hop is reachable. Go back to flood if it gets flaky.</small>
    </form>`;
  $("#route-rep").onchange = (e) => { if (e.target.value) { $("#route-path").value += e.target.value; e.target.value = ""; } };
  const setPath = async (path, done) => {
    try {
      await api(`/contacts/${key}/path`, { method: "POST", body: JSON.stringify({ path }) });
      S.contacts = await api("/contacts"); toast(done); openContact(key);
    } catch (err) { fail(err, "Couldn't change route"); }
  };
  $("#route-form").onsubmit = (e) => { e.preventDefault(); setPath($("#route-path").value.trim(), "Route pinned ✓"); };
  $("#route-flood").onclick = () => setPath("", "Back to flood ✓");
}

function msgDetails(m) {
  const enc = m.kind === "dm"
    ? "🔒 End-to-end. Encrypted to your key — only your radio's private key can unlock it. The radio decrypted it; over the air it was ciphertext that repeaters relayed without reading."
    : "🔑 Channel key. Anyone holding this channel's shared password can read it — encrypted on air, but not private between two people.";
  const summary = {
    From: m.direction === "out" ? "You" : m.sender || contactName(m.peer),
    [m.direction === "out" ? "Sent" : "Received"]: new Date(m.ts).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }),
    Route: m.path_names ? `${m.path_names} → you` : null,
  };
  const rows = {
    Encryption: enc,
    "From key": m.direction === "in" && m.kind === "dm" && m.peer ? m.peer.slice(0, 12) : null,
    "Sender's clock": m.sender_ts ? `${new Date(m.sender_ts * 1000).toLocaleTimeString()} (${Math.round(m.ts / 1000 - m.sender_ts)}s before arrival)` : null,
    Signal: m.snr != null ? `SNR ${m.snr} dB (${qWord(m.snr)})${m.rssi != null ? ` · RSSI ${m.rssi} dBm` : ""}` : null,
    Hops: m.direction === "in" ? (m.path_len != null ? hopsText(m.path_len)
      : (m.kind === "dm" ? (likelyRoute(m) ? `via saved route · likely ${likelyRoute(m).join(" → ")} (your route to them, reversed; the packet itself carries no hop list)`
        : "via saved route (sent down an established path, so no hop list)") : null)) : null,
    "⚠ Warning": m.warn || null,
    Signed: m.key_state === "unsigned_usual" ? `⚠ no signature, though ${m.sender} usually signs and you pinned their key — it may be someone else using their name`
      : !m.signed ? null
      : m.signed_ok === 0 ? `🔏✗ carries a signature that does not check out — ignore it`
      : m.key_state === "mine" ? `🔏 signed with your key`
      : m.key_state === "match" ? `✓🔏 valid — key matches the one you pinned for ${m.sender}`
      : m.key_state === "changed" ? `⚠ valid signature, but a DIFFERENT key than you pinned for ${m.sender} — possible impersonator`
      : m.key_state === "revoked" ? `⚠ signed with a key its owner revoked — don't trust it`
      : m.key_state === "radio_only" ? `⚠ signed by ${m.sender}'s radio alone, not their protected key. Anyone with access to the radio can do that.`
      : m.key_state === "unpinned" ? `🔏 valid signature by key ${m.signed} — not pinned to ${m.sender} yet`
      : `🔏 by ${m.signed_name || "key " + m.signed}`,
    Verified: m.verified ? "✓ route matches the sender you confirmed" : null,
    Status: m.status,
    "Round trip": m.rtt_ms ? `${(m.rtt_ms / 1000).toFixed(1)} s` : null,
    Repeats: m.echoes != null && m.direction === "out" ? `${m.echoes}${m.echo_via ? " via " + m.echo_via : ""}` : null,
    Length: `${new TextEncoder().encode(m.text).length} / 140 bytes`,
  };
  // Signed message with a valid signature → pin its KEY (cryptographic). Unsigned
  // → the weaker route-origin confirm. Don't offer when already the matching pin.
  const canPinKey = m.direction === "in" && m.kind === "chan" && m.sender && m.signed_ok === 1
    && m.key_state !== "match" && m.key_state !== "mine";
  const canTrust = !canPinKey && m.direction === "in" && m.kind === "chan" && m.sender
    && (m.path || m.path_len === 0) && !m.verified;
  const canMap = m.direction === "in" && ((m.path && m.path.length) || m.path_len === 0);
  // DM the sender of a channel post, if their name matches a person/room you have
  // as a contact (so we hold their key). Prefer a key-verified signer.
  const dmTo = m.kind === "chan" && m.direction === "in" && m.sender
    ? S.contacts.find((c) => (c.type === 1 || c.type === 3) && c.name === m.sender)
    : null;
  // Fixed path: reverse this inbound DM's hop order to get a candidate route back.
  const canPin = m.kind === "dm" && m.direction === "in" && m.path && m.path.length >= 2;
  const revPath = canPin ? (m.path.match(/../g) || []).reverse().join("") : "";
  const kv = (o) => Object.entries(o).filter(([, v]) => v != null && v !== "")
    .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("");
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>Message details</h3>${journeyHtml(m)}
    <dl class="kv">${kv(summary)}</dl>
    ${dmTo ? `<div class="actions"><button type="button" class="btn primary" id="dm-btn">💬 Message ${esc(dmTo.name)} privately</button></div>` : ""}
    ${m.kind === "chan" && m.direction === "in" && m.sender && !dmTo ? `<p class="hint">To DM ${esc(m.sender)}, add them as a contact first (Contacts → Nearby, or scan their QR) — a channel name alone isn't enough to reach them.</p>` : ""}
    ${m.direction === "in" && callsignOf(summary.From) ? `<div class="actions"><button type="button" class="btn" data-call="${callsignOf(summary.From)}">📻 ${callsignOf(summary.From)} — ham profile</button></div>` : ""}
    ${canMap ? `<div class="actions"><button type="button" class="btn" id="routemap-btn">🗺 Show route on map</button></div>` : ""}
    ${canPin ? `<div class="actions"><button type="button" class="btn" id="pin-btn">🧭 Pin this route (${revPath.length / 2} hops)</button>
      <button type="button" class="btn" id="unpin-btn">↺ Back to flood</button></div>
      <p class="hint">Pins a fixed route to ${esc(m.sender || contactName(m.peer))} instead of flooding. If replies start failing, go back to flood.</p>` : ""}
    ${canPinKey ? `<div class="actions"><button type="button" class="btn primary" id="trust-btn">${m.key_state === "changed" ? `⚠ Pin this new key as ${esc(m.sender)}` : `🔏 Pin ${esc(m.sender)}'s key`}</button></div>
      <p class="hint">${m.key_state === "changed"
        ? `This signature is valid but signed with a <b>different key</b> than you pinned for ${esc(m.sender)}. Only pin it if you're sure they changed radios — otherwise it may be an impersonator.`
        : `Remembers this signing key as the real ${esc(m.sender)}. Future posts in their name signed by a different key are then flagged.`}</p>` : ""}
    ${canTrust ? `<div class="actions"><button type="button" class="btn" id="trust-btn">✓ This is really ${esc(m.sender)}</button>
      <button type="button" class="btn" id="untrust-btn">Forget confirmed route</button></div>
      <p class="hint">Channel names can be faked. Confirming remembers where the real ${esc(m.sender)} sends from, and flags their name arriving from anywhere else.</p>` : ""}
    <details class="fold"><summary>Technical details</summary><dl class="kv">${kv(rows)}</dl></details>`);
  $("#dm-btn")?.addEventListener("click", () => { $("#sheet").close(); location.hash = `#/dm/${dmTo.prefix}`; });
  $("#routemap-btn")?.addEventListener("click", () => routeMap(m).catch((err) => fail(err, "Couldn't map the route")));
  const sheetAct = (id, fn, ok, what) => $(id)?.addEventListener("click", async () => {
    try { await fn(); $("#sheet").close(); if (ok) toast(ok); } catch (err) { fail(err, what); }
  });
  sheetAct("#pin-btn", () => api(`/contacts/${m.peer}/path`, { method: "POST", body: JSON.stringify({ path: revPath }) }),
    `Pinned a ${revPath.length / 2}-hop route to ${m.sender || contactName(m.peer)}`, "Couldn't pin");
  sheetAct("#unpin-btn", () => api(`/contacts/${m.peer}/path`, { method: "POST", body: JSON.stringify({ path: "" }) }),
    "Back to flood routing", "Couldn't reset");
  sheetAct("#trust-btn", async () => { await api("/trust", { method: "POST", body: JSON.stringify({ message_id: m.id, trust: true }) }); refreshView(); },
    `${m.sender} confirmed`, "Couldn't confirm");
  sheetAct("#untrust-btn", async () => { await api("/trust", { method: "POST", body: JSON.stringify({ message_id: m.id, trust: false }) }); refreshView(); },
    "Confirmed route forgotten", "Couldn't forget");
}

// Draw a message's hops on a map: sender → each repeater in the path → you.
// Hop bytes (1 per repeater) are matched to a known node's pubkey for coords;
// unlocated hops are listed but skipped on the line.
async function routeMap(m) {
  await need("leaflet");
  if (!S.contacts.length) S.contacts = await api("/contacts");
  let nearby = []; try { nearby = await api("/nearby?hours=720"); } catch { /* optional */ }
  const byKey = {};
  for (const c of S.contacts) if (c.lat || c.lon) byKey[c.public_key.toLowerCase()] = { name: c.name, lat: c.lat, lon: c.lon };
  for (const n of nearby) if ((n.lat || n.lon) && !byKey[n.pubkey]) byKey[n.pubkey] = { name: n.name, lat: n.lat, lon: n.lon };
  const findHop = (hop) => { const k = Object.keys(byKey).find((x) => x.startsWith(hop.toLowerCase())); return k ? byKey[k] : null; };

  const pts = [];
  let sender = null;
  if (m.kind === "dm") { const c = S.contacts.find((x) => x.prefix === m.peer); if (c && (c.lat || c.lon)) sender = { name: c.name, lat: c.lat, lon: c.lon }; }
  else sender = Object.values(byKey).find((v) => v.name === m.sender) || null;
  if (sender) pts.push({ ...sender, kind: "sender" });

  const hops = m.path ? (m.path.match(/.{1,2}/g) || []) : [];
  const missing = [];
  for (const h of hops) { const r = findHop(h); if (r) pts.push({ ...r, kind: "hop" }); else missing.push(h); }
  if (S.state?.lat) pts.push({ name: "You", lat: S.state.lat, lon: S.state.lon, kind: "me" });

  if (pts.length < 2) return toast("Not enough located nodes on this route to map it"
    + (missing.length ? ` — ${missing.length} hop(s) have no known position yet.` : "."));

  const km = (a, b) => {                       // great-circle distance, km
    const R = 6371, r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  };
  const legs = pts.slice(1).map((p, i) => km(pts[i], p));
  const total = legs.reduce((a, b) => a + b, 0);
  const me = pts.find((p) => p.kind === "me"), snd = pts.find((p) => p.kind === "sender");
  const crow = me && snd ? km(snd, me) : null;

  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>Route on map</h3><div id="route-map" class="route-map"></div>
    <p class="hint"><b>${total.toFixed(1)} km</b> over ${legs.length} hop${legs.length !== 1 ? "s" : ""}${crow != null ? ` · ${crow.toFixed(1)} km straight-line` : ""}${missing.length ? ` · ${missing.length} hop(s) not located` : ""}<br>${esc(m.path_names || "direct")}</p>`);
  const rmap = L.map($("#route-map"), { zoomControl: true });
  addBaseLayer(rmap);
  $("#sheet").addEventListener("close", () => rmap.remove(), { once: true });   // frees its WebGL context
  const line = pts.map((p) => [p.lat, p.lon]);
  const kind = { sender: "person", hop: "rep", me: "you" };
  pts.forEach((p, i) => L.marker([p.lat, p.lon], { icon: pin(kind[p.kind] || "person", { size: p.kind === "hop" ? 14 : 15 }) })
    .bindPopup(`<b>${esc(p.name)}</b><br>${p.kind === "sender" ? "sender" : p.kind === "me" ? "you" : "repeater"}${p.kind === "hop" ? " · hop " + i : ""}${i ? ` · ${legs[i - 1].toFixed(1)} km from previous` : ""}`).addTo(rmap));
  // Animate the message hopping leg by leg, labelling each leg's distance.
  const grow = L.polyline([], { color: css("--accent"), weight: 3, opacity: .9, dashArray: "6 4" }).addTo(rmap);
  let i = 0;
  const step = () => {
    if (!document.getElementById("route-map")) return;   // sheet closed mid-animation
    grow.addLatLng(line[i]);
    if (i > 0) {
      const a = line[i - 1], b = line[i], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      L.marker(mid, { icon: L.divIcon({ className: "leg-km", html: legs[i - 1].toFixed(1) + " km" }), interactive: false }).addTo(rmap);
    }
    if (++i < line.length) setTimeout(step, 500);
  };
  setTimeout(() => { rmap.invalidateSize(); rmap.fitBounds(line, { padding: [30, 30], maxZoom: 14 }); step(); }, 60);
}

$("#msgs").addEventListener("click", async (e) => {
  const card = e.target.closest("[data-card-key]");
  if (card) {
    e.stopPropagation();
    if (e.target.tagName !== "BUTTON") return;
    const btn = e.target; btn.disabled = true; btn.textContent = "…";
    try {
      await api("/contacts/card", { method: "POST", body: JSON.stringify({
        public_key: card.dataset.cardKey, type: +card.dataset.cardType, name: card.dataset.cardName }) });
      S.contacts = await api("/contacts"); renderThread(); toast(`Added ${card.dataset.cardName}`);
    } catch (err) { fail(err, "Couldn't add"); btn.disabled = false; btn.textContent = "Add"; }
    return;
  }
  const ml = e.target.closest("[data-mesh-uri]");
  if (ml) {
    e.stopPropagation();
    if (await handleMeshUri(ml.dataset.meshUri)) renderThread();
    return;
  }
  const jc = e.target.closest("[data-join-chan]");
  if (jc) {
    e.stopPropagation();
    const name = jc.dataset.joinChan;
    if (!await confirmSheet(`Join ${name}?`, "A public hashtag channel: anyone who adds the same name can read and post.", "Join")) return;
    try { const r = await api("/channels", { method: "POST", body: JSON.stringify({ name }) }); await refreshState(); toast(`Joined ${name}`); location.hash = `#/chan/${r.idx}`; }
    catch (err) { fail(err, "Couldn't join"); }
    return;
  }
  const rs = e.target.closest("[data-resend]");
  if (rs) {
    e.stopPropagation();
    if (!await confirmSheet("Resend this message?", "If the first one did arrive, they'll see it twice.", "Resend")) return;
    rs.disabled = true; rs.textContent = "…";
    try { await api(`/messages/${rs.dataset.resend}/resend`, { method: "POST" }); toast("Resent"); }
    catch (err) { fail(err, "Couldn't resend"); rs.disabled = false; rs.textContent = "↻ Resend"; }
    return;
  }
  if (e.target.closest(".chess-chip, .web-link, .pv-card")) return;   // links go where they say
  const pv = e.target.closest("[data-pv-load]");
  if (pv) { e.stopPropagation(); loadPreview(pv.closest(".pv").dataset.pv); return; }
  const rc = e.target.closest("[data-reacts]");
  if (rc) { e.stopPropagation(); reactionDetails(+rc.dataset.reacts, rc.dataset.emoji); return; }
  const at = e.target.closest("[data-mention]");
  if (at) {
    text.value = `@[${at.dataset.mention}] ` + text.value; text.focus(); text.dispatchEvent(new Event("input"));
    return;
  }
  const el = e.target.closest(".msg"); if (!el) return;
  const m = S.thread.find((x) => x.id === +el.dataset.id); if (m) msgDetails(m);
});

// ---------- message gestures: hold (or right-click) for reactions, swipe right to reply ----------
let gest = null, menuMsg = null, eatClick = false;
const msgOf = (el) => S.thread.find((x) => x.id === +el.dataset.id);
const swallowClick = () => { eatClick = true; setTimeout(() => (eatClick = false), 400); };
$("#msgs").addEventListener("click", (e) => { if (eatClick) { e.stopPropagation(); e.preventDefault(); eatClick = false; } }, true);
$("#msgs").addEventListener("pointerdown", (e) => {
  const el = e.target.closest(".msg");
  if (!el || e.button > 0 || e.target.closest("button, a, [data-card-key]")) return;
  gest = { el, id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, swipe: false, touch: e.pointerType !== "mouse" };
  gest.timer = setTimeout(() => {
    if (!gest || gest.swipe) return;
    gest.held = true;          // the tap that ends this hold mustn't also open details
    navigator.vibrate?.(8);
    openMsgMenu(el);
  }, 450);
});
$("#msgs").addEventListener("pointermove", (e) => {
  if (!gest || e.pointerId !== gest.id || gest.held) return;
  const dx = e.clientX - gest.x, dy = e.clientY - gest.y;
  if (!gest.swipe) {
    if (Math.hypot(dx, dy) < 8) return;
    clearTimeout(gest.timer);
    if (!gest.touch || dx < 0 || Math.abs(dx) < Math.abs(dy) * 1.5) { gest = null; return; }   // a scroll, not a swipe
    gest.swipe = true; gest.el.classList.add("swiping");
  }
  gest.dx = Math.max(0, Math.min(dx, 96));
  const pull = gest.dx < 60 ? gest.dx : 60 + (gest.dx - 60) * .35;   // resists past the trigger point
  gest.el.style.transform = `translateX(${pull}px)`;
  gest.el.querySelector(".swipe-ico").style.opacity = Math.min(1, gest.dx / 60);
  const ready = gest.dx >= 60;
  if (ready !== gest.el.classList.contains("swipe-ready")) { gest.el.classList.toggle("swipe-ready", ready); if (ready) navigator.vibrate?.(6); }
});
const endGesture = (e) => {
  if (!gest || e.pointerId !== gest.id) return;
  clearTimeout(gest.timer);
  const { el, swipe, dx, held } = gest; gest = null;
  if (held) return swallowClick();
  if (!swipe) return;
  swallowClick();
  el.classList.remove("swiping", "swipe-ready");
  el.style.transform = ""; el.querySelector(".swipe-ico").style.opacity = "";
  const m = msgOf(el);
  if (e.type === "pointerup" && dx >= 60 && m) startReply(m);
};
$("#msgs").addEventListener("pointerup", endGesture);
$("#msgs").addEventListener("pointercancel", endGesture);
$("#msgs").addEventListener("contextmenu", (e) => {
  const el = e.target.closest(".msg"); if (!el) return;
  e.preventDefault();
  if (menuMsg?.el !== el) openMsgMenu(el);
});

function closeMsgMenu() {
  if (!menuMsg) return;
  menuMsg.menu.remove(); menuMsg.el.classList.remove("held"); menuMsg = null;
}
function openMsgMenu(el) {
  closeMsgMenu();
  const m = msgOf(el); if (!m) return;
  const canReact = m.direction === "in" && (m.kind === "dm" || m.sender) && !parseReaction(m.text);
  const menu = document.createElement("div");
  menu.className = "react-menu"; menu.setAttribute("role", "menu");
  menu.innerHTML = (canReact ? `<div class="emojis">${REACTIONS.map((r) => `<button type="button" role="menuitem" data-react="${r}" aria-label="React ${r}">${r}</button>`).join("")}</div>` : "")
    + `<div class="acts"><button type="button" role="menuitem" data-act="reply">↩ Reply</button><button type="button" role="menuitem" data-act="copy">Copy</button><button type="button" role="menuitem" data-act="info">Details</button></div>`;
  document.body.append(menu);
  el.classList.add("held");
  menuMsg = { menu, el, m };
  // Above the message if it fits, else below; kept on screen.
  const r = el.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
  const left = Math.min(Math.max(8, m.direction === "out" ? r.right - w : r.left), innerWidth - w - 8);
  const above = r.top - h - 8 > 8;
  const top = above ? r.top - h - 8 : Math.min(r.bottom + 8, innerHeight - h - 8);
  Object.assign(menu.style, { left: left + "px", top: top + "px" });
  menu.style.setProperty("--oy", above ? "100%" : "0%");
  menu.style.setProperty("--ox", m.direction === "out" ? "100%" : "0%");
  menu.querySelector("button").focus({ preventScroll: true });
  menu.onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    closeMsgMenu();
    if (b.dataset.react) sendReaction(m, b.dataset.react);
    else if (b.dataset.act === "reply") startReply(m);
    else if (b.dataset.act === "info") msgDetails(m);
    else if (b.dataset.act === "copy") navigator.clipboard?.writeText(m.text).then(() => toast("Copied"), () => toast("Couldn't copy", "err"));
  };
}
document.addEventListener("pointerdown", (e) => { if (menuMsg && !menuMsg.menu.contains(e.target)) closeMsgMenu(); }, true);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && menuMsg) { e.preventDefault(); closeMsgMenu(); } });
window.addEventListener("resize", closeMsgMenu);
for (const el of [document.querySelector("main"), $("#msgs")]) el.addEventListener("scroll", closeMsgMenu, { passive: true });

async function sendReaction(m, emoji) {
  const [kind, peer] = S.route;
  try { await api("/send", { method: "POST", body: JSON.stringify({ kind, to: peer, text: reactionText(m, emoji), sign: false }) }); }
  catch (err) { fail(err, "Reaction not sent"); }
}

// Replying: a bar above the composer shows what you're answering. In a channel
// (or room) the post starts with "@[Name] " so they get a mention; the quote
// itself is never sent, so it costs no bytes.
let reply = null;
const replyPrefix = () => reply && reply.direction === "in" && reactTo(reply) ? `@[${reactTo(reply)}] ` : "";
const withReply = (t) => { const pre = replyPrefix(); return pre && !t.startsWith(pre.trim()) ? pre + t : t; };
function startReply(m) {
  reply = m;
  const who = m.direction === "out" ? "You" : m.sender || contactName(m.peer);
  const bar = $("#reply-bar") || Object.assign(document.createElement("div"), { id: "reply-bar", className: "reply-bar" });
  bar.innerHTML = `<span class="rb-text">Replying to <b${who === "You" ? "" : ` class="tint"${tint(who)}`}>${esc(who)}</b> · ${esc(m.text)}</span>
    <button type="button" aria-label="Cancel reply">✕</button>`;
  bar.querySelector("button").onclick = () => { clearReply(); text.focus(); };
  bar.querySelector(".rb-text").onclick = () => {
    const el = $(`.msg[data-id="${m.id}"]`); if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
  };
  $("#composer").prepend(bar);
  text.focus(); text.dispatchEvent(new Event("input"));
}
function clearReply() {
  if (!reply && !$("#reply-bar")) return;
  reply = null; $("#reply-bar")?.remove(); text.dispatchEvent(new Event("input"));
}

const mainEl = document.querySelector("main");
// The conversation scrolls in <main> on phones, in its own pane on desktop.
const scroller = () => isSplit() ? $("#msgs") : mainEl;
const nearBottom = () => { const el = scroller(); return el.scrollHeight - el.scrollTop - el.clientHeight < 120; };
function renderThread(forceBottom = false) {
  const stick = forceBottom || nearBottom();
  const el = scroller(), keep = el.scrollTop;
  const lr = S.lastRead || 0;
  const { on, hide } = groupReactions(S.thread);
  S.reacts = on;
  const shown = S.thread.filter((m) => !hide.has(m.id));
  // Only messages (and reactions) that arrived since the last render animate in.
  const fresh = new Set(S.seen ? S.thread.filter((m) => !S.seen.has(m.id)).map((m) => m.id) : []);
  S.seen = new Set(S.thread.map((m) => m.id));
  if (S.threadKey) {
    threadCache.delete(S.threadKey); threadCache.set(S.threadKey, S.thread);
    if (threadCache.size > 20) threadCache.delete(threadCache.keys().next().value);
  }
  // First message newer than where we last read — the divider goes before it,
  // but only when there's at least one older (read) message above it.
  const idx = lr ? shown.findIndex((m) => m.ts > lr) : -1;
  $("#msgs").innerHTML = shown.map((m, i) =>
    (idx > 0 && i === idx ? `<div class="unread-line"><span>New since you last read</span></div>` : "") + msgHtml(m, on.get(m.id), fresh)
  ).join("") || `<p class="empty">Say hello.</p>`;
  // Scroll now, not in the next frame: frames are held during the slide between
  // screens, and a second render before then would read the old position as yours.
  const line = forceBottom && idx > 0 ? $(".unread-line") : null;
  if (line) line.scrollIntoView({ block: "center" });
  else el.scrollTop = stick ? 1e9 : keep;
  watchPreviews();
}

const LIMIT = 140, MAX_PARTS = 5, enc = new TextEncoder();
const blen = (s) => enc.encode(s).length;

// Mirror of the bridge splitter, used to preview the part count as you type.
function byteChunks(s, budget) {
  const out = []; let cur = "";
  for (let word of s.split(" ")) {
    while (blen(word) > budget) {
      let cut = word.length;
      while (blen(word.slice(0, cut)) > budget) cut--;
      if (cur) { out.push(cur); cur = ""; }
      out.push(word.slice(0, cut)); word = word.slice(cut);
    }
    const cand = cur ? cur + " " + word : word;
    if (blen(cand) <= budget) cur = cand;
    else { out.push(cur); cur = word; }
  }
  if (cur) out.push(cur);
  return out;
}
function splitMessage(t) {
  if (blen(t) <= LIMIT) return [t];
  let total = 2, chunks;
  for (;;) {
    const reserve = `[${total}/${total}] `.length;
    chunks = byteChunks(t, LIMIT - reserve);
    if (chunks.length <= total) break;
    total = chunks.length;
  }
  const n = chunks.length;
  return chunks.map((c, i) => `[${i + 1}/${n}] ${c}`);
}

const text = $("#text");
text.addEventListener("input", () => {
  const val = withReply(text.value);
  const n = text.value.trim() ? splitMessage(withReply(text.value.trim())).length : 1;
  const c = $("#count");
  const isChan = S.route?.[0] === "chan";
  c.classList.remove("over", "warn");
  c.removeAttribute("title");
  if (signOn && isChan) {
    const left = LIMIT - blen(val);
    c.textContent = `🔏 ${left}`;
    c.classList.toggle("over", left < 0 || n > 1);
    c.title = "A signed post must fit one packet.";
  } else if (n <= 1) {
    c.textContent = LIMIT - blen(val);
  } else if (isChan) {
    // Each part of a channel post floods every repeater. Warn here only.
    c.textContent = `${n} msgs ⚠`;
    c.classList.add(n > MAX_PARTS ? "over" : "warn");
    c.title = `${n} channel parts — each one floods the whole mesh. Keep it short or send as a DM.`;
  } else {
    c.textContent = `${n} msgs`;          // DM: routed, no flood warning
    c.classList.toggle("over", n > MAX_PARTS);
  }
  text.style.height = "auto"; text.style.height = text.scrollHeight + "px";
});
text.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#composer").requestSubmit(); }
  else if (e.key === "Escape" && reply) { e.preventDefault(); e.stopPropagation(); clearReply(); }
});
function insertCard() {
  const s = S.state;
  if (!s?.public_key) return toast("Radio not connected yet.", "err");
  const card = `<${s.public_key}:1:${(s.name || "me").slice(0, 31)}>`;
  const pos = text.selectionStart ?? text.value.length;
  text.value = (text.value.slice(0, pos) + (pos && !/\s$/.test(text.value.slice(0, pos)) ? " " : "") + card + " " + text.value.slice(pos)).slice(0, 200);
  text.focus(); text.dispatchEvent(new Event("input"));
}
// Composer "+" → Emergency message: build an MECP message from a form and drop it
// in the composer. It must fit one packet, so it's never split.
const mecpStore = { get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
function mecpCompose() {
  const B = mecpBook(), picked = [];
  const pos = S.state?.lat || S.state?.lon ? [S.state.lat, S.state.lon] : null;
  const call = mecpStore.get("mecp-call") || callsignOf(S.state?.name) || "";
  const byCat = {};
  for (const [c, t] of Object.entries(B.codes)) (byCat[c[0]] ||= []).push([c, t]);
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>Emergency message</h3>
    <p class="hint">MECP: coded so any MECP app shows it in the reader's own language, offline. <a href="https://mecp.radio/" target="_blank" rel="noopener">About MECP</a></p>
    <form id="mecp-form" class="form mecp-form">
      <div class="mecp-sevs" role="radiogroup" aria-label="Severity">${[0, 1, 2, 3].map((i) =>
        `<label class="sev-${i}"><input type="radio" name="sev" value="${i}"${i === 3 ? " checked" : ""}><b>${esc(B.severities[i].local)}</b><small>${MECP_SEV_WORD[i]}</small></label>`).join("")}</div>
      <label>What's happening <input type="search" id="mecp-q" placeholder="Find a code: injury, water, lost…" autocomplete="off"></label>
      <div id="mecp-picked" class="mecp-picked"></div>
      <div class="mecp-cats">${Object.entries(B.categories).map(([L, c]) => `<details data-cat="${L}"><summary>${esc(c.name)}</summary>
        ${(byCat[L] || []).map(([code, t]) => `<button type="button" class="mecp-code" data-code="${code}"><code>${code}</code> ${esc(t)}</button>`).join("")}</details>`).join("")}</div>
      <div class="two"><label>People <input name="pax" type="number" min="1" inputmode="numeric" placeholder="none"></label>
        <label class="mecp-eta" hidden>ETA, minutes <input name="eta" type="number" min="1" inputmode="numeric"></label></div>
      <div class="two"><label>Latitude <input name="lat" inputmode="decimal" value="${pos ? pos[0].toFixed(5) : ""}"></label>
        <label>Longitude <input name="lon" inputmode="decimal" value="${pos ? pos[1].toFixed(5) : ""}"></label></div>
      <button type="button" class="btn sm" id="mecp-gps">📍 Use this phone's location</button>
      <label class="check"><input type="checkbox" name="time" checked> Add the time now</label>
      <label>Callsign <input name="call" maxlength="12" autocapitalize="characters" value="${esc(call)}" placeholder="optional"></label>
      <label>Note <input name="note" maxlength="100" placeholder="optional, plain words"></label>
      <div id="mecp-preview" class="mecp-preview"></div>
      <div class="actions"><button type="submit" class="btn primary">Put in message</button></div>
    </form>`);
  const f = $("#mecp-form"), q = $("#mecp-q");
  const build = () => {
    const lat = f.lat.value.trim(), lon = f.lon.value.trim();
    const now = new Date();
    return MECP.encode({
      severity: +f.sev.value, codes: picked,
      pax: f.pax.value, duration: picked.includes("R03") ? f.eta.value : "",
      gps: lat || lon ? { lat: +lat, lon: +lon } : null,
      timestamp: f.time.checked ? `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}` : "",
      callsign: f.call.value.trim(), freetext: f.note.value.replace(/\s+/g, " ").trim(),
      language: f.note.value.trim() ? "en" : "",
    }, LIMIT);
  };
  const refresh = () => {
    $("#mecp-picked").innerHTML = picked.length ? picked.map((c) => `<button type="button" class="chip" data-unpick="${c}">${c} ${esc(mecpCodeText(c))} ✕</button>`).join("")
      : `<span class="hint">Pick one or more codes below.</span>`;
    f.querySelectorAll("[data-code]").forEach((b) => b.classList.toggle("on", picked.includes(b.dataset.code)));
    f.querySelector(".mecp-eta").hidden = !picked.includes("R03");
    const r = build();
    $("#mecp-preview").innerHTML = r.text
      ? `${mecpCard({ text: r.text })}<p class="hint${r.ok ? "" : " q-bad-t"}">${r.ok ? `${r.bytes} of ${LIMIT} bytes, one packet.` : esc(r.error)}</p>`
      : `<p class="hint">${esc(r.error)}</p>`;
    f.querySelector("[type=submit]").disabled = !r.ok;
  };
  f.addEventListener("click", (e) => {
    const b = e.target.closest("[data-code],[data-unpick]"); if (!b) return;
    const c = b.dataset.code || b.dataset.unpick, i = picked.indexOf(c);
    if (i >= 0) picked.splice(i, 1); else picked.push(c);
    refresh();
  });
  f.addEventListener("input", (e) => { if (e.target !== q) refresh(); });
  q.addEventListener("input", () => {
    const s = q.value.trim().toLowerCase();
    f.querySelectorAll("details[data-cat]").forEach((d) => {
      let any = false;
      d.querySelectorAll("[data-code]").forEach((b) => { const hit = !s || b.textContent.toLowerCase().includes(s); b.hidden = !hit; any ||= hit; });
      d.hidden = !any; d.open = !!s && any;
    });
  });
  $("#mecp-gps").onclick = () => {
    if (!navigator.geolocation) return toast("This browser can't share location.", "err");
    navigator.geolocation.getCurrentPosition((p) => {
      f.lat.value = p.coords.latitude.toFixed(5); f.lon.value = p.coords.longitude.toFixed(5); refresh();
    }, (e) => toast(`No location: ${e.message}`, "err"), { enableHighAccuracy: true, timeout: 15000 });
  };
  f.onsubmit = (e) => {
    e.preventDefault();
    const r = build(); if (!r.ok) return toast(r.error, "err");
    mecpStore.set("mecp-call", f.call.value.trim());
    $("#sheet").close();
    clearReply();   // a reply prefix would push MECP/ off the start
    text.value = r.text; text.dispatchEvent(new Event("input")); text.focus();
  };
  refresh();
}

// "+" in the composer: the rarer extras, with words, so a stray tap can't drop your card in.
$("#share-card").onclick = () => menuSheet("Add to this message", [
  ["Insert my contact card", "Lets them save you as a contact", insertCard],
  ["Emergency message (MECP)", "Coded, so any MECP app reads it in its own language", mecpCompose],
  ...(S.route?.[0] === "chan" ? [[signOn ? "Stop signing" : "Sign this message", "Proves it's really you; must fit one packet", () => setSign(!signOn)]] : []),
]);

// Sign toggle: only on channel posts. A signed post proves it's really you and
// must fit one packet (the signature eats ~100 bytes), so it can't be split.
const signBtn = $("#sign-toggle");
let signOn = false;
// The signature rides in a separate packet, so a signed post gets the full
// single-packet text length; it just can't be split across packets.
function setSign(on) {
  signOn = on;
  signBtn.classList.toggle("on", on);
  signBtn.setAttribute("aria-pressed", on ? "true" : "false");
  signBtn.hidden = !on;   // shown only while on, so you can see it and tap it off
  text.dispatchEvent(new Event("input"));   // refresh the counter for the signed budget
}
signBtn.onclick = () => setSign(!signOn);
function showSignToggle() {
  const isChan = S.route?.[0] === "chan";
  signBtn.hidden = !isChan || !signOn;
  if (!isChan) setSign(false);
}

$("#composer").onsubmit = async (e) => {
  e.preventDefault();
  const [kind, peer] = S.route;
  const typed = text.value.trim();
  if (!typed) return;
  const body = withReply(typed);
  const sign = signOn && kind === "chan";
  if (sign && splitMessage(body).length > 1) return toast("Too long to sign — a signed post must fit one message.", "err");
  if (/^MECP\/[0-3]\//.test(body) && splitMessage(body).length > 1) return toast("Too long for MECP — it must fit one message.", "err");
  const btn = e.target.querySelector("button[type=submit]");
  btn.classList.remove("sent"); void btn.offsetWidth; btn.classList.add("sent");
  clearReply();
  text.value = ""; text.dispatchEvent(new Event("input"));
  // Show it in the thread at once; the bridge's copy (over the stream) replaces it.
  const local = { id: `local-${Date.now()}`, local: true, kind, peer, direction: "out", text: body, ts: Date.now(), status: "sending", sender: S.state?.name };
  const dropLocal = () => { const n = S.thread.length; S.thread = S.thread.filter((x) => x !== local); if (S.thread.length !== n) renderThread(); };
  if (S.threadKey === `${kind}:${peer}`) { S.thread.push(local); renderThread(true); }
  requestAnimationFrame(() => (scroller().scrollTop = 1e9));
  try {
    // v2: with a protected key, unlock it (passkey or passphrase) and sign here
    const sig = sign ? await signV2(peer, body) : null;
    if (sign && sig === false) throw new Error("not signed");
    await api("/send", { method: "POST", body: JSON.stringify({ kind, to: peer, text: body, sign: sign && !sig, sig }) });
    setTimeout(dropLocal, 8000);   // the stream missed it: the next refresh has the real one
  }
  catch (err) { dropLocal(); fail(err, "Not sent"); text.value = body; text.dispatchEvent(new Event("input")); }
};

// ---------- is the air clear? ----------
// How long since the radio last heard anyone. Of 100 channel posts (Nov-Dec 2026) a
// repeater picked up 60% sent under 3 s after another packet, 70% at 3-8 s and
// 94% after 8 s of quiet: a packet just heard is about to be relayed by others,
// and a repeater can't hear you while it transmits.
const AIR = { since: 0, live: false, at: [] };   // since: last packet, or when we began listening
const AIR_OK = 3, AIR_CLEAR = 8, AIR_SPAN = 30;  // seconds
function airReset(live) { AIR.live = live; AIR.since = Date.now(); AIR.at = []; drawAir(); }
function airHeard() { AIR.since = Date.now(); AIR.at.push(AIR.since); drawAir(); }
function airState() {
  if (!AIR.live) return { cls: "off", word: "Connecting…", quiet: null };
  if (S.state?.connected === false) return { cls: "off", word: "Radio offline", quiet: null };
  const quiet = (Date.now() - AIR.since) / 1000;
  if (quiet >= AIR_CLEAR) return { cls: "clear", word: "Clear, send now", quiet };
  if (!AIR.at.length) return { cls: "off", word: "Listening…", quiet };
  return quiet >= AIR_OK ? { cls: "ok", word: "Quieter, OK", quiet } : { cls: "busy", word: "Busy, wait", quiet };
}
function drawAir() {
  if (!$("#air") || document.hidden || !["dm", "chan"].includes(S.route?.[0])) return;
  const a = airState(), now = Date.now();
  AIR.at = AIR.at.filter((t) => now - t < AIR_SPAN * 1000);
  $("#air").className = `air ${a.cls}`;
  if ($("#air-word").textContent !== a.word) $("#air-word").textContent = a.word;
  $("#air-quiet").textContent = a.quiet == null ? "" : `quiet ${a.quiet < 60 ? Math.floor(a.quiet) + " s" : Math.floor(a.quiet / 60) + " min"}`;
  $("#air-strip").innerHTML = AIR.at.map((t) => `<i style="right:${((now - t) / (AIR_SPAN * 10)).toFixed(1)}%"></i>`).join("");
}
setInterval(drawAir, 500);
$("#air")?.addEventListener("click", () => showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>Is the air clear?</h3>
  <p>Everyone on the mesh shares one frequency, whatever the channel. Each mark is a packet your radio heard in the last ${AIR_SPAN} seconds; the right-hand edge is now.</p>
  <ul><li><b>Busy, wait</b>: something was heard in the last ${AIR_OK} seconds. Repeaters are probably passing it on, and can't hear you while they do.</li>
  <li><b>Quieter, OK</b>: ${AIR_OK} to ${AIR_CLEAR} seconds of quiet.</li><li><b>Clear, send now</b>: ${AIR_CLEAR} seconds or more. The best time to send.</li></ul>
  <p class="hint">A guide, not a promise. Your radio can't hear everything the repeaters hear, and packets too damaged to read aren't shown. You can always send.</p>`));

// ---------- live stream ----------
let es = null, lastEvent = 0, streamOpened = 0;
function connectStream() {
  try { es?.close(); } catch { /* already closed */ }
  es = new EventSource("/api/stream");
  airReset(false);
  lastEvent = Date.now();
  const on = (name, fn) => es.addEventListener(name, (e) => { lastEvent = Date.now(); fn(e); });
  on("ping", () => {});
  on("hidden", (e) => { const d = JSON.parse(e.data); if (S.route[0] === d.kind && S.route[1] === d.peer) loadHiddenBar(d.kind, d.peer); });
  on("status", (e) => {
    const was = S.state?.connected;
    S.state = { ...S.state, ...JSON.parse(e.data) }; renderConn();
    if (S.state.connected && was === false) airReset(true);   // deaf while it was away: start counting again
    if (S.route[0] === "radio") renderRadio();
    loadConvsSoon();
    if (S.route[0] === "chan") $("#title").textContent = chanName(S.route[1]);
  });
  on("message", (e) => onMessage(JSON.parse(e.data)));
  on("message_update", (e) => onMessage(JSON.parse(e.data), true));
  on("sample", (e) => { if (S.state) S.state.latest = JSON.parse(e.data); renderStrip(); if (S.route[0] === "radio") renderRadio(); });
  on("packet", (e) => { const p = JSON.parse(e.data); airHeard(); setTicker(p); onPacket(p); });
  on("contacts", () => { refreshContacts(true).then(() => { if ($("#convs").offsetParent) renderConvs(); }, () => {}); loadContactsSoon(); });
  on("alert", (e) => { const d = JSON.parse(e.data); toast(`${d.title} — ${d.body}`); if (S.route[0] === "radio") renderBatteryList(); });
  on("channel_found", () => { if (S.route[0] === "chats") loadDiscovered(); });
  on("pending", () => { refreshState().catch(() => {}); loadContactsSoon(); });
  on("cli", (e) => { const d = JSON.parse(e.data); if (S.route[0] === "contact" && S.route[1].startsWith(d.prefix)) logConsole("← " + d.text); });
  es.onerror = () => {
    airReset(false);
    api("/auth/me").then((me) => { if (me.auth && !me.signed_in) showGate(); }, () => {});
    $("#conn").textContent = "Offline"; $("#conn").className = "pill down";
    $("#offline").hidden = false;
    $("#offline").textContent = snapOn() ? "Can't reach the bridge — showing saved messages, reconnecting…" : "Can't reach the bridge — reconnecting…";
  };
  es.onopen = () => { lastEvent = Date.now(); airReset(true); if (streamOpened++) refreshState().catch(() => {}); };   // boot already fetched it the first time
}

// iOS suspends the page in the background and silently kills the stream, so
// reconnect (and reload what's on screen) whenever we come back, and whenever
// nothing - not even the 20 s heartbeat - has arrived for 45 s.
function resync() { connectStream(); refreshView(); }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") resync(); });
window.addEventListener("pageshow", (e) => { if (e.persisted) resync(); });
setInterval(() => { if (document.visibilityState === "visible" && Date.now() - lastEvent > 45000) resync(); }, 10000);

function onMessage(m, update = false) {
  const [kind, peer] = S.route;
  if (kind === "chess" && m.kind === "dm" && m.peer === peer && parseChess(m.text)) { loadChess(); return; }
  if (m.kind === kind && m.peer === peer) {
    // Our own message is back from the bridge: it takes the local bubble's place.
    if (m.direction === "out" && !update) S.thread = S.thread.filter((x) => !x.local || !(x.text === m.text || x.text.startsWith(m.text.slice(0, 24))));
    const i = S.thread.findIndex((x) => x.id === m.id);
    if (i >= 0) S.thread[i] = m; else if (!update) S.thread.push(m);
    markRead(kind, peer);
    renderThread();
  } else loadConvsSoon();
}

function onPacket(p) {
  if (p.hop && p.snr != null) {
    PL.samples.push({ ts: p.ts, hop: p.hop, name: p.heard_from, snr: p.snr, rssi: p.rssi, rep: p.hop_rep !== false });
    if (S.route[0] === "placement") renderPlacementSoon();
  }
  if (S.route[0] === "map" && TR.on) trailPacket(p);
  if (PK.paused || (PK.type && (PK.type === "SIGNED" ? !p.signed : p.ptype !== PK.type))) return;
  const tb = $("#live");
  tb.querySelector(".empty-row")?.remove();
  tb.insertAdjacentHTML("afterbegin", pktRow(p));
  while (tb.children.length > 30) tb.lastElementChild.remove();
}

// ---------- packet inspector ----------
// Every received frame is stored raw for a week; tap one in the live log to see
// its bytes, what each byte means, and (for channels we hold the key to) the text.
const PK = { paused: false, type: "" };
const pktRow = (p) => {
  const hops = p.ptype === "TRACE" ? "trace" : p.path_len ? hopsText(p.path_len) : "direct";
  const path = p.ptype !== "TRACE" ? shortPath(p.path, p.path_len) : "";
  return `<button type="button" class="pkt" data-id="${p.id ?? ""}">
    <span class="pk-top"><span class="m-time">${hhmmss(p.ts)}</span><b>${esc(p.ptype || "?")}</b>${p.signed ? `<span title="signed by ${esc(p.signed)}">✍️</span>` : ""}<span class="pk-what">${esc(p.summary || p.text || "")}</span></span>
    <span class="m-meta">${p.route ? `<span>${esc(p.route)}</span>` : ""}<span>${hops}${path ? ` ${esc(path)}` : ""}</span>${p.snr != null ? `<span class="${snrT(p.snr)}">SNR ${fmtDb(p.snr)}</span>` : ""}${p.rssi != null ? `<span>RSSI ${p.rssi}</span>` : ""}${p.size ? `<span>${p.size} B</span>` : ""}<span>via ${esc(p.heard_from || "direct")}</span></span></button>`;
};

async function loadPackets() {
  let rows;
  try { rows = await api(`/packets?limit=30${PK.type ? "&type=" + PK.type : ""}`); } catch { return; }
  $("#live").innerHTML = rows.length ? rows.map(pktRow).join("")
    : `<p class="empty empty-row">${PK.type === "SIGNED" ? "No signed messages heard in the last week." : PK.type ? "None of these heard yet." : "Waiting for packets…"}</p>`;
}

$("#pkt-type").onclick = (e) => {
  const b = e.target.closest("button"); if (!b) return;
  $("#pkt-type").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
  PK.type = b.dataset.t; loadPackets();
};
$("#pkt-pause").onclick = () => {
  PK.paused = !PK.paused;
  $("#pkt-pause").textContent = PK.paused ? "Resume" : "Pause";
  $("#pkt-pause").setAttribute("aria-pressed", PK.paused);
  if (!PK.paused) loadPackets();   // catch up on what arrived while paused
};
$("#live").onclick = (e) => { const id = e.target.closest(".pkt")?.dataset.id; if (id) openPacket(id); };

function hexDump(hex, fields) {
  const owner = [];
  fields.forEach((f, i) => { for (let b = f.start; b < f.end; b++) owner[b] = i; });
  let out = "";
  for (let b = 0; b < hex.length / 2; b++) {
    const i = owner[b], g = i == null ? "" : fields[i].group;
    out += `<span class="hb g-${g}"${i == null ? "" : ` data-f="${i}"`}>${hex.substr(b * 2, 2)}</span>${b % 16 === 15 ? "<br>" : " "}`;
  }
  return out;
}

const fieldRows = (fields, pre) => fields.map((f, i) => `<tr class="pf g-${f.group}" data-f="${pre}${i}">
  <td>${esc(f.name)}<small>${f.end - f.start} B</small></td><td><code>${esc(f.value.length > 48 ? f.value.slice(0, 48) + "…" : f.value)}</code>${f.note ? `<div class="hint">${esc(f.note)}</div>` : ""}</td></tr>`).join("");

async function openPacket(id) {
  let d;
  try { d = await api(`/packets/${id}`); } catch (err) { return fail(err, "Couldn't load that packet"); }
  const meta = [new Date(d.ts).toLocaleTimeString(), d.snr != null && `SNR ${d.snr} dB`, d.rssi != null && `RSSI ${d.rssi} dBm`, d.size != null && `${d.size} bytes`].filter(Boolean).join(" · ");
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${esc(d.summary)}</h3>
    <p class="hint">${esc(meta)}</p>
    ${d.type ? `<p class="hint">${esc(d.type)}: ${esc(d.type_note)} · ${esc(d.route_note)}</p>` : ""}
    ${d.error ? `<p class="hint-line">Stopped decoding: ${esc(d.error)}</p>` : ""}
    ${d.hex ? `<div class="hexdump" aria-label="Packet bytes">${hexDump(d.hex, d.fields)}</div>
    <p class="pk-key"><span class="g-header">header</span> <span class="g-path">path</span> <span class="g-payload">payload</span></p>` : ""}
    <table class="tbl pk-fields"><tbody>${fieldRows(d.fields, "")}</tbody></table>
    ${d.decrypted ? `<h2 class="sub">Decrypted <small>${esc(d.channel)}</small></h2><table class="tbl pk-fields"><tbody>${fieldRows(d.decrypted, "p")}</tbody></table>` : ""}
    <div class="actions">${d.path || d.pubkey ? `<button class="btn" id="pk-map">Show route on map</button>` : ""}${d.hex ? `<button class="btn" id="pk-copy">Copy hex</button>` : ""}</div>`);
  const pm = $("#pk-map");
  if (pm) pm.onclick = () => {
    S.replay = { ...d, ptype: d.ptype, adv_key: d.pubkey, sender: d.text?.includes(": ") ? d.text.split(": ")[0] : null };
    $("#sheet").close(); location.hash = "#/map";
  };
  const body = $("#sheet-body");
  const light = (f) => {
    body.querySelectorAll(".hl").forEach((x) => x.classList.remove("hl"));
    if (f != null) body.querySelectorAll(`[data-f="${f}"]`).forEach((x) => x.classList.add("hl"));
  };
  body.querySelectorAll("[data-f]").forEach((x) => (x.onclick = () => {
    light(x.classList.contains("hl") ? null : x.dataset.f);
    if (x.classList.contains("hb")) body.querySelector(`tr[data-f="${x.dataset.f}"]`)?.scrollIntoView({ block: "nearest" });
  }));
  const cp = $("#pk-copy");
  if (cp) cp.onclick = async () => {
    try { await navigator.clipboard.writeText(d.hex); toast("Hex copied"); }
    catch { cp.replaceWith(Object.assign(document.createElement("textarea"), { className: "sel-box", readOnly: true, rows: 4, value: d.hex })); }
  };
}

// ---------- status + radio ----------
async function refreshState() {
  S.state = await api("/state"); renderConn(); noteUpdated();
  $("#pend-badge").hidden = !S.state.pending;
}

// First run: a short checklist on Chats until everything that makes the app work
// well is done (or it's hidden). Each open item links to where you fix it.
function renderSetup() {
  const el = $("#setup"), s = S.state;
  if (!el || !s || lsGet("setup-hidden") === "1") { if (el) el.hidden = true; return; }
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const pushOn = "Notification" in window && Notification.permission === "granted";
  const items = [
    [s.connected, "Radio connected", s.connected ? `${esc(s.name || "your radio")} over ${esc(s.link || "the bridge")}` : `Not reachable${s.last_error ? `: ${esc(s.last_error)}` : ""}. Is it powered and in range of the bridge?`, null],
    [!!(s.lat || s.lon), "Your location", s.lat || s.lon ? "set, so the map centres on you" : "lets the map centre on you and pick nearby repeaters", "#/radio/settings"],
    [window.isSecureContext, "Secure connection (HTTPS)", window.isSecureContext ? "notifications and offline use can work" : "needed for notifications and offline use: see “Choosing how to open the app” in the README", null],
    [standalone, "Added to your home screen", standalone ? "opens like an app" : "iPhone: Share → Add to Home Screen (needed there for notifications)", null],
    [pushOn, "Notifications", pushOn ? "on for this device" : "get told about new messages", "#/radio/notify"],
  ];
  const done = items.filter((i) => i[0]).length;
  if (done === items.length) { el.hidden = true; lsSet("setup-hidden", "1"); return; }
  el.hidden = false;
  el.innerHTML = `<div class="setup-head"><b>Getting set up</b><span class="muted">${done} of ${items.length} done</span>
      <button class="btn sm" id="setup-tour" type="button">Guided setup</button>
      <button class="btn sm" id="setup-hide" type="button">Hide</button></div>
    <ol>${items.map(([ok, t, note, href]) => `<li class="${ok ? "ok" : ""}"><span class="tick">${ok ? "✓" : ""}</span>
      <span>${!ok && href ? `<a href="${href}">${t}</a>` : t}<small>${note}</small></span></li>`).join("")}</ol>`;
  $("#setup-hide").onclick = () => { lsSet("setup-hidden", "1"); el.hidden = true; };
  $("#setup-tour").onclick = () => runTour();
}

function renderConn() {
  renderSetup();
  const up = S.state?.connected;
  const ob = $("#offline");
  ob.hidden = !!up || !S.state;
  if (!up && S.state) ob.textContent = `Radio offline for ${ago(S.state.since)} — messages can't be sent.${S.state.last_error ? " " + S.state.last_error.replace(/\.?$/, ".") : ""}`;
  $("#conn").textContent = up ? ({ usb: "USB", wifi: "WiFi" }[S.state.link] || "BLE") : "Offline";
  $("#conn").className = "pill " + (up ? "up" : "down");
  $("#conn").title = up ? `Radio connected for ${ago(S.state.since)}` : S.state?.last_error || "Radio disconnected";
  renderStrip();
}

// The strip along the top: the radio's name, model and firmware, its LoRa preset and
// TX power, battery, noise floor, airtime and the last packet's signal. Some parts only
// fit on a desktop; on a phone the strip scrolls sideways.
function renderStrip() {
  const s = S.state; if (!s) return;
  const L = s.latest || {}, r = s.radio || {}, d = s.device || {};
  const v = L.battery?.level ? L.battery.level / 1000 : null, pct = v ? cellPct(v, battType(s.public_key)) : null;
  const air = L.core?.uptime_secs ? ((L.radio?.tx_air_secs || 0) / L.core.uptime_secs * 100).toFixed(1) : null;
  const err = L.packets?.recv ? Math.round(100 * (L.packets.recv_errors || 0) / L.packets.recv) : null;
  const upd = updateToShow();
  const html = [
    upd ? `<a class="pill warn upd" href="#/radio/about" title="A new version is out">Update v${esc(upd)}</a>` : "",
    `<b>${esc(s.name || "radio")}</b>`,
    d.model ? `<span class="wide-only">${esc(d.model)} · fw ${esc(String(d.ver || "").replace(/-.*/, ""))}</span>` : "",
    r.radio_freq ? `<span>${r.radio_freq} SF${r.radio_sf} BW${r.radio_bw}</span>` : "",
    s.tx_power != null ? `<span class="wide-only">TX ${s.tx_power} dBm</span>` : "",
    v ? `<span title="${esc(BATT_TYPES[battType(s.public_key)])}">${v.toFixed(2)} V <span class="bat${pct < 20 ? " low" : ""}"><i style="width:${pct}%"></i></span> ${pct}%</span>` : "",
    L.radio?.noise_floor != null ? `<span title="noise floor, dBm">noise ${L.radio.noise_floor}</span>` : "",
    air != null ? `<span title="your transmit time since the radio started · duty-cycle limit 10%">air ${air}%</span>` : "",
    err != null ? `<span class="wide-only ${err < 20 ? "q-good-t" : err < 40 ? "q-ok-t" : "q-bad-t"}" title="packets received with errors since the radio started">rx err ${err}%</span>` : "",
    L.radio?.last_snr != null ? `<span class="wide-only">last rx <span class="${snrT(L.radio.last_snr)}">SNR ${fmtDb(L.radio.last_snr)}</span> RSSI ${L.radio.last_rssi}</span>` : "",
  ].filter(Boolean).join("");
  const body = $("#strip-body");
  // The element keeps its animation; only what's inside it changes, so updates don't jump.
  body.innerHTML = `<span class="grp">${html}</span>` + (body.classList.contains("marquee") ? `<span class="grp" aria-hidden="true">${html}</span>` : "");
  fitStrip();
}
// On a screen too narrow for the whole strip it scrolls by on a loop (or, with reduced
// motion, scrolls by hand behind a faded edge). Desktops have the room to show it all.
function fitStrip() {
  const body = $("#strip-body"), view = body.parentElement, grp = body.firstElementChild;
  if (!grp) return;
  const was = body.classList.contains("marquee");
  body.classList.remove("marquee");
  grp.querySelectorAll(".wide-only").forEach((e) => (e.style.display = wide ? "" : "inline"));   // measure with everything showing
  const long = !wide && grp.scrollWidth > view.clientWidth;
  grp.querySelectorAll(".wide-only").forEach((e) => (e.style.display = ""));
  const roll = long && !calmMq.matches;
  body.classList.toggle("marquee", roll);
  view.classList.toggle("long", long && !roll);
  if (roll) {
    if (body.children.length < 2) body.insertAdjacentHTML("beforeend", `<span class="grp" aria-hidden="true">${grp.innerHTML}</span>`);
    body.style.setProperty("--mq-dur", `${Math.round(grp.scrollWidth / 28)}s`);   // about 28 px a second
  } else if (body.children.length > 1) body.lastElementChild.remove();
  if (roll !== was && !roll) body.style.removeProperty("--mq-dur");
}
window.addEventListener("resize", debounce(fitStrip, 200));
calmMq.addEventListener?.("change", fitStrip);

// ---------- live ticker ----------
// The last packet the radio heard, on one line (its bytes are in Live packets). Under the header on the phone's Chats screen; along the bottom on a desktop.
function setTicker(p) {
  S.tick = p;
  const via = p.heard_from && p.heard_from !== "direct" ? `via ${p.heard_from}` : p.path_len === 0 ? "direct" : "";
  const where = [p.path_len ? hopsText(p.path_len) : "", via].filter(Boolean).join(" ");
  $("#tk-line").innerHTML = `<span class="tk-t">${hhmm(p.ts)}</span><b>${esc(p.ptype || "?")}</b>${esc(p.text || "")}`
    + (where ? `<span class="tk-t"> · ${esc(where)}</span>` : "")
    + (p.snr != null ? ` · <span class="${snrT(p.snr)}">SNR ${fmtDb(p.snr)}</span>${p.rssi != null ? ` RSSI ${p.rssi}` : ""}` : "");
  showTicker();
  const t = $("#ticker"); t.classList.remove("blip"); void t.offsetWidth; t.classList.add("blip");
}
function showTicker() { $("#ticker").hidden = !S.tick || !(wide || S.route[0] === "chats"); }
$("#ticker").onclick = () => (location.hash = "#/signal/packets");

function renderRadio() {
  const s = S.state; if (!s) return;
  const slot = $("#radio-batt-type");
  if (slot && s.public_key && !slot.contains(document.activeElement)) {
    slot.innerHTML = battPicker("radio-batt", s.public_key);
    $("#radio-batt").onchange = async (e) => {
      try { await saveBattType("self", s.public_key, e.target.value); renderRadio(); loadStats(); }
      catch (err) { e.target.value = battType(s.public_key); fail(err, "Couldn't save"); }
    };
  }
  const L = s.latest || {}, r = s.radio || {};
  const v = L.battery?.level ? L.battery.level / 1000 : null, bt = battType(s.public_key);
  const air = L.core?.uptime_secs ? (((L.radio?.tx_air_secs || 0) / L.core.uptime_secs) * 100).toFixed(2) + "%" : "–";
  const g = L.radio ? snrGrade(L.radio.last_snr) : null;
  const P = L.packets || {}, pct = v ? cellPct(v, bt) : null;
  const errPct = P.recv ? Math.round(100 * (P.recv_errors || 0) / P.recv) : null;
  const tiles = [
    ["Link", s.connected ? ({ usb: "USB", wifi: "WiFi" }[s.link] || "Bluetooth") : "Offline", s.connected ? `up ${ago(s.since)} · ${s.reconnects ?? 0} reconnects` : (s.last_error || `for ${ago(s.since)}`), s.connected ? "ok" : "bad"],
    ["Battery", pct != null ? `${pct}%` : "–", v ? `${v.toFixed(2)} V · ${BATT_TYPES[bt]}` : "", pct == null ? "" : pct < 20 ? "bad" : pct < 40 ? "warn" : "ok"],
    ["Last signal", L.radio ? `SNR ${fmtDb(L.radio.last_snr)}` : "–", g ? `${g.word} · RSSI ${L.radio.last_rssi}` : "", toneOf(L.radio?.last_snr)],
    ["Noise floor", L.radio ? `${L.radio.noise_floor}` : "–", "dBm · lower is quieter"],
    ["Uptime", L.core?.uptime_secs ? durText(L.core.uptime_secs) : "–", `queue ${L.core?.queue_len ?? 0} · ${L.core?.errors ?? 0} errors`],
    ["Airtime", air, "of uptime · limit 10%"],
    ["Received", P.recv != null ? P.recv.toLocaleString() : "–", P.recv != null ? `flood ${P.flood_rx ?? "–"} · direct ${P.direct_rx ?? "–"}` : ""],
    ["Sent", P.sent != null ? P.sent.toLocaleString() : "–", P.sent != null ? `flood ${P.flood_tx ?? "–"} · direct ${P.direct_tx ?? "–"}` : ""],
    ["RX errors", errPct != null ? `${errPct}%` : "–", P.recv_errors != null ? `${P.recv_errors.toLocaleString()} packets` : "", errPct == null ? "" : errPct < 20 ? "ok" : errPct < 40 ? "warn" : "bad"],
    ["TX power", s.tx_power != null ? `${s.tx_power} dBm` : "–", s.max_tx_power ? `max ${s.max_tx_power}` : ""],
    ["Preset", r.radio_freq ? `${r.radio_freq}` : "–", r.radio_freq ? `SF${r.radio_sf} BW${r.radio_bw} CR${r.radio_cr}` : ""],
    ["Contacts", `${S.contacts.length}`, s.device?.max_contacts ? `of ${s.device.max_contacts}` : ""],
  ];
  $("#kv").innerHTML = tiles.map(ovTile).join("");
  menuValues();
  $("#notify-back").checked = s.notify_back !== false;
  $("#notify-offline").checked = s.notify_offline !== false;
  const on = new Set(s.notify_channels || []);
  $("#chan-notify").innerHTML = Object.entries(s.channels || {}).map(([i, n]) =>
    `<label class="check"><input type="checkbox" data-chan="${i}" ${on.has(i) ? "checked" : ""}> ${esc(n)}</label>`).join("")
    || `<p class="hint">No channels yet.</p>`;
}

$("#chan-notify").addEventListener("change", async () => {
  const channels = [...document.querySelectorAll("[data-chan]:checked")].map((x) => x.dataset.chan);
  try { await api("/push/channels", { method: "POST", body: JSON.stringify({ channels }) }); S.state.notify_channels = channels; toast("Notification channels saved"); }
  catch (err) { fail(err, "Couldn't save"); }
});
const act = (btn, fn, done) => async () => {
  const label = btn.textContent; btn.disabled = true; btn.textContent = "…";
  try { const r = await fn(); toast(done ? done(r) : "Done"); }
  catch (err) { fail(err); }
  finally { btn.disabled = false; btn.textContent = label; }
};
$("#advert").onclick = act($("#advert"), () => api("/advert", { method: "POST" }), () => "Advert sent to nearby nodes");
$("#advert-flood").onclick = act($("#advert-flood"), () => api("/advert?flood=true", { method: "POST" }), () => "Advert flooded across the mesh");
$("#reboot").onclick = async () => {
  if (!await confirmSheet("Reboot the radio?", "The link drops for about 30 seconds, then reconnects by itself.", "Reboot", true)) return;
  try { await api("/reboot", { method: "POST" }); toast("Rebooting — back in about 30 s"); } catch (err) { fail(err, "Couldn't reboot"); }
};

// ---------- push ----------
const b64ToBytes = (b64) => {
  const s = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
$("#notify").onclick = async () => {
  if (!window.isSecureContext) {
    return toast("Notifications need HTTPS. See the README's setup guide: Tailscale is the easy way.", "err");
  }
  if (!("PushManager" in window) || !("serviceWorker" in navigator)) {
    return toast("On iPhone: Share → Add to Home Screen, open MeshCore from there, then tap this again.", "err");
  }
  try {
    if (!S.state?.vapid_public_key) throw new Error("the bridge has no push key configured");
    const perm = await Notification.requestPermission();
    if (perm !== "granted") return toast("Notifications are blocked for this app in your settings.", "err");
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(S.state.vapid_public_key) });
    await api("/push/subscribe", { method: "POST", body: JSON.stringify(sub) });
    $("#notify").textContent = "Notifications on ✓";
    toast("Notifications on");
  } catch (err) { fail(err, "Couldn't enable notifications"); }
};
// On launch: if this device already subscribed, re-send it (iOS can rotate
// subscriptions). Never create one here — that needs the button, otherwise a
// second copy of the app (e.g. a preview) would register a duplicate.
async function syncPush() {
  try {
    if (!("PushManager" in window) || Notification.permission !== "granted") return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    await api("/push/subscribe", { method: "POST", body: JSON.stringify(sub) });
    $("#notify").textContent = "Notifications on ✓";
  } catch { /* leave the button as-is */ }
}

$("#test-push").onclick = async () => {
  try { const r = await api("/push/test", { method: "POST" }); toast(`Test sent to ${r.subs} device${r.subs === 1 ? "" : "s"}`); }
  catch (err) { fail(err, "Couldn't send a test"); }
};

// ---------- stats ----------
$("#range").onclick = (e) => {
  const r = e.target.dataset.r; if (!r) return;
  S.range = r;
  document.querySelectorAll("#range button").forEach((b) => b.classList.toggle("on", b.dataset.r === r));
  loadStats();
};

const charts = {};
function plot(id, data, series, opts = {}) {
  if (!window.uPlot) { need("uplot").then(() => plot(id, data, series, opts), () => {}); return; }
  const el = $(id);
  charts[id]?.destroy();
  const fg = css("--muted"), grid = css("--line");
  const axis = { stroke: fg, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid } };
  charts[id] = new uPlot({
    width: el.clientWidth || 320, height: 180, legend: { show: true, live: false },
    scales: { x: { time: true } }, axes: [axis, { ...axis, size: 44 }],
    series: [{}, ...series], ...opts,
  }, data, el);
}

async function loadStats() {
  const my = nav;
  try { S.stats = await api(`/stats?range=${S.range}`); }
  catch { if (S.route[0] === "signal") $("#health").innerHTML = `<p class="empty">Can't load signal stats — the bridge isn't reachable.</p>`; return; }
  if (my !== nav) return;
  const { samples, packets, neighbours, hops, health, hourly } = S.stats;
  const acc = css("--accent"), link = css("--link"), ok = css("--ok");

  if (S.route[0] === "signal") {
    const vc = { solid: "q-good", good: "q-good", ok: "q-ok", marginal: "q-ok", poor: "q-bad", bad: "q-bad" }[health.verdict] || "q-none";
    const b = health.best;
    const grade = (cls, word) => `<span class="chip ${cls}">${word}</span>`;
    const errG = health.err_pct == null ? "" : health.err_pct < 20 ? grade("q-good", "good") : health.err_pct < 40 ? grade("q-ok", "fair") : grade("q-bad", "bad");
    const airG = (health.tx_pct_last_hour ?? 0) < 5 ? grade("q-good", "good") : (health.tx_pct_last_hour < 10 ? grade("q-ok", "near limit") : grade("q-bad", "over limit"));
    const snrG = b ? grade(qClass(b.snr_avg), qWord(b.snr_avg)) : "";
    $("#health").innerHTML = `<div class="health">
      <div class="verdict ${vc}">${esc({ ok: "fair" }[health.verdict] || health.verdict || "–")}</div>
      <div>Best repeater: <b>${esc(b?.name || "–")}</b> ${b ? `<b>${b.snr_avg} dB</b> ${snrG}` : ""}<br><small>${SNR_SCALE}</small></div>
      <div>Packets lost: <b>${health.err_pct ?? "–"}%</b> ${errG}<br><small>lower is better · under 20% good, 20–40% fair</small></div>
      <div>Noise floor: <b>${health.noise_floor ?? "–"} dBm</b><br><small>compare with your own history (some boards read high)</small></div>
      <div>Your airtime: <b>${health.tx_pct_last_hour ?? 0}%</b> ${airG}<br><small>duty-cycle limit 10%</small></div>
      <div class="hint" style="grid-column:1/-1">Judged on the last hour. Charts below show the selected range.</div></div>`;
    const tsx = (rows) => rows.map((r) => r.ts / 1000);
    plot("#c-trend", [tsx(health.trend), health.trend.map((t) => t.snr)], [{ label: `${b?.name || "repeater"} SNR dB`, stroke: acc, width: 2 }]);
    plot("#c-err", [tsx(hourly), hourly.map((h) => h.err_pct)], [{ label: "lost %", stroke: acc, width: 2, fill: acc + "22" }]);
    plot("#c-air", [tsx(hourly), hourly.map((h) => h.tx_pct), hourly.map(() => 10), hourly.map((h) => h.pkts_per_min)], [
      { label: "your TX %", stroke: link, width: 2 },
      { label: "limit", stroke: acc, width: 1, dash: [4, 4] },
      { label: "mesh pkts/min", stroke: ok, width: 1, scale: "ppm" },
    ], { axes: [{ stroke: css("--muted"), grid: { stroke: css("--line") } }, { stroke: css("--muted"), size: 40 },
      { side: 1, scale: "ppm", stroke: css("--muted"), grid: { show: false }, size: 40 }] });
    const pk = [...packets].reverse();
    plot("#c-pkts", [pk.map((p) => p.ts / 1000), pk.map((p) => p.snr), pk.map((p) => p.rssi)], [
      { label: "SNR dB", stroke: acc, width: 0, points: { show: true, size: 4, fill: acc } },
      { label: "RSSI dBm", stroke: link, width: 0, points: { show: true, size: 4, fill: link }, scale: "rssi" },
    ], { axes: [{ stroke: css("--muted"), grid: { stroke: css("--line") } }, { stroke: css("--muted"), size: 40 },
      { side: 1, scale: "rssi", stroke: css("--muted"), grid: { show: false }, size: 44 }] });
    plot("#c-noise", [samples.map((s) => s.ts / 1000), samples.map((s) => s.radio?.noise_floor ?? null)],
      [{ label: "Noise dBm", stroke: acc, width: 1.5 }]);
    const total = neighbours.reduce((a, n) => a + n.count, 0) || 1, top = Math.max(1, ...neighbours.map((n) => n.count));
    $("#neigh").innerHTML = neighbours.map((n) => `<div class="hr-row">
      <div class="hr-top"><span class="nm">${esc(n.name)}</span><span class="n">${n.count.toLocaleString()} · ${Math.round(100 * n.count / total)}%</span></div>
      <span class="tr"><i style="width:${Math.round(100 * n.count / top)}%"></i></span>
      <div class="row-meta">${n.snr_avg != null ? `<span class="${snrT(n.snr_avg)}">SNR ${fmtDb(n.snr_avg)}</span> · ` : ""}RSSI ${n.rssi_avg ?? "–"} · last ${ago(n.last)}</div></div>`).join("")
      || `<p class="empty">No packets in this range.</p>`;
    renderOverview(S.stats);
    $("#hops").innerHTML = ovHist(hops.map((h) => h.count), hops.map((h) => String(h.hops)));
    const latest = (rows, f) => { for (let i = rows.length - 1; i >= 0; i--) if (f(rows[i]) != null) return f(rows[i]); return null; };
    const trendNow = latest(health.trend, (t) => t.snr);
    $("#now-trend").textContent = trendNow != null ? `now ${fmtDb(trendNow)} dB` : "";
    $("#now-err").textContent = health.err_pct != null ? `now ${health.err_pct}%` : "";
    $("#now-air").textContent = health.tx_pct_last_hour != null ? `now ${health.tx_pct_last_hour}%` : "";
    $("#now-noise").textContent = health.noise_floor != null ? `now ${health.noise_floor} dBm` : "";
    menuValues();
  } else if (S.route[0] === "radio") {
    menuValues();
    plot("#c-bat", [samples.map((s) => s.ts / 1000), samples.map((s) => (s.battery?.level ? cellPct(s.battery.level / 1000, battType(S.state?.public_key)) : null))],
      [{ label: "Battery %", stroke: ok, width: 1.5 }], { scales: { x: { time: true }, y: { range: [0, 100] } } });
  }
}


// ---------- thread info (channel key / delete, contact link) ----------
$("#info").onclick = async () => {
  const [kind, peer] = S.route;
  if (kind === "dm") { const c = S.contacts.find((x) => x.prefix === peer); if (c) location.hash = `#/contact/${c.public_key}`; return; }
  const name = chanName(peer);
  let keyLine = "";
  if (!name.startsWith("#")) {
    try { const s = await api(`/channels/${peer}/secret`); keyLine = `<dl class="kv"><dt>Key</dt><dd><code class="sel">${esc(s.secret)}</code></dd></dl>`; } catch { /* offline */ }
  }
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${esc(name)}</h3>
    <p class="hint">${name.startsWith("#") ? "Public hashtag channel — anyone who adds the same name can read and post." : name === "Public" ? "The default public channel everyone shares." : "Private channel — only people with its key can read it."}</p>
    ${keyLine}<p class="hint">Radio slot ${esc(peer)}</p>
    <div class="actions"><button type="button" class="btn danger" id="chan-del">Remove channel</button></div>`);
  $("#chan-del").onclick = async () => {
    if (!await confirmSheet(`Remove ${name}?`, "It's removed from your radio. You can add it again later.", "Remove", true)) return;
    try { await api(`/channels/${peer}`, { method: "DELETE" }); await refreshState(); toast(`${name} removed`); location.hash = "#/chats"; }
    catch (err) { fail(err, "Couldn't remove"); }
  };
};

// Inline form instead of prompt(): iOS blocks window.prompt() in an installed PWA.
const addForm = $("#add-chan-form");
const isPrivate = (name) => !name.startsWith("#") && name.trim().toLowerCase() !== "public" && name.trim() !== "";
function syncAddKey() {
  const name = addForm.name.value.trim();
  $("#add-chan-key").hidden = !isPrivate(name);
}
$("#add-chan").onclick = () => {
  addForm.hidden = !addForm.hidden;
  $("#add-chan").setAttribute("aria-expanded", String(!addForm.hidden));
  if (!addForm.hidden) { addForm.reset(); syncAddKey(); addForm.name.focus(); }
};
$("#add-chan-cancel").onclick = () => { addForm.hidden = true; $("#add-chan").setAttribute("aria-expanded", "false"); };
addForm.name.addEventListener("input", syncAddKey);
addForm.onsubmit = async (e) => {
  e.preventDefault();
  let name = addForm.name.value.trim();
  let secret = isPrivate(name) ? (addForm.secret.value.trim() || null) : null;
  // Accept a pasted meshcore://channel/add?name=..&secret=.. link in the name box.
  const uri = name.match(/^meshcore:\/\/channel\/add\?(.+)$/i);
  if (uri) {
    const q = new URLSearchParams(uri[1]);
    name = (q.get("name") || "").trim();
    secret = q.get("secret") || null;
  }
  if (!name) return;
  try {
    const r = await api("/channels", { method: "POST", body: JSON.stringify({ name, secret }) });
    addForm.hidden = true;
    await refreshState();
    toast(`Joined ${r.name || name}`);
    location.hash = `#/chan/${r.idx}`;   // its key is shown in the channel's details
  } catch (err) { fail(err, "Couldn't add channel"); }
};

// ---------- contacts ----------
let ctype = "", cquery = "";
$("#ctype").onclick = (e) => {
  if (e.target.dataset.t === undefined) return;
  ctype = e.target.dataset.t;
  document.querySelectorAll("#ctype button").forEach((b) => b.classList.toggle("on", b.dataset.t === ctype));
  renderContactList();
};
$("#contact-search").addEventListener("input", debounce(() => {
  cquery = $("#contact-search").value.trim().toLowerCase(); renderContactList();
}, 120));

// The data line under a contact: when and how it was last heard, its signal and hops over
// the last day (from /nearby), its route for messages, and what it advertises.
function contactMeta(c) {
  const n = S.nearBy?.get(c.public_key), p = presence(c), bits = [];
  if (p) bits.push(esc(p.text) + (p.how ? ` · ${esc(p.how)}` : ""));
  else if (c.last_advert) bits.push(`advert ${ago(c.last_advert * 1000)} ago`);
  if (n?.snr != null) bits.push(`<span class="${snrT(n.snr)}">SNR ${fmtDb(n.snr)}</span>`);
  if (c.type === 1 || c.type === 3) bits.push(routeText(c) + (c.route?.length ? ` via ${esc(shortVia(c.route.join(" → ")))}` : ""));
  else if (n) bits.push(hopsText(n.path_len) + (n.last_hop && n.last_hop !== "direct" ? ` via ${esc(n.last_hop)}` : ""));
  if (n?.count) bits.push(`×${n.count}`);
  if (c.hash_size === 2) bits.push("2-byte");
  if (c.lat || c.lon) bits.push("📍");
  return bits.join(" · ");
}
// Filter (type / ★ favourites) + search by name or key, over the contacts we already have.
function renderContactList() {
  const q = cquery;
  const list = S.contacts.filter((c) => (!ctype || (ctype === "fav" ? c.favourite : String(c.type) === ctype))
      && (!q || c.name.toLowerCase().includes(q) || c.public_key.startsWith(q)))
    .sort((a, b) => (b.favourite - a.favourite) || (b.last_advert || 0) - (a.last_advert || 0) || a.name.localeCompare(b.name));
  $("#contact-list").innerHTML = list.map((c) => `<a href="#/contact/${c.public_key}"${S.route[0] === "contact" && S.route[1] === c.public_key ? ` aria-current="true"` : ""}>
    ${c.favourite ? `<span class="badge fav">★${presenceDot(c)}</span>` : av(c.name, c.type, presenceDot(c))}
    <span class="meta"><div class="name">${esc(c.name)} <span class="tag">${TYPES[c.type] || c.type}</span></div>
    <div class="row-meta">${contactMeta(c)}</div></span>
    <span class="when">${presence(c) ? ago(c.heard[0] * 1000) : c.last_advert ? ago(c.last_advert * 1000) : ""}</span></a>`).join("")
    || `<p class="empty">${q ? `No contacts match "${esc(q)}".`
      : ctype === "fav" ? "No favourites yet. Open a contact and tap ☆ Favourite to keep it here (favourites are never auto-removed)."
      : ctype ? "None of this type." : "No contacts yet. People you hear appear under Nearby."}</p>`;
}

let nearbyHours = 1;
$("#nearby-range").onclick = (e) => {
  const h = e.target.dataset.h; if (!h) return;
  nearbyHours = +h;
  document.querySelectorAll("#nearby-range button").forEach((x) => x.classList.toggle("on", x.dataset.h === h));
  loadContacts();
};

const CONTACT_PATHS = ["/contacts", "/pending", "/nearby?hours=24", "/delivery", "/trust"];
let contactsShown = false;
async function loadContacts() {
  const my = nav;
  const fresh = Promise.all(CONTACT_PATHS.map((p) => api(p)));
  if (!contactsShown) {   // first visit: the saved copy while the bridge answers
    const saved = await Promise.all(CONTACT_PATHS.map(peek));
    if (saved.every(Boolean) && !contactsShown && my === nav) renderContacts(saved);
  }
  let d;
  try { d = await fresh; }
  catch {
    if (!contactsShown) $("#contact-list").innerHTML = `<p class="empty">Can't reach the bridge right now.</p>`;
    return;
  }
  contactsAt = Date.now();
  renderContacts(d);
}
function renderContacts([contacts, pending, near, deliv, ver]) {
  contactsShown = true;
  S.contacts = contacts;
  S.nearBy = new Map(near.map((n) => [n.pubkey, n]));
  const max = S.state?.device?.max_contacts;
  $("#contact-count").textContent = `${contacts.length}${max ? " / " + max : ""}`;
  const cnt = { "": contacts.length, fav: contacts.filter((c) => c.favourite).length };
  for (const c of contacts) cnt[c.type] = (cnt[c.type] || 0) + 1;
  document.querySelectorAll("#ctype button").forEach((b) => {
    b.dataset.label ??= b.textContent;
    b.innerHTML = `${esc(b.dataset.label)} <small>${cnt[b.dataset.t] || 0}</small>`;
  });
  renderContactList();

  // Nodes you hear that aren't contacts (contacts carry the same data on their own rows),
  // then adverts the radio holds for you to add, in one list.
  const since = Date.now() - nearbyHours * 3600e3;
  const heardNot = near.filter((n) => !n.is_contact && n.last_ts >= since);
  const listed = new Set(heardNot.map((n) => n.pubkey));
  const advertOnly = pending.filter((p) => !listed.has(p.public_key));
  $("#nearby").innerHTML = [
    ...heardNot.map((n) => `<label>
    ${av(n.name || n.pubkey, n.type)}
    <span class="meta"><div class="name">${esc(n.name || n.pubkey.slice(0, 8))} <span class="tag">${TYPES[n.type] || ""}</span> ${callChip(n.name)}</div>
    <div class="row-meta">${n.snr != null ? `<span class="${snrT(n.snr)}">SNR ${fmtDb(n.snr)}</span> · ` : ""}${hopsText(n.path_len)}${n.last_hop && n.last_hop !== "direct" ? " via " + esc(n.last_hop) : ""} · ×${n.count}${n.hash_size === 2 ? " · 2-byte" : ""}${n.lat ? " · 📍" : ""}</div></span>
    <span class="when">${ago(n.last_ts)} <button class="btn sm" data-addkey="${n.pubkey}">Add</button></span></label>`),
    ...advertOnly.map((p) => `<label>${av(p.name, p.type)}
    <span class="meta"><div class="name">${esc(p.name)} <span class="tag">${TYPES[p.type] || ""}</span></div><div class="row-meta">advert waiting to be added${p.lat ? " · 📍" : ""}</div></span>
    <span class="when"><button class="btn sm primary" data-addkey="${p.public_key}">Add</button></span></label>`),
  ].join("") || `<p class="empty">Nothing new heard in the last ${nearbyHours === 1 ? "hour" : nearbyHours + " hours"}. Nodes advertise every few hours.</p>`;
  $("#nearby-note").textContent = heardNot.length + advertOnly.length ? `${heardNot.length + advertOnly.length}` : "";

  $("#verified-list").innerHTML = ver.map((v) => `<label><span class="badge ok">${v.pinned_key ? "🔏" : "✓"}</span>
    <span class="meta"><div class="name">${esc(v.sender)}</div><div class="last">${v.pinned_key
      ? "pinned key " + esc(v.pinned_key.slice(0, 12)) + "…"
      : "sends via " + v.origins.map((o) => esc(o.name)).join(", ")}</div></span>
    <button class="btn sm" data-forget="${esc(v.sender)}">Remove</button></label>`).join("")
    || `<p class="hint">None yet. Open a signed channel message and pin the sender's key, or tap "✓ This is really …" on an unsigned one.</p>`;
  $("#delivery tbody").innerHTML = deliv.map((d) => `<tr><td>${esc(d.name)}</td><td>${d.sent}</td><td>${d.delivered || 0}</td>
    <td>${d.failed || 0}${d.failed_but_repeated ? ` <small>(${d.failed_but_repeated} reached mesh)</small>` : ""}</td>
    <td>${d.avg_rtt_ms ? (d.avg_rtt_ms / 1000).toFixed(1) + "s" : "–"}</td></tr>`).join("")
    || `<tr><td colspan="5" class="empty">No direct messages sent yet.</td></tr>`;
}
const loadContactsSoon = debounce(() => { if (S.route[0] === "contacts" || (isSplit() && S.route[0] === "contact")) loadContacts(); }, 500);

$("#verified-list").addEventListener("click", async (e) => {
  const s = e.target.dataset.forget; if (!s) return;
  e.preventDefault();
  if (!await confirmSheet(`Stop verifying ${s}?`, "Their name won't be checked against where they send from any more.", "Stop verifying")) return;
  try { await api("/trust/forget", { method: "POST", body: JSON.stringify({ sender: s }) }); loadContacts(); }
  catch (err) { fail(err, "Couldn't remove"); }
});

$("#nearby").addEventListener("click", async (e) => {
  const key = e.target.dataset.addkey; if (!key) return;
  e.preventDefault();
  try { await api(`/pending/${key}`, { method: "POST" }); toast("Added to contacts"); loadContacts(); refreshState().catch(() => {}); }
  catch { toast("Can't add yet — wait for its next advert, or add it from a meshcore:// link.", "err"); }
});

$("#import").onsubmit = async (e) => {
  e.preventDefault();
  const uri = $("#uri").value.trim(); if (!uri) return;
  if (await handleMeshUri(uri)) $("#uri").value = "";
};

async function shareUri(uri, title) {
  if (navigator.share) { try { await navigator.share({ title, text: uri }); return; } catch { /* cancelled */ } }
  try { await navigator.clipboard.writeText(uri); toast("Link copied"); }
  catch {   // no clipboard (e.g. plain http): show it to copy by hand — prompt() is blocked in home-screen apps
    showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${esc(title)}</h3><p class="hint">Copy this link and send it to whoever should add you:</p>
      <textarea class="sel-box" readonly rows="4">${esc(uri)}</textarea>`);
    $("#sheet .sel-box").select();
  }
}
$("#my-uri-top").onclick = () => $("#my-uri").click();
$("#add-share").onclick = () => menuSheet("Add or share a contact", [
  ["Scan a QR code", "Add someone from their screen", () => $("#scan-qr").click()],
  ["Show my QR code", "Let someone add you", () => $("#my-qr").click()],
  ["Share my link", "Copy a meshcore:// link to send", () => $("#my-uri").click()],
]);
$("#my-uri").onclick = async () => {
  try { const r = await api("/self/uri"); shareUri(r.uri, "My MeshCore contact"); } catch (err) { fail(err, "Couldn't get your contact link"); }
};

// ---------- QR codes: show yours, scan theirs ----------
const scripts = {};
const loadScript = (src) => scripts[src] ||= new Promise((ok, bad) => {
  const s = document.createElement("script"); s.src = src; s.onload = ok;
  s.onerror = () => { delete scripts[src]; bad(new Error("couldn't load " + src)); };
  document.head.appendChild(s);
});
// Libraries only some screens use load the first time one opens (the service
// worker already holds them, so that's a parse, not a download), keeping the
// app's own start-up small.
const VENDOR = { leaflet: "vendor/leaflet.js", uplot: "vendor/uPlot.iife.min.js", chess: "vendor/chess.min.js" };
const need = (lib) => loadScript(VENDOR[lib]);
window.MCLoadScript = loadScript;   // signing.js loads Argon2 the same way

async function showQr(title, uri, sub = "") {
  await loadScript("vendor/qrcode.js");
  const q = qrcode(0, "M"); q.addData(uri); q.make();
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${esc(title)}</h3>
    ${sub ? `<p class="hint">${esc(sub)}</p>` : ""}
    <div class="qr-box">${q.createSvgTag({ cellSize: 6, margin: 3, scalable: true })}</div>
    <div class="actions"><button type="button" class="btn primary" id="qr-share">Share link</button></div>`);
  $("#qr-share").onclick = () => shareUri(uri, title);
}

// Advert-format contact link (meshcore://<hex>): pull out the name + type for the confirm text.
function decodeAdvertUri(hex) {
  try {
    const b = Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
    let o = 2 + (b[1] & 0x3f);                  // header, path length, path
    const key = [...b.slice(o, o + 32)].map((x) => x.toString(16).padStart(2, "0")).join("");
    o += 32 + 4 + 64;                           // pubkey, timestamp, signature
    const flags = b[o++];
    if (flags & 0x10) o += 8; if (flags & 0x20) o += 2; if (flags & 0x40) o += 2;
    const name = flags & 0x80 ? new TextDecoder().decode(b.slice(o)).replace(/\0.*$/, "") : "";
    return { key, name, type: flags & 0x0f };
  } catch { return null; }
}

// One handler for every meshcore:// link, typed, pasted or scanned.
async function handleMeshUri(raw) {
  const uri = raw.trim();
  const m = uri.match(/^meshcore:\/\/(contact|channel)\/add\?(.+)$/i);
  try {
    if (m && m[1].toLowerCase() === "channel") {
      const q = new URLSearchParams(m[2]), name = (q.get("name") || "").trim();
      if (!name) throw new Error("the link has no channel name");
      if (!await confirmSheet(`Join ${name}?`, "It's added to your radio's channels.", "Join")) return false;
      const r = await api("/channels", { method: "POST", body: JSON.stringify({ name, secret: q.get("secret") || null }) });
      await refreshState(); toast(`Joined ${r.name || name}`); location.hash = `#/chan/${r.idx}`;
      return true;
    }
    if (m) {
      const q = new URLSearchParams(m[2]);
      const card = { public_key: (q.get("public_key") || "").toLowerCase(), type: +(q.get("type") || 1), name: q.get("name") || "" };
      if (!/^[0-9a-f]{64}$/.test(card.public_key)) throw new Error("the link has no valid public key");
      if (!await confirmSheet(`Add ${card.name || "this contact"}?`, `${TYPES[card.type] || "contact"} · ${card.public_key.slice(0, 8)}…`, "Add")) return false;
      await api("/contacts/card", { method: "POST", body: JSON.stringify({ ...card, name: card.name || card.public_key.slice(0, 8) }) });
    } else {
      const hex = uri.replace(/^meshcore:\/\//i, "").split("?")[0];
      if (!/^([0-9a-f]{2})+$/i.test(hex)) throw new Error("that isn't a MeshCore contact or channel link");
      const info = decodeAdvertUri(hex);
      if (info?.key && info.key === S.state?.public_key) throw new Error("that's your own contact");
      if (!await confirmSheet(`Add ${info?.name || "this contact"}?`, info ? `${TYPES[info.type] || "contact"} · ${info.key.slice(0, 8)}…` : "", "Add")) return false;
      await api("/contacts/import", { method: "POST", body: JSON.stringify({ uri }) });
    }
    toast("Contact added"); S.contacts = await api("/contacts").catch(() => S.contacts);
    if (S.route[0] === "contacts") loadContacts();
    return true;
  } catch (err) { fail(err, "Couldn't add"); return false; }
}

async function scanQr() {
  if (!navigator.mediaDevices?.getUserMedia) return toast("This browser can't use the camera", "err");
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>Scan a MeshCore QR code</h3>
    <div class="scan-box"><video id="scan-video" playsinline muted></video><div class="scan-frame" aria-hidden="true"></div></div>
    <p class="hint" id="scan-note">Point the camera at a contact or channel QR code.</p>`);
  const video = $("#scan-video"), sheet = $("#sheet");
  let stream, stopped = false;
  const stop = () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); };
  sheet.addEventListener("close", stop, { once: true });
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  } catch (err) {
    $("#scan-note").textContent = err.name === "NotAllowedError"
      ? "Camera access was blocked. Allow it for this site in your browser settings, then try again."
      : `Can't open the camera (${err.message}).`;
    return;
  }
  if (stopped) return stop();
  video.srcObject = stream; await video.play().catch(() => {});
  let detect;
  if ("BarcodeDetector" in window && (await BarcodeDetector.getSupportedFormats?.() || []).includes("qr_code")) {
    const bd = new BarcodeDetector({ formats: ["qr_code"] });
    detect = async () => (await bd.detect(video))[0]?.rawValue;
  } else {
    await loadScript("vendor/jsQR.js");
    const cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently: true });
    detect = async () => {
      const w = video.videoWidth, h = video.videoHeight; if (!w) return null;
      const k = Math.min(1, 640 / Math.max(w, h)); cv.width = w * k; cv.height = h * k;
      cx.drawImage(video, 0, 0, cv.width, cv.height);
      return jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, { inversionAttempts: "dontInvert" })?.data;
    };
  }
  let lastBad = "";
  while (!stopped) {
    const val = await detect().catch(() => null);
    if (val && /^meshcore:\/\//i.test(val)) {
      stop(); sheet.close();
      if (navigator.vibrate) { try { navigator.vibrate(60); } catch { /* unsupported */ } }
      handleMeshUri(val);
      return;
    }
    if (val && val !== lastBad) { lastBad = val; $("#scan-note").textContent = "That QR code isn't a MeshCore contact or channel."; }
    await new Promise((r) => setTimeout(r, 150));
  }
}

$("#scan-qr").onclick = () => scanQr();
$("#my-qr").onclick = async () => {
  try { const r = await api("/self/uri"); showQr(S.state?.name || "My contact", r.uri, "Let someone scan this to add you."); }
  catch (err) { fail(err, "Couldn't get your contact"); }
};

// ---------- amateur callsigns in node names ----------
// UK callsigns only: G/M (+ regional letter), 2 + letter (Intermediate), GB (special event).
const CALL_RE = /(?<![A-Z0-9])((?:G[DIJMUW]?|M[DIJMUW]?|2[DEIJMUW]|GB)[0-9][A-Z]{2,4})(?![A-Z0-9])/;
const callsignOf = (name) => (String(name || "").toUpperCase().match(CALL_RE) || [])[1] || null;
const REGION = { "": "England", E: "England", W: "Wales", M: "Scotland", I: "Northern Ireland", D: "Isle of Man", J: "Jersey", U: "Guernsey" };
// When each UK callsign series was issued (g3lrs.org.uk). [from, to|null, licence class today]
const PRE_WAR = [1920, 1939, "Full"];
const ERA = {
  G2: PRE_WAR, G3: [1946, 1971, "Full"], G4: [1971, 1985, "Full"], G5: [1966, 1981, "Full"],
  G6: [1981, 1983, "Full"], G8: [1964, 1981, "Full"], G1: [1983, 1988, "Full"], G0: [1986, 1996, "Full"],
  G7: [1989, 1996, "Full"], M0: [1996, null, "Full"], M1: [1996, 2003, "Full"], M5: [1999, 2001, "Full"],
  M3: [2002, 2008, "Foundation"], M6: [2008, 2018, "Foundation"], M7: [2018, null, "Foundation"],
  M8: [2025, null, "Intermediate"], M9: [2025, null, "Intermediate"],
  20: [1991, 2025, "Intermediate"], 21: [1991, 2001, "Intermediate"],
};
function callsignInfo(call) {
  const m = call.match(/^(GB|[GM2])([A-Z]?)([0-9])([A-Z]+)$/);
  if (!m) return { call };
  const [, p, r, d, suf] = m;
  if (p === "GB") return { call, kind: "Special event or club station" };
  const base = p === "2" ? `2${d}` : p + d;
  let era = ERA[base];
  if (p === "G" && "234568".includes(d) && suf.length === 2) era = PRE_WAR;   // two-letter pre-war calls
  const since = !era ? null : era[1] == null ? `${era[0]} or later` : `~${era[0]}–${era[1]}`;
  return { call, region: REGION[r] || "England", cls: era?.[2] || null, since };
}
const callChip = (name) => { const c = callsignOf(name); return c ? `<button type="button" class="chip callsign" data-call="${c}" aria-label="Callsign ${c} profile">📻 ${c}</button>` : ""; };

async function showCallsign(call) {
  const i = callsignInfo(call);
  const facts = {
    "Ham since": i.since ? `${i.since}<small class="muted"> · from when this callsign series was issued</small>` : null,
    Licence: i.cls ? `${i.cls}` : i.kind || null,
    Region: i.region || null,
  };
  const kv = (o) => Object.entries(o).filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("");
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>📻 ${esc(call)}</h3>
    <dl class="kv">${kv(facts)}</dl>
    <div id="cs-qrz" class="cs-card"><p class="hint">Looking up QRZ…</p></div>
    <div class="actions"><a class="btn primary" href="https://www.qrz.com/db/${encodeURIComponent(call)}" target="_blank" rel="noopener">Open on QRZ.com</a></div>`);
  let r;
  try { r = await api(`/callsign/${encodeURIComponent(call)}`); }
  catch { r = { error: "the bridge isn't reachable" }; }
  const el = $("#cs-qrz");
  if (!el || !$("#sheet").open) return;            // sheet closed or replaced meanwhile
  const p = r.profile;
  if (p) {
    const name = [p.fname, p.name].filter(Boolean).join(" ");
    el.innerHTML = `${p.image ? `<img class="cs-photo" src="${esc(p.image)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : ""}
      <dl class="kv">${kv({ Name: esc(name || p.nickname || ""), Town: esc([p.addr2, p.state].filter(Boolean).join(", ")),
        Country: esc(p.country || ""), Grid: esc(p.grid || ""), "Licensed (QRZ)": esc(p.efdate || "") })}</dl>`;
  } else if (r.error) el.innerHTML = `<p class="hint">Couldn't look up QRZ: ${esc(r.error)}</p>`;
  else if (r.configured === false) el.innerHTML = `<p class="hint">Add a QRZ.com login to the bridge (<code>QRZ_USERNAME</code> / <code>QRZ_PASSWORD</code>) to see names here.</p>`;
  else el.innerHTML = `<p class="hint">No QRZ profile for ${esc(call)}.</p>`;
}
document.addEventListener("click", (e) => {
  const k = e.target.closest("[data-copy]"); if (!k) return;
  navigator.clipboard?.writeText(k.dataset.copy).then(() => toast("Key copied"), () => toast(k.dataset.copy));
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-call]"); if (!b) return;
  e.preventDefault(); e.stopPropagation();
  showCallsign(b.dataset.call);
}, true);

// ---------- one contact ----------
function logConsole(line) { const c = $("#console"); c.textContent += line + "\n"; c.scrollTop = 1e9; }
// Diagnostic results as a small card: a title, then label/value rows (or a line of text).
function showOut(title, body, tone = "") {
  const o = $("#c-out"); o.hidden = false; o.className = "result " + tone;
  const rows = typeof body === "string" ? `<p>${esc(body)}</p>`
    : `<div class="ov-tiles">${Object.entries(body).map(([k, v]) => `<div class="ov-tile"><div class="k">${esc(k)}</div><div class="v">${typeof v === "object" ? esc(JSON.stringify(v)) : v}</div></div>`).join("")}</div>`;
  o.innerHTML = `<div class="result-title">${esc(title)}</div>${rows}`;
  o.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// Single-cell resting voltage -> % per chemistry — non-linear, load-dependent,
// a ballpark. Same tables as the bridge (watch.py CURVES). Radios only report
// volts, so the type is set per device; cells in parallel read as one.
const CURVES = {
  liion: [[3.00, 0], [3.30, 3], [3.45, 10], [3.57, 20], [3.63, 30], [3.68, 40], [3.73, 50],
    [3.80, 60], [3.87, 70], [3.95, 80], [4.05, 90], [4.18, 100]],
  lipo: [[3.27, 0], [3.61, 5], [3.69, 10], [3.73, 20], [3.75, 25], [3.77, 30],
    [3.79, 40], [3.82, 50], [3.87, 60], [3.92, 70], [3.98, 80], [4.06, 90], [4.20, 100]],
  lifepo4: [[2.50, 0], [2.90, 5], [3.00, 10], [3.20, 20], [3.22, 30], [3.25, 40], [3.26, 50],
    [3.28, 60], [3.30, 70], [3.32, 80], [3.33, 90], [3.40, 100]],
};
const BATT_TYPES = { liion: "18650 / Li-ion", lipo: "LiPo pouch", lifepo4: "LiFePO4" };
const battType = (pk) => S.state?.battery_types?.[pk] || "liion";
function cellPct(v, type = "liion") {
  const t = CURVES[type] || CURVES.liion;
  if (v <= t[0][0]) return 0;
  if (v >= t[t.length - 1][0]) return 100;
  for (let i = 1; i < t.length; i++) {
    if (v < t[i][0]) {
      const [v0, p0] = t[i - 1], [v1, p1] = t[i];
      return Math.round(p0 + (p1 - p0) * (v - v0) / (v1 - v0));
    }
  }
  return 100;
}
// A "Battery type" picker for one device (a contact's public key, or your radio's).
const battPicker = (id, pk) => `<label class="batt-type">Battery type <select id="${id}">${Object.entries(BATT_TYPES)
  .map(([k, l]) => `<option value="${k}"${battType(pk) === k ? " selected" : ""}>${l}</option>`).join("")}</select></label>`;
async function saveBattType(key, pk, type) {
  await api(`/battery-type/${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify({ type }) });
  if (S.state) S.state.battery_types = { ...(S.state.battery_types || {}), [pk]: type };
  toast(`Battery type: ${BATT_TYPES[type]}`);
}

function fmtTelemetry(t, type) {
  if (!Array.isArray(t) || !t.length) return "No telemetry reported.";
  const out = {};
  for (const e of t) {
    const k = e.type === "voltage" ? "Battery" : e.type === "temperature" ? "Temperature"
      : e.type[0].toUpperCase() + e.type.slice(1) + (e.channel > 1 ? ` (${e.channel})` : "");
    out[k] = e.type === "voltage" ? `${e.value < 4.35 ? `~${cellPct(e.value, type)}% · ` : ""}${e.value} V`
      : e.type === "temperature" ? `${e.value} °C` : esc(e.value);
  }
  return out;
}

// Repeater/room status: the raw counters, translated into what helps delivery debugging.
function fmtStatus(r, type) {
  const v = r.bat ? r.bat / 1000 : null, up = r.uptime || 0;
  const pctOf = (x) => up ? ` (${((x / up) * 100).toFixed(1)}%)` : "";
  const dur = (s) => s >= 86400 ? `${(s / 86400).toFixed(1)} days` : `${(s / 3600).toFixed(1)} h`;
  const out = {
    Battery: v ? `${cellPct(v, type)}% · ${v.toFixed(2)} V · ${BATT_TYPES[type] || BATT_TYPES.liion}` : null,
    Uptime: up ? dur(up) : null,
    "Hears you at": r.last_snr != null ? `<span class="chip ${snrGrade(r.last_snr).cls}">${r.last_snr} dB</span> <small>last packet it received</small>` : null,
    "Noise floor": r.noise_floor != null ? `${r.noise_floor} dBm` : null,
    "Waiting to send": r.tx_queue_len != null ? `${r.tx_queue_len} packet${r.tx_queue_len === 1 ? "" : "s"}` : null,
    "Dropped (queue full)": r.full_evts != null ? `${r.full_evts}${r.full_evts ? " <small>— it's been too busy to forward everything</small>" : ""}` : null,
    Relayed: r.sent_flood != null ? `${r.sent_flood} flood · ${r.sent_direct} direct` : null,
    Received: r.recv_flood != null ? `${r.recv_flood} flood · ${r.recv_direct} direct` : null,
    "Duplicates ignored": r.flood_dups != null ? `${r.flood_dups} flood · ${r.direct_dups} direct` : null,
    "Corrupt packets": r.recv_errors != null ? String(r.recv_errors) : null,
    "Transmit airtime": r.airtime != null ? `${dur(r.airtime)}${pctOf(r.airtime)}` : null,
    "Receive airtime": r.rx_airtime ? `${dur(r.rx_airtime)}${pctOf(r.rx_airtime)}` : null,
  };
  return Object.fromEntries(Object.entries(out).filter(([, x]) => x != null));
}

// ---------- repeater battery watch ----------
const bwTone = (r) => !r || r.pct == null ? "" : r.pct < 20 ? "bad" : r.pct < 40 ? "warn" : "ok";
function bwCard(w, withLink = false) {
  const r = w.reading;
  const when = r ? (r.error ? `last check ${ago(r.ts)} failed: ${r.error}${r.good_ts ? ` · showing reading from ${ago(r.good_ts)}` : ""}` : `checked ${ago(r.ts)}`) : "first check within a few minutes";
  return `<div class="bw-card ${bwTone(r)}">
    <div class="bw-top"><span class="name">${withLink ? `<a href="#/contact/${esc(w.public_key)}">${esc(w.name)}</a>` : "Battery watch"}</span>
      <span class="bw-pct">${r?.pct != null ? `${r.pct}%` : "–"}</span></div>
    <div class="row-meta">${r?.v ? `${r.v.toFixed(2)} V · ` : ""}${BATT_TYPES[w.battery_type] || BATT_TYPES.liion} · alert below ${w.below}%${w.has_password ? "" : " · no login"}</div>
    <div class="row-meta">${esc(when)}</div>
  </div>`;
}

async function renderBatteryWatch(c) {
  const el = $("#c-bw"), my = nav;
  if (![2, 3, 4].includes(c.type)) { el.innerHTML = ""; return; }
  const picker = () => {
    el.insertAdjacentHTML("afterbegin", battPicker("c-batt", c.public_key));
    $("#c-batt").onchange = async (e) => {
      try { await saveBattType(c.prefix, c.public_key, e.target.value); if (my === nav) renderBatteryWatch(c); }
      catch (err) { e.target.value = battType(c.public_key); fail(err, "Couldn't save"); }
    };
  };
  if (c.type === 4) { el.innerHTML = ""; picker(); return; }   // sensors: no status login to watch
  let list;
  try { list = await api("/battery-watch"); } catch { el.innerHTML = ""; return; }
  if (my !== nav) return;
  const w = list.find((x) => x.public_key === c.public_key);
  if (w) {
    el.innerHTML = `${bwCard(w)}<div class="row-actions btn-row"><button class="btn sm" id="bw-check">Check now</button><button class="btn sm" id="bw-off">Stop watching</button></div>`;
    picker();
    $("#bw-check").onclick = act($("#bw-check"), async () => {
      const r = await apiOTA(`/battery-watch/${c.prefix}/check`, { method: "POST" }, 1);
      if (my === nav) renderBatteryWatch(c);
      if (r.error) throw new Error(r.error);
      return r;
    }, (r) => `${c.name}: ${r.pct}% (${r.v.toFixed(2)} V)`);
    $("#bw-off").onclick = act($("#bw-off"), async () => {
      await api(`/battery-watch/${c.prefix}`, { method: "POST", body: JSON.stringify({ on: false }) });
      if (my === nav) renderBatteryWatch(c);
    }, () => "Stopped watching");
    return;
  }
  el.innerHTML = `<details class="fold"><summary>Battery watch</summary>
    <p class="hint">Checks ${esc(c.name)}'s battery every 3 hours and notifies you when it runs low, so you can warn its owner. Most repeaters need the guest password first.</p>
    <form id="bw-form" class="form">
      <label>Guest password <input id="bw-pw" type="password" placeholder="Blank = log in with no password" autocomplete="off"></label>
      <label class="check"><input id="bw-nologin" type="checkbox"> Don't log in (it answers anyone)</label>
      <label>Alert below (%) <input id="bw-below" type="number" min="5" max="90" value="30"></label>
      <button class="btn primary">Watch battery</button>
    </form></details>`;
  picker();
  $("#bw-form").onsubmit = async (e) => {
    e.preventDefault();
    const body = { on: true, below: +$("#bw-below").value || 30, password: $("#bw-nologin").checked ? null : $("#bw-pw").value };
    try {
      await api(`/battery-watch/${c.prefix}`, { method: "POST", body: JSON.stringify(body) });
      toast(`Watching ${c.name}'s battery — also made it a favourite so it's never auto-removed`);
      S.contacts = await api("/contacts").catch(() => S.contacts);
      if (my === nav) openContact(c.public_key);
    } catch (err) { fail(err, "Couldn't start watching"); }
  };
}

async function renderBatteryList() {
  try {
    const list = await api("/battery-watch");
    const low = list.map((w) => w.reading?.pct).filter((x) => x != null);
    S.bwSummary = list.length ? `${list.length} watched${low.length ? ` · lowest ${Math.min(...low)}%` : ""}` : "none watched";
    menuValues();
    $("#bw-list").innerHTML = list.length ? list.map((w) => bwCard(w, true)).join("")
      : `<p class="hint">None yet. Open a repeater in Contacts and turn on <b>Battery watch</b>.</p>`;
  } catch { $("#bw-list").innerHTML = `<p class="hint">Can't load — the bridge isn't reachable.</p>`; }
}
$("#notify-offline").onchange = async (e) => {
  try { await api("/notify-offline", { method: "POST", body: JSON.stringify({ on: e.target.checked }) });
    if (S.state) S.state.notify_offline = e.target.checked; toast(e.target.checked ? "Offline alerts on" : "Offline alerts off"); }
  catch (err) { e.target.checked = !e.target.checked; fail(err, "Couldn't save"); }
};
$("#notify-back").onchange = async (e) => {
  try { await api("/notify-back", { method: "POST", body: JSON.stringify({ on: e.target.checked }) });
    if (S.state) S.state.notify_back = e.target.checked; toast(e.target.checked ? "Back-in-range alerts on" : "Back-in-range alerts off"); }
  catch (err) { e.target.checked = !e.target.checked; fail(err, "Couldn't save"); }
};

async function openContact(key) {
  const my = nav;
  $("#v-contact").hidden = false;
  if (!S.contacts.length) { try { S.contacts = await api("/contacts"); } catch { /* shown below */ } }
  if (!S.nearBy) { try { S.nearBy = new Map((await api("/nearby?hours=24")).map((n) => [n.pubkey, n])); } catch { /* no signal tiles */ } }
  if (my !== nav) return;
  const c = S.contacts.find((x) => x.public_key === key || x.prefix === key);   // alerts link by prefix
  $("#c-out").hidden = true; $("#console").textContent = ""; $("#c-route").innerHTML = "";
  $("#c-route-wrap").open = false;
  if (!c) {
    $("#title").textContent = "Contact";
    $("#c-hero").innerHTML = `<p class="empty">This contact isn't on your radio any more.</p>`;
    $("#c-actions").innerHTML = $("#c-kv").innerHTML = $("#c-diag").innerHTML = "";
    $("#c-admin").hidden = true;
    return;
  }
  $("#title").textContent = c.name;
  const isChat = c.type === 1, isNode = c.type === 2 || c.type === 3 || c.type === 4;
  const pr = presence(c), nb = S.nearBy?.get(c.public_key);
  $("#c-hero").innerHTML = `${c.favourite ? `<span class="badge big fav">★${presenceDot(c)}</span>` : av(c.name, c.type, presenceDot(c), true)}
    <div class="c-headtxt"><div class="hero-name">${esc(c.name)} ${callChip(c.name)}</div>
    <div class="row-meta">${esc(TYPES[c.type] || "node")} · ${c.hash_size === 2 ? "2-byte" : "1-byte"} hashes · key <button type="button" class="key-copy" data-copy="${c.public_key}" title="Copy the full key">${c.public_key.slice(0, 12)}…</button></div></div>`;
  const heardTs = pr ? c.heard[0] * 1000 : c.last_advert ? c.last_advert * 1000 : 0;
  $("#c-kv").innerHTML = [
    ["Last heard", heardTs ? (ago(heardTs) === "now" ? "just now" : `${ago(heardTs)} ago`) : "never", pr?.how || (c.last_advert ? "advert" : "not heard directly")],
    ["Route", c.path_len < 0 ? "flood" : c.path_len === 0 ? "direct" : hopsText(c.path_len), c.route?.length ? shortVia(c.route.join(" → ")) : c.path_len < 0 ? "no fixed route" : c.path_len === 0 ? "no repeaters" : "saved route"],
    ["You hear it", nb?.snr != null ? `SNR ${fmtDb(nb.snr)}` : "–", nb ? `RSSI ${nb.rssi ?? "–"} · ${hopsText(nb.path_len)}${nb.last_hop && nb.last_hop !== "direct" ? " via " + nb.last_hop : ""}` : "not heard in 24 h", toneOf(nb?.snr)],
    ["Heard", nb ? `×${nb.count}` : "–", nb?.first_ts ? `first ${ago(nb.first_ts)} ago` : ""],
    ["Location", c.lat || c.lon ? `${c.lat.toFixed(3)}, ${c.lon.toFixed(3)}` : "not shared", (c.lat || c.lon) && S.state?.lat ? `${kmBetween([S.state.lat, S.state.lon], [c.lat, c.lon]).toFixed(1)} km from you` : ""],
    ["Key", c.public_key.slice(0, 8), c.hash_size === 2 ? "2-byte path hashes" : "classic 1-byte hashes"],
  ].map(ovTile).join("");
  $("#c-actions").innerHTML = [
    isChat || c.type === 3 ? `<button class="btn sm primary" data-a="msg">Message</button>` : "",
    `<button class="btn sm${c.favourite ? " on" : ""}" data-a="fav" aria-pressed="${!!c.favourite}">${c.favourite ? "★ Favourite" : "☆ Favourite"}</button>`,
    c.lat ? `<button class="btn sm" data-a="map">Map</button>` : "",
    `<button class="btn sm" data-a="share">Share</button>`,
    `<button class="btn sm danger" data-a="remove">Remove</button>`,
  ].join("");
  $("#c-diag").innerHTML = [
    `<button class="btn sm" data-a="discover">Find path</button>`,
    c.type === 2 ? `<button class="btn sm" data-a="trace">Signal both ways</button>` : "",
    isNode ? `<button class="btn sm" data-a="status">Status</button>` : "",
    `<button class="btn sm" data-a="telemetry">Telemetry</button>`,
    c.path_len >= 0 ? `<button class="btn sm" data-a="reset">Reset route</button>` : "",
  ].join("");
  $("#c-admin").hidden = !isNode;
  renderRoute(c);
  renderBatteryWatch(c);
  const handler = async (e) => {
    const btn = e.target.closest("button[data-a]"); if (!btn) return;
    const a = btn.dataset.a, label = btn.textContent;
    if (a === "msg") { location.hash = `#/dm/${c.prefix}`; return; }
    if (a === "map") { S.focus = c; location.hash = "#/map"; return; }
    if (a === "remove") {
      if (!await confirmSheet(`Remove ${c.name}?`, "They're removed from your radio's contacts. You can add them again later.", "Remove", true)) return;
    }
    btn.disabled = true; btn.textContent = "…"; btn.classList.add("busy");
    try {
      if (a === "fav") {
        const r = await api(`/contacts/${key}/favourite`, { method: "POST", body: JSON.stringify({ on: !c.favourite }) });
        c.favourite = r.favourite;
        S.contacts = await api("/contacts");
        toast(c.favourite ? "Added to favourites — never auto-removed" : "Removed from favourites");
        if (my === nav) { openContact(key); if (isSplit()) loadContacts(); }
        return;
      }
      if (a === "discover") {
        const r = await apiOTA(`/contacts/${key}/discover`, { method: "POST" });
        showOut("Path", r.hops.length ? `You → ${r.hops.map((h) => h.name || h.hash).join(" → ")} → ${c.name}` : `${c.name} hears you directly — no repeaters needed.`, "ok");
      }
      if (a === "reset") { await api(`/contacts/${key}/reset-path`, { method: "POST" }); showOut("Route reset", "The next message floods and the radio learns a fresh route.", "ok"); }
      if (a === "status") {
        const r = await apiOTA(`/contacts/${key}/status`, {}, 2);
        showOut("Status", fmtStatus(r, battType(c.public_key)), "ok");
      }
      if (a === "trace") {
        const r = await apiOTA(`/contacts/${key}/trace`, { method: "POST" });
        const up = snrGrade(r.repeater_heard_you_snr), down = snrGrade(r.you_heard_repeater_snr);
        showOut("Signal both ways", {
          [`${c.name} hears you`]: `<span class="chip ${up.cls}">${r.repeater_heard_you_snr} dB</span> ${up.word}`,
          [`You hear ${c.name}`]: `<span class="chip ${down.cls}">${r.you_heard_repeater_snr} dB</span> ${down.word}`,
          Scale: `<small>${SNR_SCALE}</small>`,
        });
      }
      if (a === "telemetry") showOut("Telemetry", fmtTelemetry(await apiOTA(`/contacts/${key}/telemetry`, {}, 2), battType(c.public_key)));
      if (a === "share") { const r = await api(`/contacts/${key}/uri`); showQr(c.name, r.uri, `Let someone scan this to add ${c.name}.`); }
      if (a === "remove") { await api(`/contacts/${key}`, { method: "DELETE" }); toast(`${c.name} removed`); location.hash = "#/contacts"; }
    } catch (err) {
      if (["discover", "trace", "status", "telemetry"].includes(a)) showOut("No answer", `${err.message}. It may be out of range right now — try again in a minute.`, "bad");
      else fail(err);
    } finally { btn.disabled = false; btn.textContent = label; btn.classList.remove("busy"); }
  };
  $("#c-actions").onclick = handler;
  $("#c-diag").onclick = handler;
  $("#login").onsubmit = async (e) => {
    e.preventDefault();
    logConsole("→ logging in (over the air — can take a moment)…");
    try { const r = await apiOTA(`/contacts/${key}/login`, { method: "POST", body: JSON.stringify({ password: $("#pw").value }) });
      logConsole(`← logged in ${r.is_admin ? "as admin" : "as guest"}`); $("#pw").value = ""; }
    catch (err) { logConsole(`✗ ${err.message} — it didn't answer. Try again.`); }
  };
  $("#cli").onsubmit = async (e) => {
    e.preventDefault();
    const cmd = $("#cmd").value.trim(); if (!cmd) return;
    logConsole(`→ ${cmd}`); $("#cmd").value = "";
    try { await api(`/contacts/${key}/cli`, { method: "POST", body: JSON.stringify({ cmd }) }); } // reply arrives via SSE "cli"
    catch (err) { logConsole(`✗ ${err.message}`); }
  };
}

// ---------- chess ----------
// A game is ordinary short DMs any client can read (see bridge/app/chess.py), so
// every move gets the normal delivery receipt. chess.js plays the rules; the
// "#a41c" on each move is a checksum of the position after it, so two boards
// that drift apart (a lost or doubled move) notice and can be put back in step.
const CHESS_RE = /^♟[\uFE0E\uFE0F]?([0-9a-z]{3}) (?:new (white|black)|(\d{1,3})(\.\.\.|\.) (\S{2,8}) #([0-9a-f]{4})|(resign|draw\?|draw ok)|sync (\S+ [wb] \S+ \S+ \d+ \d+))$/;
const PAWN = "♟\uFE0E";   // text style: iOS otherwise draws ♟ as an emoji
function parseChess(t) {
  const m = CHESS_RE.exec(String(t || "").trim()); if (!m) return null;
  const [, game, colour, num, dots, san, check, act, fen] = m;
  if (colour) return { game, kind: "new", colour };
  if (san) return { game, kind: "move", ply: (num - 1) * 2 + (dots === "..." ? 1 : 0), san, check, label: `${num}${dots} ${san}` };
  if (act) return { game, kind: { resign: "resign", "draw?": "draw_offer", "draw ok": "draw_accept" }[act] };
  return { game, kind: "sync", fen };
}
// Position checksum: FNV-1a of board, side to move and castling (en passant is
// left out; chess.js versions disagree on when to write it).
function fenCheck(fen) {
  let h = 2166136261;
  for (const ch of fen.split(" ").slice(0, 3).join(" ")) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 4);
}
const plyOf = (fen) => { const f = fen.split(" "); return (+f[5] - 1) * 2 + (f[1] === "b" ? 1 : 0); };
const moveLabel = (ply, san) => `${Math.floor(ply / 2) + 1}${ply % 2 ? "..." : "."} ${san}`;
function chessChip(m) {
  const p = m.kind === "dm" && parseChess(m.text); if (!p) return "";
  const them = contactName(m.peer), out = m.direction === "out";
  const what = { new: out ? `New game — you're ${p.colour}` : `${them} challenged you — you're ${p.colour === "white" ? "black" : "white"}`,
    move: p.label, resign: out ? "You resigned" : `${them} resigned`, draw_offer: out ? "You offered a draw" : `${them} offers a draw`,
    draw_accept: "Draw agreed", sync: out ? "You sent your position" : `${them} sent their position` }[p.kind];
  return `<a class="chess-chip" href="#/chess/${esc(m.peer)}"><span class="pc">${PAWN}</span> ${esc(what)}</a>`;
}

// Rebuild every game with this contact from its messages. A move is kept once per
// ply (a resend or a re-sent copy is the same move); for your own moves a copy
// that got through wins over one that failed.
function chessGames(rows) {
  const games = new Map();
  for (const m of rows) {
    const p = parseChess(m.text); if (!p) continue;
    const mine = m.direction === "out";
    if (!games.has(p.game)) games.set(p.game, { id: p.game, mine: null, cands: [], moves: new Map(), sync: null, end: null, offer: null, first: m.ts });
    const g = games.get(p.game);
    if (p.kind === "new") g.mine = mine ? p.colour : p.colour === "white" ? "black" : "white";
    else if (p.kind === "move") g.cands.push({ ...p, msg: m, mine });
    else if (p.kind === "sync") g.sync = { fen: p.fen, ts: m.ts, mine };
    else if (p.kind === "resign") g.end = g.end || { why: "resign", mine, ts: m.ts };
    else if (p.kind === "draw_accept") g.end = g.end || { why: "draw", ts: m.ts };
    else if (p.kind === "draw_offer") g.offer = { mine, ts: m.ts };
  }
  for (const g of games.values()) {
    // A position someone sent replaces everything before it, moves included.
    for (const mv of g.cands) {
      if (g.sync && mv.msg.ts < g.sync.ts) continue;
      const had = g.moves.get(mv.ply);
      if (!had || (had.msg.status === "failed" && mv.msg.status !== "failed")) g.moves.set(mv.ply, mv);
    }
    const c = new Chess();
    let ply = 0;
    if (g.sync && c.load(g.sync.fen)) ply = plyOf(g.sync.fen);
    g.applied = []; g.bad = null; g.gap = null;
    for (;;) {
      const mv = g.moves.get(ply);
      if (!mv) break;
      const r = c.move(mv.san);
      if (!r) { g.bad = { mv, why: "illegal" }; break; }
      g.applied.push({ ...mv, r });
      if (fenCheck(c.fen()) !== mv.check) { g.bad = { mv, why: "checksum" }; break; }
      ply++;
    }
    const later = [...g.moves.keys()].filter((k) => k > ply);
    if (!g.bad && later.length) g.gap = ply;
    // You learn your colour from the "new" message; if that got lost, from your first move.
    if (!g.mine) { const mv = [...g.moves.values()].find((x) => x.mine); if (mv) g.mine = mv.ply % 2 ? "black" : "white"; }
    g.chess = c; g.ply = ply;
    g.last = g.applied[g.applied.length - 1] || null;
    if (g.offer && g.last && g.last.msg.ts > g.offer.ts) g.offer = null;   // a move after the offer turns it down
    if (!g.end && c.game_over()) g.end = { why: c.in_checkmate() ? "mate" : c.in_stalemate() ? "stalemate"
      : c.insufficient_material() ? "material" : c.in_threefold_repetition() ? "repetition" : "draw" };
  }
  return [...games.values()].sort((a, b) => a.first - b.first);
}

const CH = { rows: [], game: null, sel: null, flip: false };
async function loadChess() {
  const peer = S.route[1], my = nav;
  try { await need("chess"); } catch (err) { return fail(err, "Couldn't load chess"); }
  try { const rows = await api(`/chess/${encodeURIComponent(peer)}`); if (my !== nav) return; CH.rows = rows; }
  catch { if (my === nav) $("#ch-status").textContent = "Can't load the game — the bridge isn't reachable."; return; }
  renderChess();
}
const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
function chessStatus(g, them) {
  const c = g.chess, myTurn = c.turn() === g.mine[0];
  if (g.end) {
    const won = g.end.why === "resign" ? !g.end.mine : g.end.why === "mate" ? !myTurn : null;
    const how = { resign: g.end.mine ? "You resigned" : `${them} resigned`, mate: "Checkmate", stalemate: "Stalemate",
      material: "Not enough pieces to mate", repetition: "Same position three times", draw: "Draw agreed" }[g.end.why];
    return `${how} — ${won == null ? "a draw" : won ? "you win" : `${them} wins`}`;
  }
  if (g.bad) return `Your boards don't match after ${g.bad.mv.label}.`;
  if (g.gap != null) return `Waiting for ${moveLabel(g.gap, "…")} — it hasn't arrived yet.`;
  return (myTurn ? "Your move" : `${them} to move`) + (c.in_check() ? " — check!" : "");
}
function ackHtml(mv) {
  const m = mv.msg;
  if (!mv.mine) return "";
  if (m.status === "delivered") return `<span class="st-delivered" title="${esc(dmStatusTip(m))}">✓</span>`;
  if (m.status === "failed") return `<span class="st-failed" title="${esc(dmStatusTip(m))}">✗</span>`;
  return `<span class="st-sending" title="${esc(dmStatusTip(m))}">⋯</span>`;
}
function renderChess() {
  const peer = S.route[1], them = contactName(peer);
  const games = chessGames(CH.rows), g = games[games.length - 1];
  CH.game = g;
  const box = $("#ch-board"), acts = $("#ch-actions");
  if (!g || !g.mine) {
    $("#ch-status").textContent = g ? `${them} started a game, but their first message is missing.` : `No game with ${them} yet. Pick your colour to send a challenge.`;
    box.innerHTML = ""; $("#ch-moves").innerHTML = ""; $("#ch-ack").innerHTML = "";
    acts.innerHTML = `<button class="btn primary" data-ch="new" data-colour="white">Play white</button><button class="btn" data-ch="new" data-colour="black">Play black</button>`;
    return;
  }
  const c = g.chess, black = g.mine === "black" !== CH.flip;
  const myTurn = !g.end && !g.bad && g.gap == null && c.turn() === g.mine[0];
  $("#ch-status").textContent = chessStatus(g, them);
  $("#ch-status").className = "ch-status" + (g.bad || g.gap != null ? " warn" : myTurn ? " go" : "");
  // board
  const files = "abcdefgh", targets = new Set(CH.sel ? c.moves({ square: CH.sel, verbose: true }).map((x) => x.to) : []);
  const last = g.last?.r, inCheck = c.in_check();
  let html = "";
  for (let i = 0; i < 64; i++) {
    const row = black ? i >> 3 : 7 - (i >> 3), col = black ? 7 - (i & 7) : i & 7, sq = files[col] + (row + 1);
    const p = c.get(sq), dark = (row + col) % 2 === 0;
    const cls = ["sq", dark ? "d" : "l", sq === CH.sel ? "sel" : "", last && (sq === last.from || sq === last.to) ? "last" : "",
      targets.has(sq) ? (p ? "hit" : "tgt") : "", inCheck && p?.type === "k" && p.color === c.turn() ? "check" : ""].filter(Boolean).join(" ");
    const lab = (col === (black ? 7 : 0) ? `<i class="rk">${row + 1}</i>` : "") + (row === (black ? 7 : 0) ? `<i class="fl">${files[col]}</i>` : "");
    html += `<button type="button" class="${cls}" data-sq="${sq}" aria-label="${sq}${p ? " " + (p.color === "w" ? "white " : "black ") + p.type : ""}">${lab}${p ? `<span class="pc ${p.color}">${GLYPH[p.type]}\uFE0E</span>` : ""}</button>`;
  }
  box.innerHTML = html;
  box.classList.toggle("live", myTurn);
  // your latest move's receipt
  const mineLast = [...g.applied].reverse().find((x) => x.mine);
  $("#ch-ack").innerHTML = mineLast ? (() => { const m = mineLast.msg;
    const st = m.status === "delivered" ? `<span class="st-delivered">✓ ${esc(them)}'s radio got ${esc(mineLast.label)}</span>${m.rtt_ms ? ` <span class="muted">rtt ${(m.rtt_ms / 1000).toFixed(1)} s</span>` : ""}`
      : m.status === "failed" ? `<span class="st-failed">✗ No receipt for ${esc(mineLast.label)}</span> <button type="button" class="resend" data-resend="${m.id}">↻ Resend</button>`
      : `<span class="st-sending">⋯ Sending ${esc(mineLast.label)}, waiting for a receipt</span>`;
    return st; })() : "";
  // move list: numbered pairs, your moves carry their receipt mark
  const pairs = [];
  for (const mv of g.applied) {
    const n = Math.floor(mv.ply / 2);
    pairs[n] = pairs[n] || [null, null];
    pairs[n][mv.ply % 2] = `<span class="${mv.mine ? "me" : ""}">${esc(mv.san)}${ackHtml(mv)}</span>`;
  }
  $("#ch-moves").innerHTML = pairs.map((p, i) => p ? `<li><b>${i + 1}.</b> ${p[0] || "…"} ${p[1] || ""}</li>` : "").join("") || `<li class="muted">No moves yet.</li>`;
  // actions
  const b = [];
  if (g.end) b.push(`<button class="btn primary" data-ch="new" data-colour="${g.mine === "white" ? "black" : "white"}">Rematch (you're ${g.mine === "white" ? "black" : "white"})</button>`);
  else {
    // For when their side lost a move (a new device, a cleared app) even though it showed delivered.
    const lastMine = [...g.applied].reverse().find((x) => x.mine);
    if (lastMine && !g.bad) b.push(`<button class="btn" data-ch="again" data-mid="${lastMine.msg.id}">Resend ${esc(lastMine.label)}</button>`);
    b.push(`<button class="btn${g.bad ? " primary" : ""}" data-ch="sync">Send my position</button>`);
    if (g.offer && !g.offer.mine) b.push(`<button class="btn primary" data-ch="draw ok">Accept draw</button>`);
    if (!g.offer?.mine) b.push(`<button class="btn" data-ch="draw?">Offer draw</button>`);
    b.push(`<button class="btn" data-ch="resign">Resign</button>`);
  }
  b.push(`<button class="btn" data-ch="flip">Flip board</button>`, `<a class="btn" href="#/dm/${esc(peer)}">Chat</a>`);
  acts.innerHTML = b.join("");
  $("#ch-offer").hidden = !(g.offer && !g.end);
  $("#ch-offer").textContent = g.offer?.mine ? `You offered a draw — waiting for ${them}.` : `${them} offers a draw.`;
}
async function chessSend(text) {
  try { await api("/send", { method: "POST", body: JSON.stringify({ kind: "dm", to: S.route[1], text, sign: false }) }); }
  catch (err) { fail(err, "Couldn't send"); }
  loadChess();
}
function chessPromote() {
  return new Promise((resolve) => {
    showSheet(`<h3 tabindex="-1">Promote to</h3><div class="ch-promo">${["q", "r", "b", "n"].map((t) =>
      `<button type="button" class="btn" data-promo="${t}">${GLYPH[t]}\uFE0E</button>`).join("")}</div>`);
    $("#sheet").querySelectorAll("[data-promo]").forEach((el) => (el.onclick = () => { resolve(el.dataset.promo); $("#sheet").close(); }));
    $("#sheet").addEventListener("close", () => resolve(null), { once: true });
  });
}
$("#ch-board").addEventListener("click", async (e) => {
  const t = e.target.closest("[data-sq]"), g = CH.game; if (!t || !g?.mine) return;
  const c = g.chess, sq = t.dataset.sq;
  if (g.end || g.bad || g.gap != null || c.turn() !== g.mine[0]) return;
  const p = c.get(sq);
  if (!CH.sel || (p && p.color === c.turn())) { CH.sel = p && p.color === c.turn() ? sq : null; renderChess(); return; }
  const legal = c.moves({ square: CH.sel, verbose: true }).filter((x) => x.to === sq);
  if (!legal.length) { CH.sel = null; renderChess(); return; }
  const promotion = legal.some((x) => x.promotion) ? await chessPromote() : undefined;
  if (legal[0].promotion && !promotion) return;
  const ply = g.ply, r = c.move({ from: CH.sel, to: sq, promotion });
  CH.sel = null;
  if (!r) { renderChess(); return; }
  const text = `♟${g.id} ${moveLabel(ply, r.san)} #${fenCheck(c.fen())}`;
  c.undo(); renderChess();
  navigator.vibrate?.(6);
  chessSend(text);
});
$("#ch-actions").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-ch]"); if (!b) return;
  const a = b.dataset.ch, g = CH.game;
  if (a === "flip") { CH.flip = !CH.flip; renderChess(); return; }
  if (a === "new") {
    const id = Math.random().toString(36).slice(2, 5).padEnd(3, "0");
    return chessSend(`♟${id} new ${b.dataset.colour}`);
  }
  if (a === "resign" && !await confirmSheet("Resign this game?", `${contactName(S.route[1])} wins.`, "Resign", true)) return;
  if (a === "again") {
    b.disabled = true;
    try { await api(`/messages/${b.dataset.mid}/resend`, { method: "POST" }); toast("Resent"); }
    catch (err) { fail(err, "Couldn't resend"); }
    return loadChess();
  }
  if (a === "sync" && !await confirmSheet("Send your position?", "Sends the whole board in one message. Their board is replaced with yours, so a device that missed moves catches up.", "Send")) return;
  chessSend(a === "sync" ? `♟${g.id} sync ${g.chess.fen()}` : `♟${g.id} ${a}`);
});
$("#v-chess").addEventListener("click", async (e) => {
  const rs = e.target.closest("[data-resend]"); if (!rs) return;
  rs.disabled = true; rs.textContent = "…";
  try { await api(`/messages/${rs.dataset.resend}/resend`, { method: "POST" }); toast("Resent"); }
  catch (err) { fail(err, "Couldn't resend"); }
  loadChess();
});
$("#chess-btn").onclick = () => (location.hash = `#/chess/${S.route[1]}`);

// ---------- placement mode ----------
// Live per-repeater signal while you move the antenna. Passive: built from
// packets the radio already receives (the bridge's last 30 min, then live SSE).
const PL = { samples: [], start: 0, traces: {}, bestEver: null, beep: false, loaded: false, testing: false };
const SPOTS_KEY = "placement-spots";
const loadSpots = () => { try { return JSON.parse(localStorage.getItem(SPOTS_KEY) || "[]"); } catch { return []; } };
const saveSpots = (v) => { try { localStorage.setItem(SPOTS_KEY, JSON.stringify(v)); } catch { toast("Couldn't save spots in this browser", "err"); } };
// SNR −20…+10 dB onto a 0–100% bar
const snrBar = (snr) => Math.max(3, Math.min(100, ((snr + 20) / 30) * 100));
const fmtDb = (v) => v == null ? "–" : `${v > 0 ? "+" : ""}${(+v).toFixed(1)}`;
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

function plAggregate() {
  const by = {};
  for (const x of PL.samples) {
    if (x.ts < PL.start) continue;
    const k = x.hop.slice(0, 2);   // 2-byte path hashes: group with the same repeater's 1-byte form
    const b = by[k] ||= { hop: k, name: (x.name || k).replace(/\?$/, ""), rep: x.rep, snrs: [], last: 0 };
    b.snrs.push(x.snr);
    if (x.ts >= b.last) { b.last = x.ts; b.snr_last = x.snr; }
    if (x.name && !x.name.endsWith("?")) b.name = x.name;   // prefer an unambiguous name
  }
  return Object.values(by).map((b) => ({ ...b, count: b.snrs.length,
    avg: b.snrs.reduce((a, v) => a + v, 0) / b.snrs.length, best: Math.max(...b.snrs) }))
    .sort((a, b) => b.avg - a.avg);
}

async function openPlacement() {
  const my = nav;
  if (!PL.start) PL.start = Date.now() - 3 * 60_000;   // first visit: use the last 3 minutes
  renderPlacement();
  if (PL.loaded) return;
  try {
    const r = await api("/placement?mins=30");
    if (my !== nav) return;
    const seen = new Set(PL.samples.map((x) => `${x.ts}:${x.hop}`));
    PL.samples = [...r.samples.filter((x) => !seen.has(`${x.ts}:${x.hop}`)), ...PL.samples].sort((a, b) => a.ts - b.ts);
    PL.noise = r.noise_floor; PL.loaded = true;
    renderPlacement();
  } catch (err) {
    if (my === nav) $("#pl-list").innerHTML = `<p class="empty">Can't load signal data — the bridge isn't reachable.</p>`;
  }
}

function plRow(n) {
  const g = snrGrade(n.avg), t = PL.traces[n.hop];
  const tr = t?.err ? `<span class="pl-tr muted">no reply</span>`
    : t ? `<span class="pl-tr"><span class="chip ${snrGrade(t.up).cls}" title="${esc(n.name)} hears you">↑ ${fmtDb(t.up)}</span>
        <span class="chip ${snrGrade(t.down).cls}" title="You hear ${esc(n.name)}">↓ ${fmtDb(t.down)}</span></span>` : "";
  return `<div class="pl-row">
    <div class="pl-top"><span class="pl-name">${esc(n.name)}</span><span class="pl-db">${fmtDb(n.avg)} <small>dB</small></span></div>
    <div class="pl-bar ${g.cls}" role="meter" aria-valuemin="-20" aria-valuemax="10" aria-valuenow="${n.avg.toFixed(1)}" aria-label="${esc(n.name)} signal">
      <span style="width:${snrBar(n.avg)}%"></span></div>
    <div class="pl-sub"><span>${g.word} · last ${fmtDb(n.snr_last)} · best ${fmtDb(n.best)} · ${n.count} pkt${n.count === 1 ? "" : "s"} · ${ago(n.last)}</span>${tr}</div>
    ${n.rep ? `<button class="btn sm pl-one" data-hop="${esc(n.hop)}" ${PL.testing ? "disabled" : ""}>Test</button>` : ""}
  </div>`;
}

function renderPlacement() {
  if (S.route[0] !== "placement") return;
  const nodes = plAggregate(), reps = nodes.filter((n) => n.rep), other = nodes.filter((n) => !n.rep);
  const top = reps.find((n) => n.count >= 2) || reps[0];
  const listening = Date.now() - PL.start, pkts = nodes.reduce((a, n) => a + n.count, 0);
  // new best (needs a couple of packets so one lucky frame doesn't count)
  if (top && top.count >= 2 && (PL.bestEver == null || top.avg > PL.bestEver + 0.5)) {
    const first = PL.bestEver == null;
    PL.bestEver = top.avg;
    if (!first) { plBeep(); toast(`New best spot: ${top.name} ${fmtDb(top.avg)} dB`); }
  }
  const g = top ? snrGrade(top.avg) : null;
  $("#pl-head").innerHTML = top
    ? `<div class="pl-k">Strongest link here</div>
       <div class="pl-big ${g.cls}">${fmtDb(top.avg)}<small> dB</small></div>
       <div class="pl-who">${esc(top.name)} · ${g.word}</div>
       <div class="pl-meta">Listening ${mmss(listening)} · ${pkts} packets · ${reps.length} repeater${reps.length === 1 ? "" : "s"}${PL.noise != null ? ` · noise ${PL.noise} dBm` : ""}${PL.bestEver != null ? ` · best so far ${fmtDb(PL.bestEver)}` : ""}</div>`
    : `<div class="pl-k">Listening ${mmss(listening)}</div><div class="pl-big">…</div>
       <div class="pl-who">Waiting for packets — repeaters are usually heard within a minute</div>`;
  $("#pl-since").textContent = `since ${hhmm(PL.start)}`;
  $("#pl-list").innerHTML = reps.length ? reps.map(plRow).join("")
    : `<p class="empty">${PL.loaded ? "No repeaters heard at this spot yet." : "Loading…"}</p>`;
  $("#pl-other-wrap").hidden = !other.length;
  $("#pl-other").innerHTML = other.map(plRow).join("");
  $("#pl-test").disabled = PL.testing || !reps.length;
  $("#pl-save").disabled = !nodes.length;
  renderSpots();
}
const renderPlacementSoon = debounce(renderPlacement, 400);
setInterval(() => { if (S.route[0] === "placement" && document.visibilityState === "visible") renderPlacement(); }, 5000);

let audioCtx;
function plBeep() {
  if (navigator.vibrate) { try { navigator.vibrate([80, 60, 80]); } catch { /* unsupported */ } }
  if (!PL.beep || !audioCtx) return;
  const o = audioCtx.createOscillator(), gn = audioCtx.createGain();
  o.frequency.value = 1320; gn.gain.setValueAtTime(0.15, audioCtx.currentTime);
  gn.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.25);
  o.connect(gn).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.25);
}
$("#pl-beep").onchange = (e) => {
  PL.beep = e.target.checked;
  // audio must be unlocked from a tap (iOS); play a short blip so you know it works
  if (PL.beep) { try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); plBeep(); } catch { toast("This browser can't beep", "err"); } }
};
$("#pl-new").onclick = () => { PL.start = Date.now(); PL.traces = {}; renderPlacement(); toast("New spot — give it a minute"); };

async function plTrace(hop) {
  try { const r = await api(`/trace/${hop}`, { method: "POST" });
    PL.traces[hop] = { up: r.repeater_heard_you_snr, down: r.you_heard_repeater_snr, ts: Date.now() }; }
  catch { PL.traces[hop] = { err: true, ts: Date.now() }; }
  renderPlacement();
}
async function plTestAll(hops) {
  if (PL.testing) return;
  PL.testing = true; renderPlacement();
  try {
    for (const [i, hop] of hops.entries()) {
      if (i) await new Promise((r) => setTimeout(r, 1500));   // let the channel clear between traces
      await plTrace(hop);
    }
  } finally { PL.testing = false; renderPlacement(); }
}
$("#pl-test").onclick = () => plTestAll(plAggregate().filter((n) => n.rep).slice(0, 4).map((n) => n.hop));
$("#pl-list").addEventListener("click", (e) => { const h = e.target.closest("[data-hop]")?.dataset.hop; if (h) plTestAll([h]); });

$("#pl-save").onclick = () => {
  const spots = loadSpots();
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>Save this spot</h3>
    <form id="spot-form" class="form"><label>Name <input id="spot-name" value="Spot ${spots.length + 1}" autocomplete="off"></label>
    <div class="actions"><button class="btn primary">Save</button></div></form>`);
  $("#spot-name").select();
  $("#spot-form").onsubmit = (e) => {
    e.preventDefault();
    const nodes = plAggregate().filter((n) => n.rep);
    spots.push({ name: $("#spot-name").value.trim() || `Spot ${spots.length + 1}`, ts: Date.now(),
      nodes: nodes.map((n) => ({ hop: n.hop, name: n.name, avg: +n.avg.toFixed(1), count: n.count,
        up: PL.traces[n.hop]?.up, down: PL.traces[n.hop]?.down })) });
    saveSpots(spots); $("#sheet").close(); renderSpots(); toast("Spot saved");
  };
};

function renderSpots() {
  const spots = loadSpots(), el = $("#pl-spots");
  if (!spots.length) { el.innerHTML = `<p class="hint">Save each spot you try, then compare them here.</p>`; return; }
  // columns: the repeaters heard most across all spots
  const freq = {};
  spots.forEach((sp) => sp.nodes.forEach((n) => { const f = freq[n.hop] ||= { name: n.name, k: 0, top: -99 }; f.k++; f.top = Math.max(f.top, n.avg); }));
  const cols = Object.entries(freq).sort((a, b) => b[1].k - a[1].k || b[1].top - a[1].top).slice(0, 4);
  const score = (sp) => Math.max(...sp.nodes.map((n) => n.avg), -99);
  const best = spots.reduce((b, sp, i) => (score(sp) > score(spots[b]) ? i : b), 0);
  const cell = (n) => !n ? `<td class="muted">–</td>`
    : `<td><span class="chip ${snrGrade(n.avg).cls}">${fmtDb(n.avg)}</span>${n.up != null ? `<small class="pl-ud">↑${fmtDb(n.up)} ↓${fmtDb(n.down)}</small>` : ""}</td>`;
  el.innerHTML = `<div class="scroll-x"><table class="tbl pl-spots"><thead><tr><th>Spot</th>${cols.map(([, c]) => `<th>${esc(c.name)}</th>`).join("")}<th></th></tr></thead>
    <tbody>${spots.map((sp, i) => `<tr class="${i === best && spots.length > 1 ? "pl-win" : ""}">
      <td><b>${esc(sp.name)}</b>${i === best && spots.length > 1 ? ` <span class="tag">best</span>` : ""}<br><small class="muted">${hhmm(sp.ts)}</small></td>
      ${cols.map(([hop]) => cell(sp.nodes.find((n) => n.hop === hop))).join("")}
      <td><button class="btn sm" data-del="${i}" aria-label="Delete ${esc(sp.name)}">✕</button></td></tr>`).join("")}</tbody></table></div>
    <div class="row-actions"><button class="btn sm" id="spots-clear">Clear all spots</button></div>`;
  el.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => { spots.splice(+b.dataset.del, 1); saveSpots(spots); renderSpots(); }));
  $("#spots-clear").onclick = async () => {
    if (await confirmSheet("Clear all saved spots?", "", "Clear", true)) { saveSpots([]); PL.bestEver = null; renderSpots(); }
  };
}

// ---------- base map ----------
// Vector tiles drawn by MapLibre inside Leaflet, coloured from the theme tokens,
// so the map follows every palette and light/dark. Tiles: OpenFreeMap (global,
// free, no key) unless the bridge sets MAP_TILES (a TileJSON URL or a .pmtiles
// file, e.g. an offline extract). No WebGL, or MapLibre fails to load: the old
// OSM raster, toned down by CSS.
const OSM = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const vendorUrl = (f) => new URL("vendor/" + f, document.baseURI).href;
const hasWebGL = (() => { try { const c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); } catch { return false; } })();
let mglLoad = null;
function loadMapLibre() {
  return (mglLoad ||= (async () => {
    const l = document.createElement("link"); l.rel = "stylesheet"; l.href = vendorUrl("maplibre-gl.css"); document.head.append(l);
    const m = await import(vendorUrl("maplibre-gl.esm.js"));
    m.setWorkerUrl(vendorUrl("maplibre-gl-worker.esm.js"));
    window.maplibregl = m;                                    // the Leaflet plugin reads this global
    await loadScript(vendorUrl("leaflet-maplibre-gl.js"));
    if (/\.pmtiles(\?|$)/.test(S.state?.map_tiles || "")) {
      await loadScript(vendorUrl("pmtiles.js"));
      m.addProtocol("pmtiles", new pmtiles.Protocol().tile);
    }
    return m;
  })().catch((e) => { mglLoad = null; throw e; }));
}
const rgbOf = (c) => {
  c = (c || "").trim();
  if (c[0] === "#") { let h = c.slice(1); if (h.length <= 4) h = [...h].map((x) => x + x).join(""); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); }
  const m = c.match(/[\d.]+/g); return m ? m.slice(0, 3).map(Number) : [128, 128, 128];
};
const mixCol = (a, b, t) => { const x = rgbOf(a), y = rgbOf(b); return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(",")})`; };

function mapStyle() {
  const t = {};
  for (const k of ["bg", "surface", "surface-2", "fg", "muted", "faint", "line", "line-strong", "link"]) t[k] = css("--" + k);
  const dark = rgbOf(t.bg).reduce((a, b) => a + b, 0) < 384;   // water sits below the land in dark themes
  const water = dark ? mixCol(t.bg, t.link, .14) : mixCol(t["surface-2"], t.link, .3), green = mixCol(t.bg, t.surface, .8);
  const minor = t["line-strong"], major = mixCol(t["line-strong"], t.faint, .55), motorway = mixCol(t.faint, t.muted, .5);
  const src = (S.state?.map_tiles || "").trim();
  const source = /\.pmtiles(\?|$)/.test(src) ? { type: "vector", url: "pmtiles://" + new URL(src, document.baseURI).href, attribution: OSM }
    : src ? { type: "vector", url: src, attribution: OSM }
    : { type: "vector", url: "https://tiles.openfreemap.org/planet", attribution: `<a href="https://openfreemap.org">OpenFreeMap</a> ${OSM}` };
  const poly = ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false];
  const lines = ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false];
  const cls = (...c) => ["match", ["get", "class"], c, true, false];
  const notTunnel = ["!=", ["get", "brunnel"], "tunnel"];
  const width = (...stops) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];
  const road = (id, classes, color, stops, extra = {}) => ({ id, type: "line", source: "omt", "source-layer": "transportation",
    filter: ["all", lines, notTunnel, cls(...classes)], layout: { "line-cap": "butt", "line-join": "round" },
    paint: { "line-color": color, "line-width": width(...stops), ...extra.paint }, ...(extra.minzoom ? { minzoom: extra.minzoom } : {}) });
  const name = ["coalesce", ["get", "name:latin"], ["get", "name"]];
  const place = (id, classes, size, color, opts = {}) => ({ id, type: "symbol", source: "omt", "source-layer": "place",
    filter: cls(...classes), ...(opts.minzoom ? { minzoom: opts.minzoom } : {}),
    layout: { "text-field": name, "text-font": [opts.bold ? "Noto Sans Bold" : "Noto Sans Regular"], "text-size": size,
      "text-max-width": 8, "text-transform": opts.caps ? "uppercase" : "none", "text-letter-spacing": opts.caps ? .12 : 0 },
    paint: { "text-color": color, "text-halo-color": t.bg, "text-halo-width": 1.5 } });
  return {
    version: 8,
    glyphs: S.state?.map_glyphs || "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: { omt: source },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": t.bg } },
      { id: "green", type: "fill", source: "omt", "source-layer": "landcover", filter: ["all", poly, cls("wood", "grass")], paint: { "fill-color": green } },
      { id: "park", type: "fill", source: "omt", "source-layer": "park", filter: poly, paint: { "fill-color": green } },
      { id: "water", type: "fill", source: "omt", "source-layer": "water", filter: ["all", poly, notTunnel], paint: { "fill-color": water } },
      { id: "waterway", type: "line", source: "omt", "source-layer": "waterway", filter: ["all", lines, notTunnel],
        paint: { "line-color": water, "line-width": width(10, .5, 16, 3) } },
      { id: "building", type: "fill", source: "omt", "source-layer": "building", minzoom: 14,
        paint: { "fill-color": t.surface, "fill-outline-color": t.line } },
      { id: "boundary", type: "line", source: "omt", "source-layer": "boundary",
        filter: ["all", ["<=", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
        paint: { "line-color": t.faint, "line-width": 1, "line-dasharray": [4, 3] } },
      road("road-path", ["path", "track"], minor, [14, .5, 18, 1.5], { minzoom: 14, paint: { "line-dasharray": [2, 2] } }),
      road("road-minor", ["minor", "service"], minor, [12, .4, 18, 9]),
      road("road-major", ["primary", "secondary", "tertiary", "trunk"], major, [7, .5, 18, 13]),
      road("road-motorway", ["motorway"], motorway, [5, .6, 18, 15]),
      { id: "rail", type: "line", source: "omt", "source-layer": "transportation", filter: ["all", lines, notTunnel, cls("rail")],
        paint: { "line-color": t.faint, "line-width": 1, "line-dasharray": [3, 3] } },
      { id: "water-name", type: "symbol", source: "omt", "source-layer": "water_name",
        layout: { "text-field": name, "text-font": ["Noto Sans Italic"], "text-size": 11, "text-max-width": 8 },
        paint: { "text-color": mixCol(t.muted, t.link, .5), "text-halo-color": t.bg, "text-halo-width": 1.2 } },
      { id: "road-name", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 14,
        filter: cls("primary", "secondary", "tertiary", "minor", "trunk"),
        layout: { "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": 10, "symbol-placement": "line" },
        paint: { "text-color": t.faint, "text-halo-color": t.bg, "text-halo-width": 1.2 } },
      place("place-small", ["suburb", "neighbourhood", "hamlet", "quarter"], 10, t.faint, { minzoom: 12 }),
      place("place-village", ["village"], 11, t.muted, { minzoom: 10 }),
      place("place-town", ["town"], 12, t.muted, { caps: true }),
      place("place-city", ["city"], 13, t.fg, { caps: true, bold: true }),
      place("place-country", ["country", "state"], 12, t.muted, { caps: true, bold: true }),
    ],
  };
}

// Adds the themed base map to a Leaflet map; falls back to the raster tiles.
const glBases = new Set();
async function addBaseLayer(m) {
  // A faint "Loading map…" until the first tiles are drawn, so pins on a blank
  // background don't look broken.
  const box = m.getContainer(), done = () => box.classList.remove("tiles-loading");
  box.classList.add("tiles-loading");
  const raster = () => L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    { maxZoom: 18, attribution: OSM, className: "tiles-raster" }).once("load", done).addTo(m);
  if (!hasWebGL) return raster();
  try {
    await loadMapLibre();
    if (!m._container?.isConnected) return;                 // sheet closed while loading
    const gl = L.maplibreGL({ style: mapStyle() }).addTo(m);
    const ml = gl.getMaplibreMap?.();
    if (ml) ml.once("idle", done); else done();
    glBases.add(gl);
    m.on("unload", () => glBases.delete(gl));
  } catch (e) {
    console.warn("vector map unavailable, using raster", e);
    raster();
  }
}
// Theme or palette changed: recolour every live vector base map in place.
function restyleBaseMaps() {
  for (const gl of glBases) { try { gl.getMaplibreMap()?.setStyle(mapStyle()); } catch { /* not ready yet */ } }
}

// Square pins to match the flat look: person = square, repeater = diamond,
// room = square with a centre mark, sensor = small square. Saved contacts are
// filled, nodes only heard are hollow. Colour comes from CSS (--pc).
const PIN_KIND = { 1: "person", 2: "rep", 3: "room", 4: "sensor" };
const pin = (kind, { filled = true, size = 14, colour } = {}) => L.divIcon({
  className: "pin-wrap", iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2],
  html: `<i class="pin pin-${kind}${filled ? " on" : ""}"${colour ? ` style="--pc:${colour}"` : ""}></i>`,
});

// Node pins drawn on one shared canvas: a busy area has 800+ nodes, and that many
// HTML pins makes older phones stutter. Same shapes as the CSS pins and legend.
// Built on first use: Leaflet itself loads when a map first opens.
let ShapeMarkerClass;
function ShapeMarker(...a) { return new (ShapeMarkerClass ||= makeShapeMarker())(...a); }
const makeShapeMarker = () => L.CircleMarker.extend({
  _updatePath() {
    const r = this._renderer;
    if (!r._drawing || this._empty()) return;
    const p = this._point, s = Math.max(2, Math.round(this._radius)), ctx = r._ctx, o = this.options;
    ctx.beginPath();
    if (o.shape === "diamond") { ctx.moveTo(p.x, p.y - s); ctx.lineTo(p.x + s, p.y); ctx.lineTo(p.x, p.y + s); ctx.lineTo(p.x - s, p.y); ctx.closePath(); }
    else ctx.rect(p.x - s, p.y - s, 2 * s, 2 * s);
    r._fillStroke(ctx, this);
    if (o.shape === "room" && o.fillOpacity >= 1) {   // the centre mark of a room pin
      const m = Math.max(1, Math.round(s * .35)); ctx.globalAlpha = 1; ctx.fillStyle = o.markColor; ctx.fillRect(p.x - m, p.y - m, 2 * m, 2 * m);
    }
  },
});
const SHAPE = { 1: ["square", "--link"], 2: ["diamond", "--fg"], 3: ["room", "--ok"], 4: ["square", "--warn"] };
let nodeRenderer, worldRenderer, worldLayer, worldCount = null;
const pinScale = () => (map && map.getZoom() < 10 ? .65 : 1);

// ---------- map ----------
// Plots your contacts plus every node heard advertising with a location
// (including repeaters you've heard but never saved as contacts).
let map, layer, legend, trails, links, mapNodes = [];
async function showMap() {
  const my = nav;
  try { await need("leaflet"); } catch (err) { return fail(err, "Couldn't load the map"); }
  if (my !== nav) return;
  if (!map) {
    map = L.map("map", { zoomControl: true, attributionControl: true }).setView([S.state?.lat || 51.5, S.state?.lon || -0.1], S.state?.lat ? 11 : 6);
    addBaseLayer(map);
    worldRenderer = L.canvas({ padding: .4, tolerance: 4 });   // created first, so it sits under your own nodes
    nodeRenderer = L.canvas({ padding: .4, tolerance: 4 });
    worldLayer = L.layerGroup().addTo(map);
    const zoomClass = () => {                                   // smaller pins zoomed out
      map.getContainer().classList.toggle("z-far", map.getZoom() < 10);
      for (const g of [layer, worldLayer]) g?.eachLayer((l) => l.options.base && l.setRadius(l.options.base * pinScale()));
    };
    map.on("zoomend", zoomClass); zoomClass();
    layer = L.layerGroup().addTo(map);
    legend = L.control({ position: "bottomleft" });
    legend.onAdd = () => {
      // Phones start with the key folded into a small chip so it doesn't cover the map.
      const d = L.DomUtil.create("div", "map-key" + (wide ? " open" : ""));
      d.innerHTML = `<button type="button" class="map-key-btn" aria-expanded="${wide}">Key</button><div class="map-legend" id="map-legend"></div>`;
      const b = d.firstElementChild;
      b.onclick = () => { const o = d.classList.toggle("open"); b.setAttribute("aria-expanded", String(o)); };
      L.DomEvent.disableClickPropagation(d);
      return d;
    };
    legend.addTo(map);
    links = L.layerGroup().addTo(map);   // under the trails
    trails = L.layerGroup().addTo(map);
    const live = L.control({ position: "topright" });
    live.onAdd = () => {
      const d = L.DomUtil.create("div", "map-live");
      d.innerHTML = `<div class="map-chips"><label class="chip-tog"><input type="checkbox" id="trail-on" ${TR.on ? "checked" : ""}>Live packets</label>
        <label class="chip-tog"><input type="checkbox" id="links-on" ${TR.links ? "checked" : ""}>Links 24 h</label>
        <label class="chip-tog" title="Repeaters on your preset from map.meshcore.io, including ones you've never heard"><input type="checkbox" id="world-on" ${TR.world ? "checked" : ""}>Public map</label></div><div id="trail-log" aria-live="polite"></div>`;
      L.DomEvent.disableClickPropagation(d);
      d.querySelector("#links-on").onchange = (e) => { TR.links = e.target.checked; try { localStorage.links = TR.links ? "1" : "0"; } catch {} drawLinks(); };
      d.querySelector("#world-on").onchange = (e) => { TR.world = e.target.checked; try { localStorage.world = TR.world ? "1" : "0"; } catch {} drawWorld(); };
      d.querySelector("input").onchange = (e) => { TR.on = e.target.checked; try { localStorage.trails = TR.on ? "1" : "0"; } catch {} if (!TR.on) trails.clearLayers(); };
      return d;
    };
    live.addTo(map);
  }
  setTimeout(() => map.invalidateSize(), 50);
  let heard = [];
  try { heard = await api("/nearby?hours=168"); } catch { /* contacts only */ }
  if (my !== nav) return;
  layer.clearLayers();
  const nodes = new Map();
  for (const n of heard) if (n.lat || n.lon) nodes.set(n.pubkey, { key: n.pubkey, name: n.name || n.pubkey.slice(0, 8), type: n.type, lat: n.lat, lon: n.lon, snr: n.snr, last: n.last_ts, contact: n.is_contact,
    hops: n.path_len, via: n.last_hop, count: n.count, hash: n.hash_size });
  for (const c of S.contacts) if (c.lat || c.lon) nodes.set(c.public_key, { ...(nodes.get(c.public_key) || {}), key: c.public_key, name: c.name, type: c.type, lat: c.lat, lon: c.lon, contact: true });
  // Adverts can carry nonsense (lon 2081, 0,0, a "Santa" at the pole): drop impossible
  // positions, and frame the view on what's near you rather than the whole world.
  const okPos = (n) => Math.abs(n.lat) <= 85 && Math.abs(n.lon) <= 180 && !(Math.abs(n.lat) < .01 && Math.abs(n.lon) < .01);
  mapNodes = [...nodes.values()].filter(okPos);
  const me = S.state?.lat ? [S.state.lat, S.state.lon] : null;
  const pts = [];
  for (const n of mapNodes) {
    if (!me || kmBetween(me, [n.lat, n.lon]) < 50) pts.push([n.lat, n.lon]);
    const link = n.contact ? `<br><a href="#/contact/${n.key}">Open contact</a>` : "";
    const meta = [TYPES[n.type] || "node", n.snr != null && `<span class="${snrT(n.snr)}">SNR ${fmtDb(n.snr)}</span>`,
      n.hops != null && hopsText(n.hops) + (n.via && n.via !== "direct" ? ` via ${esc(n.via)}` : ""), n.count && `×${n.count}`,
      n.last && `heard ${ago(n.last)} ago`, n.hash === 2 && "2-byte", n.key.slice(0, 8)].filter(Boolean).join(" · ");
    const [shape, col] = SHAPE[n.type] || SHAPE[1], base = n.contact ? (n.type === 2 ? 8 : 6.5) : 5;
    // Fade by how long since you last heard it, so today's mesh stands out from last week's.
    const age = n.last ? (Date.now() - n.last) / 3600_000 : 0;
    const fade = age < 1 ? 0 : age < 24 ? .2 : age < 72 ? .5 : .7, ink = mixCol(css(col), css("--bg"), fade);
    new ShapeMarker([n.lat, n.lon], { renderer: nodeRenderer, shape, base, radius: base * pinScale(), color: ink, weight: n.contact ? 2 : 1.5,
      fill: true, fillColor: n.contact ? ink : css("--bg"), fillOpacity: 1, markColor: css("--bg"), lineJoin: "miter" })
      .bindPopup(`<b>${esc(n.name)}</b><div class="row-meta">${meta}</div>${link}`)
      .addTo(layer);
  }
  if (S.state?.lat) {
    pts.push([S.state.lat, S.state.lon]);
    L.marker([S.state.lat, S.state.lon], { icon: pin("you", { size: 16 }), title: "You", zIndexOffset: 1000 }).bindPopup("You").addTo(layer);
  }
  const byType = (t) => mapNodes.filter((n) => n.type === t).length;
  const sw = (k) => `<i class="pin pin-${k} on"></i>`;
  $("#map-legend").innerHTML = `<span>${sw("you")}You</span><span>${sw("rep")}Repeaters <b>${byType(2)}</b></span>
    <span>${sw("person")}People <b>${byType(1)}</b></span><span>${sw("room")}Rooms <b>${byType(3)}</b></span>
    <span class="lg-note"><i class="pin pin-person"></i>hollow = heard, not saved</span>
    <span class="lg-note"><i class="pin pin-person on lg-faded"></i>faded = not heard today</span>`;
  if (S.focus) { map.setView([S.focus.lat, S.focus.lon], 13); S.focus = null; }
  else if (pts.length > 1) map.fitBounds(pts, { padding: [30, 30], maxZoom: 13 });
  else if (pts.length) map.setView(pts[0], 11);
  drawLinks();
  drawWorld();
  if (S.replay) { const p = S.replay; S.replay = null; setTimeout(() => trailPacket(p, true), 300); }
}

// ---------- live packet trails on the map ----------
// Replays each packet's route: sender → repeaters → you. Hops are 1- or 2-byte key
// prefixes, so we pick the located node with that prefix nearest the next point
// back along the path (the last hop is near you), preferring repeaters.
const TR = { on: (() => { try { return localStorage.trails !== "0"; } catch { return true; } })(), running: 0,
  links: (() => { try { return localStorage.links === "1"; } catch { return false; } })(),
  world: (() => { try { return localStorage.world === "1"; } catch { return false; } })() };
const TRAIL_MS = 900;   // per leg

const kmBetween = (a, b) => {
  const r = Math.PI / 180, x = (b[1] - a[1]) * r * Math.cos(((a[0] + b[0]) / 2) * r), y = (b[0] - a[0]) * r;
  return Math.hypot(x, y) * 6371;
};

// Repeater-to-repeater links from every path heard in the last day (bridge
// /api/topology). Thicker = more packets; links to you are coloured by SNR.
// "Public map": repeaters and rooms on your preset from map.meshcore.io that your
// radio hasn't heard, as small grey outlines under your own nodes. The bridge
// fetches the list on first use (a few seconds), then once a day.
async function drawWorld() {
  if (!worldLayer) return;
  worldLayer.clearLayers(); worldCount = null; legendWorld();
  if (!TR.world) return;
  const c = map.getCenter(), slow = setTimeout(() => toast("Loading the public map…"), 600);
  let w; try { w = await api(`/world?lat=${c.lat.toFixed(3)}&lon=${c.lng.toFixed(3)}`); } catch { clearTimeout(slow); return toast("Couldn't load the public map", "err"); }
  clearTimeout(slow);
  if (!TR.world) return;
  const mine = new Set(mapNodes.map((n) => n.key.slice(0, 12))), ink = css("--faint"), bg = css("--bg");
  let n = 0;
  for (const x of w.nodes) {
    if (mine.has(x.key)) continue;
    n++;
    new ShapeMarker([x.lat, x.lon], { renderer: worldRenderer, shape: x.type === 3 ? "room" : "diamond", base: 4, radius: 4 * pinScale(),
      color: ink, weight: 1.2, fill: true, fillColor: bg, fillOpacity: .9, markColor: bg, lineJoin: "miter" })
      .bindPopup(`<b>${esc(x.name || x.key)}</b><div class="row-meta">${x.type === 3 ? "room" : "repeater"} · from the public map · not heard by you · advert ${ago(x.last * 1000)} ago</div>`)
      .addTo(worldLayer);
  }
  worldCount = n; legendWorld();
  if (w.error && !w.nodes.length) toast("Public map unavailable: " + w.error, "err");
}
function legendWorld() {
  const el = $("#map-legend"); if (!el) return;
  el.querySelector(".lg-world")?.remove();
  if (worldCount != null) el.insertAdjacentHTML("beforeend", `<span class="lg-note lg-world"><i class="pin pin-rep"></i>public map, not heard <b>${worldCount}</b></span>`);
}

async function drawLinks() {
  if (!links) return;
  links.clearLayers();
  if (!TR.links) return;
  let t; try { t = await api("/topology?hours=24"); } catch { return toast("Couldn't load links", "err"); }
  if (!TR.links) return;
  const at = new Map(t.nodes.map((n) => [n.key, n]));
  if (t.me) at.set("me", { ...t.me, name: "You" });
  const r = L.canvas({ padding: .3 });
  const grade = { "q-good": css("--ok"), "q-ok": css("--warn"), "q-bad": css("--bad") };
  for (const e of t.edges) {
    const a = at.get(e.a), b = at.get(e.b); if (!a || !b) continue;
    const mine = e.a === "me" || e.b === "me";
    L.polyline([[a.lat, a.lon], [b.lat, b.lon]], {
      renderer: r, color: mine ? grade[qClass(e.snr)] || css("--fg") : css("--muted"),
      weight: Math.min(1 + Math.log2(e.count), 7), opacity: mine ? .9 : .5, dashArray: mine ? null : "4 4",
    }).bindPopup(`<b>${esc(a.name)} ↔ ${esc(b.name)}</b><br>${e.count} packets relayed · last ${hhmm(e.last)}${e.snr != null ? `<br>you hear it at ${e.snr} dB` : ""}`)
      .addTo(links);
  }
}

function resolveTrail(p) {
  const me = S.state?.lat ? [S.state.lat, S.state.lon] : null;
  const n = p.path_len || 0, size = n ? Math.max(1, Math.round(p.path.length / 2 / n)) : 1;
  const hops = p.ptype === "TRACE" ? [] : (p.path || "").match(new RegExp(`.{${2 * size}}`, "g")) || [];
  const pts = [];
  let next = me;
  for (const h of hops.reverse()) {
    const cands = mapNodes.filter((x) => x.key.startsWith(h));
    const reps = cands.filter((x) => x.type === 2 || x.type === 3);
    const pool = reps.length ? reps : cands;
    let best = null, bestKm = Infinity;
    for (const c of pool) { const km = next ? kmBetween(next, [c.lat, c.lon]) : 0; if (km < bestKm) { best = c; bestKm = km; } }
    if (best && bestKm < 150) { pts.unshift({ ll: [best.lat, best.lon], name: best.name }); next = [best.lat, best.lon]; }
    else pts.unshift(null);   // unknown or implausibly far: a gap in the trail
  }
  const origin = p.adv_key ? mapNodes.find((x) => x.key === p.adv_key)
    : p.sender ? mapNodes.find((x) => x.name === p.sender) : null;
  if (origin) pts.unshift({ ll: [origin.lat, origin.lon], name: origin.name, origin: true });
  if (me) pts.push({ ll: me, name: "You" });
  const known = pts.filter(Boolean);
  return { known, gaps: pts.length - known.length, hops: hops.length };
}

function trailPacket(p, replay = false) {
  if (!map || !trails || (!replay && TR.running >= 6)) return;
  const { known, gaps, hops } = resolveTrail(p);
  const log = $("#trail-log");
  if (log) {
    const via = p.heard_from && p.heard_from !== "direct" ? ` via ${p.heard_from}` : " direct";
    log.insertAdjacentHTML("afterbegin", `<div>${hhmm(p.ts)} ${esc(p.ptype)}${esc(via)} · ${hops} hop${hops === 1 ? "" : "s"}${gaps ? ` (${gaps} not on map)` : ""}</div>`);
    while (log.children.length > 4) log.lastChild.remove();
  }
  if (known.length < 2) { if (replay) toast("None of this packet's repeaters have a location on the map"); return; }
  if (replay) map.fitBounds(known.map((k) => k.ll), { padding: [40, 40], maxZoom: 13 });
  const colour = { GRP_TXT: css("--accent"), TEXT_MSG: css("--accent"), ADVERT: css("--link"), ACK: css("--ok") }[p.ptype] || css("--warn");
  const line = L.polyline([known[0].ll], { color: colour, weight: 3, opacity: .85, className: "trail" }).addTo(trails);
  const dot = L.marker(known[0].ll, { icon: pin("dot", { size: 9, colour }), interactive: true, zIndexOffset: 500 }).addTo(trails);
  dot.bindTooltip(known.map((k) => k.name).join(" → "));
  TR.running++;
  let leg = 0, t0 = performance.now();
  const step = (now) => {
    const a = known[leg].ll, b = known[leg + 1].ll, f = Math.min(1, (now - t0) / TRAIL_MS);
    const ll = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    dot.setLatLng(ll);
    const lls = line.getLatLngs(); lls[leg + 1] = L.latLng(ll); line.setLatLngs(lls);
    if (f >= 1) {
      L.marker(b, { icon: pin("ping", { size: 22, colour, filled: false }), interactive: false, ping: true }).addTo(trails);
      leg++; t0 = now;
    }
    if (leg < known.length - 1) return requestAnimationFrame(step);
    TR.running--;
    setTimeout(() => { trails.removeLayer(line); trails.removeLayer(dot); }, 4000);
    setTimeout(() => trails.eachLayer((l) => l.options.ping && trails.removeLayer(l)), 1200);
  };
  requestAnimationFrame(step);
}

// ---------- settings ----------
async function fillFilters() {
  let f; try { f = await api("/filters"); } catch { return; }
  const form = $("#filters");
  form.sender_regex.value = (f.sender_regex || []).join("\n");
  form.text_regex.value = (f.text_regex || []).join("\n");
  form.flood.checked = !!f.flood;
  const rules = (f.sender_regex || []).length + (f.text_regex || []).length;
  S.filterSummary = `${rules} rule${rules === 1 ? "" : "s"}${f.flood ? " · floods hidden" : ""}`;
  menuValues();
}
$("#filters").onsubmit = async (e) => {
  e.preventDefault();
  const form = e.target, lines = (t) => t.value.split("\n").map((s) => s.trim()).filter(Boolean);
  try {
    const r = await api("/filters", { method: "POST", body: JSON.stringify({
      sender_regex: lines(form.sender_regex), text_regex: lines(form.text_regex), flood: form.flood.checked }) });
    toast(`Filters saved — ${r.hidden} message${r.hidden === 1 ? "" : "s"} from the last 7 days hidden`);
  } catch (err) { fail(err, "Couldn't save filters"); }
};

function fillSettings() {
  const s = S.state; if (!s) return;
  const f = $("#settings");
  f.name.value = s.name || ""; f.tx_power.value = s.tx_power ?? "";
  f.tx_power.max = s.max_tx_power || 30;
  f.lat.value = s.lat || ""; f.lon.value = s.lon || "";
  f.manual_add_contacts.checked = !!s.manual_add_contacts;
  // the Bluetooth PIN means nothing when the radio is on USB
  const pinLabel = f.ble_pin.closest("label"), usb = s.link === "usb";
  pinLabel.hidden = usb;
  if (pinLabel.nextElementSibling?.classList.contains("hint")) pinLabel.nextElementSibling.hidden = usb;
  f.auto_manage.checked = s.auto_manage !== false;
  f.ble_pin.value = "";
  f.ble_pin.placeholder = s.device?.ble_pin ? `currently fixed (${s.device.ble_pin})` : "currently random each boot";
  loadRadioSettings();
}

// Everything else the radio exposes (LoRa, telemetry, tuning, board variables like GPS).
const RS_FIELDS = { radio_freq: "radio_freq", radio_bw: "radio_bw", radio_sf: "radio_sf", radio_cr: "radio_cr",
  adv_loc_policy: "adv_loc_policy", telemetry_base: "telemetry_mode_base", telemetry_loc: "telemetry_mode_loc",
  telemetry_env: "telemetry_mode_env", path_hash_mode: "path_hash_mode", tz_offset: "tz_offset",
  airtime_factor: "airtime_factor", rx_delay: "rx_delay" };
async function loadRadioSettings() {
  let r; try { r = S.rs = await api("/radio/settings"); } catch { return; }
  const f = $("#settings");
  for (const [field, key] of Object.entries(RS_FIELDS)) if (f[field] && r[key] != null) f[field].value = r[key];
  f.multi_acks.checked = !!r.multi_acks;
  f.tz_offset.closest("label").hidden = r.tz_offset == null;   // firmware before v1.18 has no CLI
  $("#lora-unlock").checked = false; $("#lora").disabled = true;
  $("#lora-preset").value = [r.radio_freq, r.radio_bw, r.radio_sf, r.radio_cr].join(",");
  const s = S.state || {}, who = ["nobody", "allowed", "everyone"];
  const now = [
    `${s.name || ""} · PIN ${s.device?.ble_pin ? "fixed" : "random"}`,
    s.lat ? `${(+s.lat).toFixed(3)}, ${(+s.lon).toFixed(3)} · ${+r.adv_loc_policy ? "shared" : "private"}` : "not set",
    (() => { const q = r.radio_freq != null ? r : s.radio || {};
      return q.radio_freq != null ? `${q.radio_freq} SF${q.radio_sf} BW${q.radio_bw} CR${q.radio_cr} · ${s.tx_power ?? "–"} dBm` : ""; })(),
    r.telemetry_mode_base != null ? `battery ${who[r.telemetry_mode_base]} · location ${who[r.telemetry_mode_loc]} · sensors ${who[r.telemetry_mode_env]}` : "",
    `${s.manual_add_contacts ? "manual add" : "auto add"}${s.auto_manage !== false ? " · auto-manage" : ""}`,
    r.path_hash_mode != null ? `${+r.path_hash_mode ? "2-byte" : "1-byte"} hashes${r.airtime_factor != null ? ` · airtime ×${r.airtime_factor}` : ""}` : "",
  ];
  f.querySelectorAll(":scope > h2.sub").forEach((h, i) => {
    let el = h.querySelector("small.now"); if (!el) { el = document.createElement("small"); el.className = "now"; h.append(el); }
    el.textContent = now[i] || "";
  });
  const cv = r.custom || {};
  $("#gps-box").innerHTML = ("gps" in cv
    ? `<label class="check"><input id="cv-gps" type="checkbox" ${cv.gps === "1" ? "checked" : ""}> GPS on</label>
       <small class="hint">With GPS on, the radio keeps its own location up to date (the fields above are then overwritten).</small>`
    : `<small class="hint">No GPS module detected. The radio only offers GPS when one is plugged into its GPS connector at power-on.</small>`)
    + Object.keys(cv).filter((k) => k !== "gps").map((k) => `<label>${esc(k)} <input data-cv="${esc(k)}" value="${esc(cv[k])}"></label>`).join("");
}
$("#lora-unlock").onchange = (e) => ($("#lora").disabled = !e.target.checked);
$("#lora-preset").onchange = (e) => {
  if (!e.target.value) return;
  const [fr, bw, sf, cr] = e.target.value.split(","), f = $("#settings");
  f.radio_freq.value = fr; f.radio_bw.value = bw; f.radio_sf.value = sf; f.radio_cr.value = cr;
};
$("#settings").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, body = {};
  if (f.name.value && f.name.value !== S.state.name) body.name = f.name.value;
  if (f.tx_power.value && +f.tx_power.value !== S.state.tx_power) body.tx_power = +f.tx_power.value;
  if (f.lat.value && f.lon.value && (+f.lat.value !== S.state.lat || +f.lon.value !== S.state.lon)) { body.lat = +f.lat.value; body.lon = +f.lon.value; }
  if (f.manual_add_contacts.checked !== !!S.state.manual_add_contacts) body.manual_add_contacts = f.manual_add_contacts.checked;
  if (f.auto_manage.checked !== (S.state.auto_manage !== false)) body.auto_manage = f.auto_manage.checked;
  if (f.ble_pin.value) body.ble_pin = +f.ble_pin.value;
  const r = S.rs;
  if (r) {
    const num = (k) => (f[k].value === "" ? null : +f[k].value);
    if (!$("#lora").disabled) {
      const lora = ["radio_freq", "radio_bw", "radio_sf", "radio_cr"].map(num);
      if (lora.some((v, i) => v !== r[["radio_freq", "radio_bw", "radio_sf", "radio_cr"][i]])) {
        if (lora.includes(null)) return toast("Fill in all four LoRa values", "err");
        [body.radio_freq, body.radio_bw, body.radio_sf, body.radio_cr] = lora;
      }
    }
    for (const k of ["adv_loc_policy", "telemetry_base", "telemetry_loc", "telemetry_env", "path_hash_mode", "tz_offset", "airtime_factor", "rx_delay"])
      if (num(k) != null && num(k) !== r[RS_FIELDS[k]]) body[k] = num(k);
    if (f.multi_acks.checked !== !!r.multi_acks) body.multi_acks = f.multi_acks.checked ? 1 : 0;
    const custom = {};
    const gps = $("#cv-gps");
    if (gps && (gps.checked ? "1" : "0") !== r.custom.gps) custom.gps = gps.checked ? "1" : "0";
    f.querySelectorAll("[data-cv]").forEach((i) => { if (i.value !== r.custom[i.dataset.cv]) custom[i.dataset.cv] = i.value; });
    if (Object.keys(custom).length) body.custom = custom;
  }
  if (!Object.keys(body).length) return toast("Nothing changed");
  const btn = f.querySelector("button.primary"); btn.disabled = true;
  try { S.state = { ...S.state, ...(await api("/settings", { method: "POST", body: JSON.stringify(body) })) }; renderRadio(); fillSettings(); toast(`Saved to radio: ${Object.keys(body).length} setting${Object.keys(body).length === 1 ? "" : "s"}`); }
  catch (err) { fail(err, "Couldn't save"); }
  finally { btn.disabled = false; }
};

// ---------- layout: keep the composer above the iOS keyboard ----------
const setKb = () => {
  const vv = window.visualViewport; if (!vv) return;
  // keyboard height = layout viewport minus visible part; tiny values are rounding noise
  let kb = Math.round(window.innerHeight - vv.height - vv.offsetTop);
  if (kb < 40) kb = 0;
  document.documentElement.style.setProperty("--kb", kb + "px");
  if (kb && ["dm", "chan"].includes(S.route[0]) && document.activeElement === text) scroller().scrollTop = 1e9;
};
window.visualViewport?.addEventListener("resize", setKb);
// iOS/iPadOS leave the page scrolled up after the keyboard closes, pushing the
// fixed composer off-screen. Put everything back once it's gone.
text.addEventListener("blur", () => setTimeout(() => {
  window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0;
  setKb();
}, 150));
text.addEventListener("focus", () => setTimeout(setKb, 300));
window.visualViewport?.addEventListener("scroll", setKb);
// The page is padded to clear the composer, so when it grows (first shown, the
// reply bar, a second line of text) stay at the bottom if that's where you were.
new ResizeObserver(([e]) => {
  const stay = document.body.classList.contains("in-thread") && nearBottom();
  document.documentElement.style.setProperty("--composer-h", e.target.offsetHeight + "px");
  if (stay) scroller().scrollTop = 1e9;
}).observe($("#composer"));

// ---------- theme ----------
// Mode (System/Light/Dark) and colour theme are separate: every theme has a
// light and a dark set in style.css. Swatches: light bg, accent, link, dark bg, dark accent.
const PALETTES = [
  { id: "", name: "Kanagawa", sw: ["#fbfaf7", "#c84053", "#4d699b", "#16161d", "#e46876"] },
  { id: "nord", name: "Nord", sw: ["#eceff4", "#5e81ac", "#4a6c94", "#2e3440", "#88c0d0"] },
  { id: "gruvbox", name: "Gruvbox", sw: ["#fbf1c7", "#af3a03", "#076678", "#282828", "#fe8019"] },
  { id: "solarized", name: "Solarized", sw: ["#fdf6e3", "#268bd2", "#6c71c4", "#002b36", "#2aa198"] },
  { id: "contrast", name: "High contrast", sw: ["#ffffff", "#0040dd", "#000000", "#000000", "#ffd400"] },
];
const darkMq = matchMedia("(prefers-color-scheme: dark)");
const stored = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
let themePref = stored("theme", "system"), palettePref = stored("palette", "");
$("#palettes").innerHTML = PALETTES.map((p) => `<button type="button" data-palette="${p.id}" aria-pressed="false">
  <span class="sw">${p.sw.map((c) => `<i style="background:${c}"></i>`).join("")}</span>${p.name}</button>`).join("");
function applyTheme(t = themePref, pal = palettePref) {
  themePref = t; palettePref = pal;
  const root = document.documentElement;
  if (t === "light" || t === "dark") root.dataset.theme = t; else delete root.dataset.theme;
  if (pal) root.dataset.palette = pal; else delete root.dataset.palette;
  try {
    t === "system" ? localStorage.removeItem("theme") : localStorage.setItem("theme", t);
    pal ? localStorage.setItem("palette", pal) : localStorage.removeItem("palette");
  } catch { /* private mode */ }
  document.querySelectorAll("#theme button").forEach((b) => b.classList.toggle("on", b.dataset.theme === t));
  document.querySelectorAll("#palettes button").forEach((b) => {
    const on = b.dataset.palette === pal; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on);
  });
  const bg = css("--bg");
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", bg));
  if (["signal", "radio"].includes(S.route[0])) loadStats();   // charts take their colours at draw time
  if (typeof menuValues === "function") menuValues();
  restyleBaseMaps();
  if (S.route[0] === "map" && map) showMap();
}
$("#theme").onclick = (e) => { const t = e.target.dataset.theme; if (t) applyTheme(t); };
const pvSeg = () => document.querySelectorAll("#link-previews button").forEach((b) => b.classList.toggle("on", b.dataset.pvMode === pvMode()));
$("#link-previews")?.addEventListener("click", (e) => { const m = e.target.dataset.pvMode; if (m) { lsSet("link-previews", m); pvSeg(); } });
pvSeg();
$("#palettes").onclick = (e) => { const b = e.target.closest("[data-palette]"); if (b) applyTheme(themePref, b.dataset.palette); };
darkMq.addEventListener?.("change", () => { if (themePref === "system") applyTheme(); });
applyTheme();

// Charts are drawn at a fixed width: follow rotation / window resizes.
window.addEventListener("resize", debounce(() => {
  for (const [id, u] of Object.entries(charts)) { const el = $(id); if (el?.clientWidth) u.setSize({ width: el.clientWidth, height: 180 }); }
}, 200));

// ---------- data widgets: tiles, bars, small histograms ----------
const ovTile = ([k, val, sub = "", tone = ""]) =>
  `<div class="ov-tile ${tone}"><div class="k">${esc(k)}</div><div class="v">${esc(val)}</div><div class="s">${esc(sub)}</div></div>`;
function ovBars(rows, cls = "") {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return rows.map((r) => `<div class="ov-bar ${cls}"><span class="nm">${r.label}</span><span class="tr"><i style="width:${Math.round(100 * r.count / max)}%"></i></span><span class="n">${r.n}</span></div>`).join("");
}
function ovHist(vals, labels, cls = () => "") {
  const max = Math.max(1, ...vals);
  return `<div class="ov-hist">${vals.map((x, i) => `<i class="${cls(i)}" style="height:${Math.round(100 * x / max)}%" title="${esc(labels[i])}: ${x}"></i>`).join("")}</div>
      <div class="ov-lbl">${labels.map((l) => `<span>${esc(l)}</span>`).join("")}</div>`;
}
function durText(x) { return x >= 86400 ? `${Math.floor(x / 86400)}d ${Math.floor(x % 86400 / 3600)}h` : `${Math.floor(x / 3600)}h ${Math.floor(x % 3600 / 60)}m`; }
const toneOf = (snr) => snr == null ? "" : ({ "q-good": "ok", "q-ok": "warn", "q-bad": "bad" })[snrGrade(snr).cls] || "";
const hhmmss = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
// A path's hops as hex, kept short: "43·56·40·…·DD".
function shortPath(path, n) {
  if (!path || !n) return "";
  const w = Math.max(2, Math.round(path.length / n)), hops = path.toUpperCase().match(new RegExp(`.{1,${w}}`, "g")) || [];
  return (hops.length > 4 ? [...hops.slice(0, 3), "…", hops.at(-1)] : hops).join("·");
}

// The live value at the right of each Signal and Radio menu row.
function menuValues() {
  const s = S.state || {}, L = s.latest || {}, r = s.radio || {}, st = S.stats, h = st?.health;
  const v = L.battery?.level ? L.battery.level / 1000 : null;
  const vals = {
    battery: v ? `${cellPct(v, battType(s.public_key))}% · ${v.toFixed(2)} V` : "",
    settings: [s.name, s.tx_power != null && `${s.tx_power} dBm`, r.radio_sf && `SF${r.radio_sf}`].filter(Boolean).join(" · "),
    notify: S.state ? `${(s.notify_channels || []).length} channel${(s.notify_channels || []).length === 1 ? "" : "s"}${s.notify_offline !== false ? " · offline on" : ""}` : "",
    batteries: S.bwSummary || "",
    filters: S.filterSummary || "",
    appearance: `${PALETTES.find((x) => x.id === palettePref)?.name || "Kanagawa"} · ${themePref}`,
    maintenance: L.core?.uptime_secs ? `up ${durText(L.core.uptime_secs)}` : "",
    about: s.version ? (s.update_available ? `v${s.update_available} out` : `v${s.version}`) : "",
    placement: h?.best?.name ? `best ${h.best.name} ${fmtDb(h.best.snr_avg)}` : "",
    charts: h ? [h.err_pct != null && `err ${h.err_pct}%`, h.tx_pct_last_hour != null && `air ${h.tx_pct_last_hour}%`].filter(Boolean).join(" · ") : "",
    heard: st ? `${st.neighbours.filter((n) => !["direct", "?"].includes(n.name)).length} repeaters` : "",
    packets: st?.hourly?.length && st.hourly.at(-1).pkts_per_min != null ? `${st.hourly.at(-1).pkts_per_min}/min` : "",
  };
  document.querySelectorAll("[data-mv]").forEach((el) => (el.textContent = vals[el.dataset.mv] || ""));
}

// ---------- About and updates ----------
// The bridge checks GitHub for a newer release every 12 h (/api/update). A new one
// shows as a pill at the front of the status strip until it's installed or skipped.
const updateToShow = () => { const u = S.state?.update_available; return u && lsGet("skip-update") !== u ? u : null; };
const UPDATE_CMD = {
  script: "cd meshcore-companion && git pull && ./install.sh",
  docker: "cd meshcore-companion && git pull && docker compose up -d --build",
};
// Once per new version: say it updated, and point at what's new.
function noteUpdated() {
  const v = S.state?.version; if (!v) return;
  const seen = lsGet("seen-version");
  if (seen && seen !== v) toast(`Updated to v${v} · Radio → About for what's new`);
  lsSet("seen-version", v);
}
async function loadAbout(force = false) {
  const el = $("#about"), my = nav;
  let u;
  try { u = force ? await api("/update/check", { method: "POST" }) : await api("/update"); }
  catch (e) { if (my === nav) el.innerHTML = `<p class="empty">Couldn't reach the bridge: ${esc(e.message || e)}</p>`; return; }
  if (my !== nav) return;
  if (u.newer !== !!S.state?.update_available) { S.state = { ...S.state, update_available: u.newer ? u.latest : null }; renderStrip(); menuValues(); }
  const when = (iso) => iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
  const cmd = UPDATE_CMD[u.method] || UPDATE_CMD.script;
  const rows = [
    ["This install", `v${esc(u.current)}`],
    ["Latest release", u.latest ? `v${esc(u.latest)}${u.published ? ` <span class="muted">· ${when(u.published)}</span>` : ""}` : "–"],
    ["Installed with", u.method === "docker" ? "Docker" : "install.sh"],
    ["Last checked", !u.enabled ? "off (UPDATE_CHECK=0)" : u.checked ? `${ago(u.checked * 1000) === "now" ? "just now" : ago(u.checked * 1000) + " ago"}${u.error ? ` <span class="q-ok-t">· failed: ${esc(u.error)}</span>` : ""}` : "not yet"],
  ];
  const status = !u.enabled ? `<p class="hint">Update checks are off on this bridge.</p>`
    : u.newer ? `<div class="upd-box"><b>v${esc(u.latest)} is out.</b> You're on v${esc(u.current)}.</div>`
    : u.latest ? `<p class="hint"><span class="pill up">Up to date</span></p>` : "";
  el.innerHTML = `${status}
    <h2 class="sub">Version</h2>
    <dl class="about-kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    ${u.newer ? `<h2 class="sub">How to update</h2>
      <p class="hint">On the machine that runs the bridge${u.method === "docker" ? "" : " (e.g. the Pi)"}:</p>
      <div class="cmd"><code class="sel">${esc(cmd)}</code><button class="btn sm" id="copy-cmd">Copy</button></div>
      <p class="hint">Your radio, pairing, messages and settings are kept. The radio link drops for about 30 s, then reopen the app.</p>` : ""}
    ${u.notes ? `<h2 class="sub">${u.newer ? "What's new" : "This release"} <small>v${esc(u.latest)}</small></h2><pre class="notes">${esc(u.notes)}</pre>` : ""}
    <div class="row-actions">
      ${u.url ? `<a class="btn" href="${esc(u.url)}" target="_blank" rel="noopener">Release on GitHub</a>` : ""}
      ${u.enabled ? `<button class="btn" id="check-now">Check now</button>` : ""}
      ${u.newer ? (lsGet("skip-update") === u.latest ? `<button class="btn" id="unskip">Show the reminder again</button>` : `<button class="btn" id="skip-upd">Skip this version</button>`) : ""}
    </div>`;
  $("#copy-cmd")?.addEventListener("click", async (e) => {
    try { await navigator.clipboard.writeText(cmd); e.target.textContent = "Copied"; } catch { toast("Select the command and copy it"); }
  });
  $("#check-now")?.addEventListener("click", (e) => { e.target.disabled = true; e.target.textContent = "Checking…"; loadAbout(true); });
  $("#skip-upd")?.addEventListener("click", () => { lsSet("skip-update", u.latest); renderStrip(); loadAbout(); toast(`Hidden until the next release after v${u.latest}`); });
  $("#unskip")?.addEventListener("click", () => { lsSet("skip-update", null); renderStrip(); loadAbout(); });
}

// ---------- Signal: overview ----------
// This radio over the last hour, then the mesh as heard over the chosen range: who
// carries the traffic, how far it travels, how well it arrives, where people talk.
function renderOverview(st) {
  const s = S.state || {}, L = s.latest || {}, o = st.overview, h = st.health;
  if (!o) { $("#overview").innerHTML = ""; return; }
  const v = L.battery?.level ? L.battery.level / 1000 : null, pct = v ? cellPct(v, battType(s.public_key)) : null;
  const up = L.core?.uptime_secs, dur = durText;
  const errTone = h.err_pct == null ? "" : h.err_pct < 20 ? "ok" : h.err_pct < 40 ? "warn" : "bad";
  const tiles = [
    ["Uptime", up ? dur(up) : "–", `queue ${L.core?.queue_len ?? "–"}`, ""],
    ["Battery", v ? `${v.toFixed(2)} V` : "–", pct != null ? `${pct}%` : "", pct == null ? "" : pct < 20 ? "bad" : pct < 40 ? "warn" : "ok"],
    ["Noise floor", h.noise_floor != null ? `${h.noise_floor}` : "–", "dBm", ""],
    ["Airtime", h.tx_pct_last_hour != null ? `${h.tx_pct_last_hour}%` : "–", "last hour · limit 10%", (h.tx_pct_last_hour ?? 0) >= 10 ? "bad" : ""],
    ["Received", L.packets?.recv != null ? L.packets.recv.toLocaleString() : "–", L.packets ? `flood ${L.packets.flood_rx ?? "–"} · direct ${L.packets.direct_rx ?? "–"}` : "", ""],
    ["RX errors", h.err_pct != null ? `${h.err_pct}%` : "–", "last hour", errTone],
  ];
  const bars = ovBars, hist = ovHist;
  const hopRows = st.hops.slice(0, 7);
  const snrLbl = ["<−10", "−10", "−5", "0", "+5", "+10"], snrCls = (i) => i < 2 ? "q-bad" : i < 3 ? "q-ok" : "q-good";
  const range = { "1h": "1 h", "6h": "6 h", "24h": "24 h", "7d": "7 days" }[S.range] || S.range;
  $("#overview").innerHTML = `
    <section class="ov-sec"><h3>This radio <small>last hour</small></h3><div class="ov-tiles">${tiles.map(ovTile).join("")}</div></section>
    <section class="ov-sec"><h3>Busiest repeaters <small>share of paths · ${esc(range)}</small></h3>${bars(o.busiest.map((b) => ({
      label: `<code>${esc(b.hop.toUpperCase())}</code>${b.name?.endsWith("?") ? `<span title="Several repeaters share this hop ID; this is a best guess">${esc(b.name.slice(0, -1))} <small class="muted">(guess)</small></span>` : esc(b.name || "unknown")}`, count: b.count, n: `${b.pct}%` })))
      || `<p class="hint">No paths heard yet.</p>`}</section>
    <section class="ov-sec ov-cols">
      <div><h3>Hops travelled</h3>${hist(hopRows.map((x) => x.count), hopRows.map((x) => String(x.hops)))}</div>
      <div><h3>SNR of every copy</h3>${hist(o.snr_buckets, snrLbl, snrCls)}</div>
    </section>
    <section class="ov-sec"><h3>Channel messages <small>${esc(range)}</small></h3>${bars(o.channels.map((c) => ({
      label: esc(c.name || `Channel ${c.peer}`), count: c.count, n: c.count })), "chan") || `<p class="hint">No channel messages in this range.</p>`}</section>`;
}

// ---------- mute ----------
// A muted chat still receives everything; it just sends no push (mentions included)
// and stays out of the app badge. The bridge keeps the list, so it holds on every device.
const convOf = (kind, peer) => S.convs.find((c) => c.kind === kind && c.peer === peer);
const BELL = "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a2 2 0 0 0 3.4 0";
const BELL_OFF = "M6 8a6 6 0 0 1 9.3-5M18 8c0 7 3 9 3 9H9M13.7 21a2 2 0 0 1-3.4 0M3 3l18 18";
function syncMuteBtn() {
  const [kind, peer] = S.route, b = $("#mute-btn");
  if (!["dm", "chan"].includes(kind)) return;
  const until = convOf(kind, peer)?.muted_until, on = until != null;
  b.classList.toggle("on", on);
  b.querySelector("path").setAttribute("d", on ? BELL_OFF : BELL);
  b.title = on ? (until === 0 ? "Muted" : `Muted until ${new Date(until).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}`) : "Mute this chat";
  b.setAttribute("aria-label", b.title);
}
async function setMute(kind, peer, until) {
  try {
    const r = await api("/mute", { method: "POST", body: JSON.stringify({ kind, peer, until }) });
    const c = convOf(kind, peer); if (c) c.muted_until = r.muted_until;
    setBadge(r.badge); syncMuteBtn(); loadConvsSoon();
    toast(until == null ? "Unmuted" : until === 0 ? "Muted until you unmute it" : `Muted until ${new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
  } catch (err) { fail(err, "Couldn't change mute"); }
}
function muteSheet(kind = S.route[0], peer = S.route[1]) {
  if (!["dm", "chan"].includes(kind)) return;
  const until = convOf(kind, peer)?.muted_until, name = kind === "chan" ? chanName(peer) : contactName(peer);
  showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${until != null ? "Muted" : "Mute"} ${esc(name)}</h3>
    <p class="hint">Messages still arrive and are kept. A muted chat sends no notifications, mentions of you included, and doesn't count towards the app badge.${until != null ? (until === 0 ? " Muted until you unmute it." : ` Muted until ${esc(new Date(until).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))}.`) : ""}</p>
    <div class="mute-opts">${[["1 h", 3600e3], ["8 h", 8 * 3600e3], ["1 week", 7 * 86400e3], ["Always", 0]].map(([l, ms]) =>
      `<button type="button" class="btn" data-mute="${ms}">${l}</button>`).join("")}</div>
    ${until != null ? `<div class="actions"><button type="button" class="btn primary" id="unmute">Unmute</button></div>` : ""}`);
  $("#sheet-body").querySelectorAll("[data-mute]").forEach((b) => (b.onclick = () => {
    $("#sheet").close(); setMute(kind, peer, +b.dataset.mute ? Date.now() + +b.dataset.mute : 0);
  }));
  $("#unmute")?.addEventListener("click", () => { $("#sheet").close(); setMute(kind, peer, null); });
}
$("#mute-btn").onclick = () => muteSheet();

// ---------- go anywhere (Ctrl/⌘+K) ----------
// Type part of any chat, person, repeater, page, action or theme and press enter.
// Scoring follows meshcore-tui's finder (MIT): each letter in order scores, more where a
// word starts and more again in a run, less for every letter skipped; the best placing wins.
const FZ = { letter: 2, word: 8, first: 4, run: 6, gap: 1, whole: 20 };
function fuzzy(q, t) {
  q = [...q.toLowerCase()]; t = [...t.toLowerCase()];
  const n = q.length, l = t.length, none = -1e9;
  if (!n || n > l) return null;
  const isWord = (c) => /[\p{L}\p{N}]/u.test(c);
  const bonus = (j) => FZ.letter + (j === 0 || !isWord(t[j - 1]) ? FZ.word : 0) + (j === 0 ? FZ.first : 0);
  const best = Array.from({ length: n }, () => new Array(l).fill(none)), from = Array.from({ length: n }, () => new Array(l).fill(-1));
  for (let j = 0; j < l; j++) if (t[j] === q[0]) best[0][j] = bonus(j) - Math.floor(j * FZ.gap / 2);
  for (let i = 1; i < n; i++) {
    let run = none, runAt = -1;
    for (let j = 0; j < l; j++) {
      if (j >= 2) {
        run -= FZ.gap;
        const p = best[i - 1][j - 2];
        if (p > none && p - FZ.gap > run) { run = p - FZ.gap; runAt = j - 2; }
      }
      if (j === 0 || t[j] !== q[i]) continue;
      let sc = run, k = runAt;
      const p = best[i - 1][j - 1];
      if (p > none && p + FZ.run >= sc) { sc = p + FZ.run; k = j - 1; }
      if (k >= 0) { best[i][j] = sc + bonus(j); from[i][j] = k; }
    }
  }
  let top = none, end = -1;
  best[n - 1].forEach((b, j) => { if (b > top) { top = b; end = j; } });
  if (end < 0) return null;
  if (n === l) top += FZ.whole;
  const at = new Array(n);
  for (let i = n - 1; i >= 0; i--) { at[i] = end; end = from[i][end]; }
  return { score: top, at };
}
const markHits = (label, at) => { const set = new Set(at); return [...label].map((c, i) => set.has(i) ? `<mark>${esc(c)}</mark>` : esc(c)).join(""); };

const RECENT_KEY = "finder-recent";
const recentIds = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch { return []; } };
function finderTargets() {
  const t = [];
  const add = (group, label, sub, kind, go, id = `${group}:${label}`) => t.push({ group, label, sub, kind, go, id });
  for (const c of S.convs) {
    const name = c.kind === "chan" ? chanName(c.peer) : c.name || contactName(c.peer);
    add("Chats", name, c.last_text ? `${c.last_sender && c.kind === "chan" ? c.last_sender + ": " : ""}${c.last_text}` : "", c.kind === "chan" ? "channel" : "chat", () => (location.hash = `#/${c.kind}/${c.peer}`), `${c.kind}:${c.peer}`);
  }
  for (const [i, n] of Object.entries(S.state?.channels || {}))
    if (!convOf("chan", i)) add("Chats", n, "no messages yet", "channel", () => (location.hash = `#/chan/${i}`), `chan:${i}`);
  for (const c of S.contacts) {
    const kind = TYPES[c.type] || "contact";
    add(c.type === 2 || c.type === 3 ? "Repeaters and rooms" : "People", c.name, `${routeText(c)}${c.last_advert ? ` · advert ${ago(c.last_advert * 1000)} ago` : ""}`, kind, () => (location.hash = `#/contact/${c.public_key}`), `contact:${c.public_key}`);
  }
  const pages = [["Chats", "#/chats"], ["Contacts", "#/contacts"], ["Map", "#/map"], ["Signal · overview", "#/signal"], ["Placement mode", "#/placement"],
    ["Signal · charts", "#/signal/charts"], ["Signal · who you hear", "#/signal/heard"], ["Signal · live packets", "#/signal/packets"],
    ["Radio", "#/radio"], ["Radio · settings", "#/radio/settings"], ["Radio · battery", "#/radio/battery"], ["Radio · notifications", "#/radio/notify"],
    ["Radio · repeater batteries", "#/radio/batteries"], ["Radio · spam filters", "#/radio/filters"], ["Radio · appearance", "#/radio/appearance"], ["Radio · maintenance", "#/radio/maintenance"]];
  for (const [label, hash] of pages) add("Pages", label, "", "page", () => (location.hash = hash));
  if (["dm", "chan"].includes(S.route[0])) {
    const [k, p] = S.route, muted = convOf(k, p)?.muted_until != null;
    add("Actions", muted ? "Unmute this chat" : "Mute this chat", k === "chan" ? chanName(p) : contactName(p), "action", () => (muted ? setMute(k, p, null) : muteSheet(k, p)), "act:mute");
  }
  add("Actions", "Send an advert", "zero-hop, to nodes that hear you directly", "action", () => api("/advert", { method: "POST" }).then(() => toast("Advert sent"), fail), "act:advert");
  add("Actions", "Scan a QR code", "add a contact or a channel", "action", () => scanQr(), "act:scan");
  add("Actions", "My QR code", "let someone add you", "action", () => $("#my-qr").click(), "act:myqr");
  for (const p of PALETTES) add("Themes", `${p.name} theme`, "colours", "theme", () => applyTheme(themePref, p.id), `theme:${p.id}`);
  for (const m of ["system", "light", "dark"]) add("Themes", `${m[0].toUpperCase() + m.slice(1)} mode`, "", "theme", () => applyTheme(m, palettePref), `mode:${m}`);
  return t;
}
const FD = { all: [], shown: [], sel: 0 };
function finderRender() {
  const q = $("#fd-q").value.trim();
  let rows;
  if (!q) {
    const rec = recentIds(), byId = new Map(FD.all.map((x) => [x.id, x]));
    rows = rec.map((id) => byId.get(id)).filter(Boolean).map((x) => ({ ...x, group: "Recent", at: [] }));
    if (!rows.length) rows = FD.all.filter((x) => x.group === "Chats").slice(0, 8).map((x) => ({ ...x, at: [] }));
  } else {
    const seen = new Set();
    rows = FD.all.map((x) => { const f = fuzzy(q, x.label); return f && { ...x, score: f.score, at: f.at }; }).filter(Boolean)
      .sort((a, b) => b.score - a.score || a.label.length - b.label.length)
      .filter((x) => !seen.has(x.id) && seen.add(x.id)).slice(0, 40);
    const tag = q.match(/^#[\p{L}\p{N}_-]{2,30}$/u);
    if (tag && !Object.values(S.state?.channels || {}).some((n) => n.toLowerCase() === q.toLowerCase()))
      rows.unshift({ group: "Actions", label: `Join ${q}`, sub: "public hashtag channel", kind: "join", at: [], id: `join:${q}`,
        go: () => api("/channels", { method: "POST", body: JSON.stringify({ name: q }) }).then(async (r) => { await refreshState(); toast(`Joined ${q}`); location.hash = `#/chan/${r.idx}`; }, (e) => fail(e, "Couldn't join")) });
  }
  FD.shown = rows; FD.sel = Math.min(FD.sel, Math.max(0, rows.length - 1));
  let last = "";
  $("#fd-list").innerHTML = rows.map((x, i) => {
    const g = !q && x.group !== last ? `<div class="fd-group">${esc(x.group)}</div>` : "";   // search results are ranked, not grouped
    last = x.group;
    return `${g}<button type="button" class="fd-item" role="option" id="fd-${i}" data-i="${i}" aria-selected="${i === FD.sel}">
      <span class="t"><span>${markHits(x.label, x.at)}</span>${x.sub ? `<small>${esc(x.sub)}</small>` : ""}</span><span class="k">${esc(x.kind)}</span></button>`;
  }).join("") || `<p class="fd-empty">Nothing matches "${esc(q)}".</p>`;
  $("#fd-q").setAttribute("aria-activedescendant", rows.length ? `fd-${FD.sel}` : "");
}
function finderGo(i) {
  const x = FD.shown[i]; if (!x) return;
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([x.id, ...recentIds().filter((id) => id !== x.id)].slice(0, 12))); } catch { /* private mode */ }
  $("#finder").close();
  x.go();
}
function openFinder() {
  if ($("#sheet").open) $("#sheet").close();
  FD.all = finderTargets(); FD.sel = 0;
  $("#fd-q").value = "";
  if (!$("#finder").open) $("#finder").showModal();
  finderRender(); $("#fd-q").focus();
}
$("#find-btn").onclick = openFinder;
$("#fd-q").addEventListener("input", () => { FD.sel = 0; finderRender(); });
$("#fd-q").addEventListener("keydown", (e) => {
  const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (move) {
    e.preventDefault();
    FD.sel = Math.min(Math.max(FD.sel + move, 0), FD.shown.length - 1); finderRender();
    $(`#fd-${FD.sel}`)?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") { e.preventDefault(); finderGo(FD.sel); }
  else if (e.key === "Escape") { e.preventDefault(); $("#finder").close(); }   // a search box would only clear itself
});
$("#fd-list").addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (b) finderGo(+b.dataset.i); });
$("#finder").addEventListener("click", (e) => { if (e.target === $("#finder")) $("#finder").close(); });   // the backdrop
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#finder").open ? $("#finder").close() : openFinder(); }
});

// ---------- boot ----------
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => { /* offline cache is optional */ });
(async () => {
  // Paint from the saved copy first; the bridge (on a busy Pi it can stall for
  // seconds) is asked for everything at once, in the background.
  const [st, ct] = await Promise.all([peek("/state"), peek("/contacts")]);
  if (st && !S.state) S.state = st;
  if (ct && !S.contacts.length) S.contacts = ct;
  const gate = authGate();
  if (!snapOn()) await gate;   // sign-in on: nothing shows before the passkey
  go();
  connectStream();
  refreshState().catch(() => {});
  refreshContacts(true).catch(() => {});
  syncPush();
  if (!lsGet("tour-v1") && !/^#\/enroll\//.test(location.hash)) setTimeout(() => runTour(), 800);
  api("/packets?limit=1").then((r) => { if (r[0] && !S.tick) setTicker(r[0]); }, () => {});
})();

// ---------- protected signing key (signing.js, SIGNING.md "Version 2") ----------
// The key only exists decrypted in this page, for one signature, after a passkey
// or passphrase unlock. The bridge stores the encrypted key file and nothing else.
const SG = window.MCSign;

// Ask which secret unlocks the key file. Resolves { slot, secret } or null.
function unlockPrompt(kf, title = "Unlock your signing key") {
  return new Promise((resolve) => {
    const pk = kf.slots.filter((s) => s.type === "passkey" && s.rp_id === location.hostname);
    const pp = kf.slots.find((s) => s.type === "passphrase");
    const rc = kf.slots.find((s) => s.type === "recovery");
    showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${esc(title)}</h3>
      ${pk.length ? `<div class="actions"><button type="button" class="btn primary" id="ul-pk">Use passkey</button></div>` : ""}
      ${pp ? `<form id="ul-pp"><label>Passphrase <input name="pw" type="password" autocomplete="current-password" required></label>
        <button class="btn${pk.length ? "" : " primary"}">Unlock</button></form>` : ""}
      ${rc ? `<details><summary>Use the recovery code</summary><form id="ul-rc"><label>Recovery code
        <input name="code" autocapitalize="characters" spellcheck="false" required></label><button class="btn">Unlock</button></form></details>` : ""}
      <div class="actions"><button type="button" class="btn" id="ul-no">Cancel</button></div>`, { noClose: true });
    let settled = false;
    const done = (v) => { if (settled) return; settled = true; $("#sheet").close(); resolve(v); };
    $("#ul-no").onclick = () => done(null);
    $("#sheet").addEventListener("cancel", () => done(null), { once: true });
    if (pk.length) $("#ul-pk").onclick = async () => {
      for (const slot of pk) {
        try { return done({ slot, secret: { prf: await SG.passkeyPrf(slot.cred_id, SG.unb64u(slot.prf_salt)) } }); }
        catch (e) { if (slot === pk[pk.length - 1]) toast(e.message || "Passkey cancelled", "err"); }
      }
    };
    if (pp) $("#ul-pp").onsubmit = (e) => { e.preventDefault(); done({ slot: pp, secret: { passphrase: e.target.pw.value } }); };
    if (rc) $("#ul-rc").onsubmit = (e) => {
      e.preventDefault();
      try { done({ slot: rc, secret: { recovery: SG.recoveryFromText(e.target.code.value) } }); }
      catch (err) { fail(err); }
    };
  });
}

async function unlockSeed(kf, title) {
  const u = await unlockPrompt(kf, title);
  if (!u) return null;
  return SG.unwrapSlot(kf, u.slot, await SG.slotIkm(u.slot, u.secret));
}

// Sign a channel post. null = no protected key (bridge signs with the radio, if
// allowed); false = the user cancelled; else { ts, keyid, sig } for /api/send.
async function signV2(chanIdx, body) {
  const st = await api("/signing");
  if (!st.keyfile) return null;
  const u = await unlockPrompt(st.keyfile, "Sign this post");
  if (!u) return false;
  const ts = Math.floor(Date.now() / 1000);
  const msg = await SG.canonicalV2(body, st.channels[chanIdx] ?? "", ts, st.radio_pub);
  const sig = await SG.unlockAndSign(st.keyfile, u.slot, u.secret, msg);
  return { ts, keyid: st.keyfile.pub.slice(0, 16), sig: SG.b2hex(sig) };
}

async function putKeyfile(kf, oldSeed = null) {
  let proof = null;
  if (oldSeed) {
    const ts = Math.floor(Date.now() / 1000);
    proof = { ts, sig: SG.b2hex(await SG.signWith(oldSeed, SG.updateInput(SG.hex2b(kf.pub), ts))) };
  }
  return api("/signing/keyfile", { method: "PUT", body: JSON.stringify({ keyfile: kf, proof }) });
}

const fingerprint = (pub) => pub.slice(0, 16).match(/..../g).join(" ");

async function loadSigning() {
  const box = $("#signing");
  let st;
  try { st = await api("/signing"); } catch (e) { box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; return; }
  const kf = st.keyfile;
  const label = { passkey: "Passkey", passphrase: "Passphrase", recovery: "Recovery code" };
  box.innerHTML = kf ? `
    <p>Signed posts use a key that only unlocks with your passkey or passphrase. Your radio alone can't sign as you.</p>
    <p><b>Key</b> <code>${fingerprint(kf.pub)}</code><br><small class="hint">Read this out when someone pins your key in person.</small></p>
    <h2 class="sub">Unlocks with</h2>
    <ul class="plain">${kf.slots.map((s) => `<li>${label[s.type]}${s.rp_id && s.rp_id !== location.hostname ? ` <small>(${esc(s.rp_id)})</small>` : ""}</li>`).join("")}</ul>
    <div class="row-actions">
      <button class="btn" id="sg-add-pk">Add a passkey</button>
      <button class="btn" id="sg-add-pp">${kf.slots.some((s) => s.type === "passphrase") ? "Change passphrase" : "Add a passphrase"}</button>
      <button class="btn" id="sg-dl">Download key file</button>
      <button class="btn danger" id="sg-revoke">Revoke this key</button>
    </div>
    <small class="hint">The key file is encrypted. meshcore-tui and other apps can use it with your passphrase or a YubiKey passkey.</small>`
  : `<p>Right now your radio signs your posts with its own key. Anyone who can reach the radio, or has it, can sign as you.</p>
    <p>Set up a protected key: it only unlocks with a passkey (Face ID, Bitwarden, YubiKey) or a long passphrase, every time you sign.</p>
    <div class="row-actions"><button class="btn primary" id="sg-setup">Set up signing key</button></div>`;
  if (!kf) { $("#sg-setup").onclick = setupSigning; return; }
  $("#sg-add-pk").onclick = () => editSlots(kf, "passkey");
  $("#sg-add-pp").onclick = () => editSlots(kf, "passphrase");
  $("#sg-dl").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(kf, null, 2)], { type: "application/json" }));
    a.download = "meshcore-signing-key.json"; a.click();
  };
  $("#sg-revoke").onclick = async () => {
    if (!await confirmSheet("Revoke this signing key?", "Tells everyone listening that this key is no longer yours. Use it if your passphrase or key file leaked. You'll need to set up a new key, and people who pinned you will need to pin the new one.", "Revoke", true)) return;
    try {
      const seed = await unlockSeed(kf, "Unlock to revoke"); if (!seed) return;
      const pkt = await SG.revocationPacket(seed, SG.hex2b(kf.pub), Math.floor(Date.now() / 1000)); seed.fill(0);
      await api("/signing/revoke", { method: "POST", body: JSON.stringify({ packet: SG.b2hex(pkt) }) });
      toast("Key revoked and announced on every channel"); loadSigning();
    } catch (e) { fail(e, "Not revoked"); }
  };
}

function askPassphrase(title) {
  return new Promise((resolve) => {
    showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>${esc(title)}</h3>
      <p>At least 4 random words. A short PIN isn't allowed: someone with a copy of the key file could guess it in minutes.</p>
      <form id="pp-f"><label>Passphrase <input name="a" type="password" autocomplete="new-password" required></label>
      <label>Again <input name="b" type="password" autocomplete="new-password" required></label>
      <p class="hint" id="pp-why"></p><button class="btn primary">Save</button></form>
      <div class="actions"><button type="button" class="btn" id="pp-no">Cancel</button></div>`, { noClose: true });
    const f = $("#pp-f");
    f.a.oninput = () => ($("#pp-why").textContent = SG.passphraseProblem(f.a.value) || "Strong enough");
    $("#pp-no").onclick = () => { $("#sheet").close(); resolve(null); };
    f.onsubmit = (e) => {
      e.preventDefault();
      const why = SG.passphraseProblem(f.a.value);
      if (why) return ($("#pp-why").textContent = why);
      if (f.a.value !== f.b.value) return ($("#pp-why").textContent = "The two don't match");
      $("#sheet").close(); resolve(f.a.value);
    };
  });
}

async function setupSigning() {
  try {
    const { seed, pub, kf, recoveryText } = await SG.newKeyfile();
    const saved = await new Promise((resolve) => {
      showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>Your recovery code</h3>
        <p>Save this in Bitwarden (or print it). It unlocks your key if you lose your passkey and passphrase. It's shown only once.</p>
        <p><code class="big">${esc(recoveryText)}</code></p>
        <label class="check"><input type="checkbox" id="rc-ok"> I've saved it somewhere safe</label>
        <div class="actions"><button type="button" class="btn primary" id="rc-next" disabled>Next</button><button type="button" class="btn" id="rc-no">Cancel</button></div>`, { noClose: true });
      $("#rc-ok").onchange = (e) => ($("#rc-next").disabled = !e.target.checked);
      $("#rc-next").onclick = () => { $("#sheet").close(); resolve(true); };
      $("#rc-no").onclick = () => { $("#sheet").close(); resolve(false); };
    });
    if (!saved) { seed.fill(0); return false; }
    try { kf.slots.push(await SG.addPasskeySlot(seed, pub, `${S.state?.name || "MeshCore"} signing`)); }
    catch (e) { toast(`No passkey added: ${e.message}`, "err"); }
    if (!kf.slots.some((s) => s.type === "passkey") || await confirmSheet("Also add a passphrase?", "Needed for meshcore-tui and other apps without passkeys, and as a backup.", "Add passphrase")) {
      const pw = await askPassphrase("Choose a passphrase");
      if (pw) kf.slots.push(await SG.addPassphraseSlot(seed, pub, pw));
    }
    seed.fill(0);
    if (!kf.slots.some((s) => s.type !== "recovery")) { toast("Set-up cancelled: add a passkey or a passphrase", "err"); return false; }
    await putKeyfile(kf);
    toast("Signing key set up: your radio has vouched for it");
    loadSigning();
    return true;
  } catch (e) { fail(e, "Set-up failed"); return false; }
}

async function editSlots(kf, type) {
  try {
    const seed = await unlockSeed(kf, "Unlock to change how it unlocks"); if (!seed) return;
    const pub = SG.hex2b(kf.pub);
    const next = { ...kf, slots: [...kf.slots] };
    if (type === "passkey") next.slots.push(await SG.addPasskeySlot(seed, pub, `${S.state?.name || "MeshCore"} signing`));
    else {
      const pw = await askPassphrase("New passphrase"); if (!pw) return seed.fill(0);
      next.slots = next.slots.filter((s) => s.type !== "passphrase");
      next.slots.push(await SG.addPassphraseSlot(seed, pub, pw));
    }
    await putKeyfile(next, seed); seed.fill(0);
    toast("Saved"); loadSigning();
  } catch (e) { fail(e, "Not saved"); }
}

// ---------- updates on iPhone ----------
// A home-screen web app on iOS keeps the old page alive for days: switching back
// to it doesn't reload, so a deploy never shows. Each time the app comes back to
// the front (and every 30 min) ask the server whether app.js has changed, and
// offer a reload. "Reload app" in Maintenance does the same by hand.
const shellTag = async () => {
  const r = await fetch("app.js", { method: "HEAD", cache: "no-store" });
  return r.headers.get("etag") || r.headers.get("last-modified") || "";
};
let loadedTag = null, lastTagCheck = 0;
async function checkForNewVersion() {
  if (Date.now() - lastTagCheck < 60_000) return;
  lastTagCheck = Date.now();
  try {
    const tag = await shellTag();
    if (!tag) return;
    if (loadedTag === null) loadedTag = tag;
    else if (tag !== loadedTag) $("#new-version").hidden = false;
  } catch { /* offline: try next time */ }
}
async function reloadApp() {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("mesh-v")).map((k) => caches.delete(k)));   // keep map tiles
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update();
  } catch { /* reload anyway */ }
  location.reload();
}
// The app opens from the service worker's cache; it says when the copy it just
// fetched behind that is a newer app.js.
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.type === "new-version") $("#new-version").hidden = false; });
$("#new-version").onclick = reloadApp;
$("#reload-app").onclick = reloadApp;
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkForNewVersion(); });
setInterval(checkForNewVersion, 30 * 60_000);
checkForNewVersion();

// ---------- passkey login (bridge app/auth.py) ----------
// With AUTH=on the app needs a passkey sign-in once per device; the cookie then lasts 180
// days, renewed as you use it. Push notifications don't depend on being signed
// in. #/enroll/<code> is the one-time link from `python -m app.auth enroll` or
// from "Add a device".
const WA = {
  creation(o) {
    if (PublicKeyCredential.parseCreationOptionsFromJSON) return PublicKeyCredential.parseCreationOptionsFromJSON(o);
    return { ...o, challenge: SG.unb64u(o.challenge), user: { ...o.user, id: SG.unb64u(o.user.id) },
      excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: SG.unb64u(c.id) })) };
  },
  request(o) {
    if (PublicKeyCredential.parseRequestOptionsFromJSON) return PublicKeyCredential.parseRequestOptionsFromJSON(o);
    return { ...o, challenge: SG.unb64u(o.challenge), allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: SG.unb64u(c.id) })) };
  },
  json(c) {
    if (c.toJSON) return c.toJSON();
    const r = c.response, b = (x) => (x ? SG.b64u(x) : undefined);
    return { id: c.id, rawId: b(c.rawId), type: c.type, clientExtensionResults: {},
      authenticatorAttachment: c.authenticatorAttachment || undefined,
      response: r.attestationObject
        ? { clientDataJSON: b(r.clientDataJSON), attestationObject: b(r.attestationObject), transports: r.getTransports?.() || [] }
        : { clientDataJSON: b(r.clientDataJSON), authenticatorData: b(r.authenticatorData), signature: b(r.signature), userHandle: b(r.userHandle) } };
  },
};

const deviceName = () => /iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad"
  : /Mac/.test(navigator.userAgent) ? "Mac" : /Android/.test(navigator.userAgent) ? "Android" : "Passkey";

async function registerPasskey(code) {
  const b = await api("/auth/register/begin", { method: "POST", body: JSON.stringify({ code }) });
  const cred = await navigator.credentials.create({ publicKey: WA.creation(b.options) });
  return api("/auth/register/finish", { method: "POST",
    body: JSON.stringify({ cid: b.cid, credential: WA.json(cred), name: `${deviceName()} · ${new Date().toLocaleDateString()}` }) });
}

async function signInPasskey() {
  const b = await api("/auth/login/begin", { method: "POST" });
  const cred = await navigator.credentials.get({ publicKey: WA.request(b.options) });
  return api("/auth/login/finish", { method: "POST", body: JSON.stringify({ cid: b.cid, credential: WA.json(cred) }) });
}

let gateWaiters = null;
function showGate() {
  const g = $("#gate");
  if (!g.hidden) return gateWaiters?.promise;
  const enroll = (location.hash.match(/^#\/enroll\/([\w-]+)/) || [])[1];
  g.hidden = false;
  document.body.classList.add("gated");
  g.innerHTML = enroll ? `
    <div class="gate-card"><h1>Add this device</h1>
      <p>Save a passkey for ${esc(location.hostname)}. Face ID, Touch ID, Bitwarden or a YubiKey all work.</p>
      <button class="btn primary" id="gate-go">Create passkey</button><p class="hint" id="gate-msg"></p></div>` : `
    <div class="gate-card"><h1>MeshCore Companion</h1>
      <p>Sign in with your passkey.</p>
      <button class="btn primary" id="gate-go">Sign in with passkey</button><p class="hint" id="gate-msg"></p>
      <details><summary>No passkey on this device?</summary><p class="hint">On a device that's signed in, open
      Radio → Devices and sign-in → Add a device, and scan the code. Or on the bridge host run
      <code>venv/bin/python -m app.auth enroll</code>.</p></details></div>`;
  let resolve; const promise = new Promise((r) => (resolve = r));
  gateWaiters = { promise };
  $("#gate-go").onclick = async () => {
    $("#gate-msg").textContent = "";
    try {
      if (enroll) await registerPasskey(enroll); else await signInPasskey();
      if (enroll) history.replaceState(null, "", location.pathname + "#/chats");
      if (gateWaiters?.booted) return location.reload();   // signed out mid-session: start clean
      g.hidden = true; document.body.classList.remove("gated"); resolve();
    } catch (e) { $("#gate-msg").textContent = e.name === "NotAllowedError" ? "Cancelled" : (e.message || String(e)); }
  };
  return promise;
}

async function authGate() {
  let me;
  try { me = await api("/auth/me"); } catch { return; }      // bridge down: the offline banner covers it
  // Sign-in on: keep no saved copy of messages on this device (see API_CACHE).
  if (me.auth !== (lsGet("auth-on") === "1")) { lsSet("auth-on", me.auth ? "1" : null); if (me.auth) forgetSnapshot(); }
  const enrolling = /^#\/enroll\//.test(location.hash);
  if ((me.auth && !me.signed_in) || enrolling) await showGate();   // enrol works before login is switched on
  if (gateWaiters) gateWaiters.booted = true; else gateWaiters = { booted: true };
}

const agoS = (s) => { const d = Date.now() / 1000 - s; return d < 3600 ? "just now" : d < 86400 ? `${Math.round(d / 3600)} h ago` : `${Math.round(d / 86400)} days ago`; };
const uaName = (ua) => /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Macintosh/.test(ua) ? "Mac"
  : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Browser";

async function loadAccount() {
  const box = $("#account");
  let a;
  try { a = await api("/account"); } catch (e) { box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; return; }
  box.innerHTML = `
    <h2 class="sub">Signed-in devices</h2>
    <ul class="plain">${a.sessions.map((s) => `<li><b>${uaName(s.ua)}</b>${s.id === a.me ? " (this one)" : ""}
      <small> · ${agoS(s.last_seen)}${s.push ? " · notifications on" : ""}</small>
      <button class="btn small" data-end="${s.id}">Sign out</button></li>`).join("")}</ul>
    <div class="row-actions"><button class="btn" id="ac-link">Add a device</button></div>
    <h2 class="sub">Passkeys</h2>
    <ul class="plain">${a.passkeys.map((p) => `<li><b>${esc(p.name || "Passkey")}</b>
      <small> · ${p.last_used ? "used " + agoS(p.last_used) : "not used yet"}</small>
      <button class="btn small" data-ren="${esc(p.cred_id)}">Rename</button>
      ${a.passkeys.length > 1 ? `<button class="btn small danger" data-del="${esc(p.cred_id)}">Remove</button>` : ""}</li>`).join("")}</ul>
    <div class="row-actions"><button class="btn" id="ac-addpk">Add a passkey here</button></div>
    <h2 class="sub">App tokens <small>for dashboards and sync tools</small></h2>
    <ul class="plain">${a.tokens.map((t) => `<li><b>${esc(t.name)}</b> <small>${t.scope} · ${t.last_used ? "used " + agoS(t.last_used) : "not used yet"}</small>
      <button class="btn small danger" data-tok="${t.id}">Revoke</button></li>`).join("") || "<li class='hint'>None</li>"}</ul>
    <form id="ac-newtok" class="row-actions"><input name="name" placeholder="Name, e.g. dash" required>
      <select name="scope"><option value="read">read-only</option><option value="sync">sync</option></select>
      <button class="btn">Create token</button></form>
    <h2 class="sub">Notifications</h2>
    <label class="check"><input type="checkbox" id="ac-hide" ${a.hide_push_text ? "checked" : ""}> Hide message text on the lock screen (shows only who)</label>`;
  box.onclick = async (e) => {
    const t = e.target.closest("button"); if (!t) return;
    try {
      if (t.dataset.end) {
        const mine = t.dataset.end === a.me;
        if (!await confirmSheet(mine ? "Sign out of this device?" : "Sign that device out?", mine ? "" : "It will need a passkey to get back in, and stops getting notifications.", "Sign out", true)) return;
        if (mine) { await api("/auth/logout", { method: "POST" }); await forgetSnapshot(); return location.reload(); }
        await api(`/account/sessions/${t.dataset.end}`, { method: "DELETE" });
      } else if (t.dataset.del) {
        if (!await confirmSheet("Remove this passkey?", "Devices signed in with it are signed out.", "Remove", true)) return;
        await api(`/account/passkeys/${encodeURIComponent(t.dataset.del)}`, { method: "DELETE" });
      } else if (t.dataset.ren) {
        const name = prompt("Name for this passkey"); if (!name) return;
        await api(`/account/passkeys/${encodeURIComponent(t.dataset.ren)}`, { method: "POST", body: JSON.stringify({ name }) });
      } else if (t.dataset.tok) {
        if (!await confirmSheet("Revoke this token?", "Whatever uses it stops working straight away.", "Revoke", true)) return;
        await api(`/account/tokens/${t.dataset.tok}`, { method: "DELETE" });
      } else if (t.id === "ac-addpk") { await registerPasskey(null); toast("Passkey added"); }
      else if (t.id === "ac-link") {
        const { code, minutes } = await api("/account/device-link", { method: "POST" });
        const url = `${location.origin}${location.pathname}#/enroll/${code}`;
        return showQr("Add a device", url, `Scan on the new device. Works once, for ${minutes} minutes.`);
      } else return;
      loadAccount();
    } catch (err) { fail(err); }
  };
  $("#ac-hide").onchange = (e) => api("/account/push-privacy", { method: "POST", body: JSON.stringify({ hide: e.target.checked }) }).catch(fail);
  $("#ac-newtok").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const { token } = await api("/account/tokens", { method: "POST", body: JSON.stringify({ name: e.target.name.value, scope: e.target.scope.value }) });
      showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>Token created</h3><p>Copy it now; it isn't shown again.</p><p><code class="big">${esc(token)}</code></p>`);
      loadAccount();
    } catch (err) { fail(err); }
  };
}

// ---------- first-run tour ----------
// Shown once per device (localStorage "tour-v1"); Radio → Maintenance runs it
// again. Every step can be skipped; the last page lists what's done.
const TOUR_CHANNEL = "#meshcore-companion";
async function runTour() {
  const done = {};
  const st = () => S.state || {};
  const haveChan = () => Object.values(st().channels || {}).some((n) => n.toLowerCase() === TOUR_CHANNEL);
  const pushOn = () => typeof Notification !== "undefined" && Notification.permission === "granted";
  let signing = null, me = null;
  try { [signing, me] = await Promise.all([api("/signing"), api("/auth/me")]); } catch { /* bridge down: steps still show */ }

  const steps = [
    { title: "Welcome", body: () => `<p>This is your MeshCore radio in a web app: chats, channels, contacts, the map and signal stats.</p>
        <p>A few quick steps get it set up. Each one takes under a minute and you can skip any of them.</p>`,
      next: "Start" },
    { title: "Your radio's name", body: () => `<p>This is the name other people see on your posts and on the map.</p>
        <label>Name <input id="tour-name" value="${esc(st().name || "")}" maxlength="31" autocomplete="off"></label>`,
      next: "Save name", run: async () => {
        const name = $("#tour-name").value.trim();
        if (name && name !== st().name) { await api("/settings", { method: "POST", body: JSON.stringify({ name }) }); await refreshState(); }
        done.name = name || st().name; return true;
      } },
    { title: "Community channel", body: () => haveChan()
        ? `<p>You're in <b>${TOUR_CHANNEL}</b>, where people using this app chat, ask for help and test signed posts.</p>`
        : `<p>Join <b>${TOUR_CHANNEL}</b>, where people using this app chat, ask for help and test signed posts?</p>`,
      next: () => (haveChan() ? "Next" : "Join"), run: async () => {
        if (!haveChan()) { await api("/channels", { method: "POST", body: JSON.stringify({ name: TOUR_CHANNEL }) }); await refreshState(); }
        done.channel = true; return true;
      } },
    { title: "Notifications", body: () => pushOn()
        ? `<p>Notifications are on for this device.</p>`
        : `<p>Get a notification for direct messages, mentions and the channels you pick, even when the app is closed.</p>
           ${/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone ? `<p class="hint">On iPhone, first add the app to your Home Screen (Share → Add to Home Screen) and open it from there.</p>` : ""}`,
      next: () => (pushOn() ? "Next" : "Turn on"), run: async () => {
        if (!pushOn()) await $("#notify").onclick();
        done.push = pushOn(); return true;
      } },
    { title: "Signing key", body: () => signing?.keyfile
        ? `<p>Your signing key is set up. Fingerprint <code>${fingerprint(signing.keyfile.pub)}</code></p>`
        : `<p>Signed posts let people check a message really came from you, not someone using your name.</p>
           <p>Your key only unlocks with your passkey (Face ID, Bitwarden, YubiKey) or a long passphrase, each time you sign. Your radio alone can't sign as you.</p>
           <p class="hint">You'll save a recovery code, then create a passkey. About 2 minutes.</p>`,
      next: () => (signing?.keyfile ? "Next" : "Set up"), run: async () => {
        if (signing?.keyfile) { done.signing = true; return true; }
        const ok = await setupSigning();
        try { signing = await api("/signing"); } catch { /* keep going */ }
        done.signing = !!signing?.keyfile; return ok !== false;
      } },
    { title: "Sign-in (optional)", body: () => me?.auth
        ? `<p>Sign-in is on: this app needs your passkey once on each device.</p>`
        : `<p>Right now anyone on your home network can open this app. That's usually fine at home.</p>
           <p>If you want a passkey sign-in, run this on the bridge, open the link it prints, then set <code>AUTH=on</code>:</p>
           <p><code class="big">venv/bin/python -m app.auth enroll</code></p>`,
      next: "Next", run: async () => { done.login = !!me?.auth; return true; } },
  ];

  let i = 0;
  const finish = () => {
    lsSet("tour-v1", "1");
    const row = (ok, text) => `<li>${ok ? "✓" : "–"} ${text}</li>`;
    showSheet(`<h3 id="sheet-title" tabindex="-1" autofocus>All set</h3><ul class="plain">
      ${row(!!done.name, `Name: ${esc(done.name || st().name || "not set")}`)}
      ${row(haveChan(), `${TOUR_CHANNEL}`)}
      ${row(pushOn(), "Notifications")}
      ${row(!!signing?.keyfile, signing?.keyfile ? `Signing key <code>${fingerprint(signing.keyfile.pub)}</code>` : "Signing key (Radio → Signing key)")}
      ${row(!!me?.auth, me?.auth ? "Sign-in on" : "Sign-in off (optional)")}</ul>
      <p class="hint">Run this again any time from Radio → Maintenance.</p>`);
  };
  const render = () => {
    const s = steps[i];
    const label = typeof s.next === "function" ? s.next() : s.next;
    showSheet(`<p class="tour-step">Step ${i + 1} of ${steps.length}</p>
      <div class="tour-dots">${steps.map((_, k) => `<span class="${k < i ? "done" : k === i ? "now" : ""}"></span>`).join("")}</div>
      <h3 id="sheet-title" tabindex="-1" autofocus>${esc(s.title)}</h3>${s.body()}
      <div class="actions"><button type="button" class="btn primary" id="tour-next">${esc(label)}</button>
        ${i > 0 ? `<button type="button" class="btn" id="tour-skip">Skip</button>` : `<button type="button" class="btn" id="tour-skip">Skip the tour</button>`}
        ${i > 0 ? `<button type="button" class="btn" id="tour-back">Back</button>` : ""}</div>`, { noClose: true });
    const advance = () => { i++; if (i >= steps.length) finish(); else render(); };
    $("#tour-next").onclick = async (e) => {
      e.target.disabled = true;
      try { if (!s.run || (await s.run()) !== false) return advance(); }
      catch (err) { fail(err); }
      render();
    };
    $("#tour-skip").onclick = () => { if (i === 0) { lsSet("tour-v1", "1"); $("#sheet").close(); } else advance(); };
    if (i > 0) $("#tour-back").onclick = () => { i--; render(); };
  };
  render();
}
$("#run-tour").onclick = () => runTour();
