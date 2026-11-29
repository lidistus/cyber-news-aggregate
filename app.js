"use strict";
// Everything from feeds and from the URL is treated as untrusted text.
// Nodes are built with textContent only; URLs are shown as plain text, never as links.

const PAGE = 60;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const SEEN_KEY = "secnews:lastVisit";
const $ = (id) => document.getElementById(id);

const state = { months: [], loaded: 0, items: [], sources: [], shown: PAGE, updated: "", since: "", hasSev: false };
const F = { sources: new Set(), tag: "", q: "", from: "", to: "", days: 0, sev: false, compact: false, cols: 1, tz: "local" };

const TZ_KEY = "secnews:tz";
let dayFmt, timeFmt, stampFmt;

function validTz(tz) {
  if (tz === "local") return true;
  if (!/^[A-Za-z0-9_\/+-]{1,40}$/.test(tz)) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch (e) { return false; }
}

function setTz(tz) {
  F.tz = tz;
  const timeZone = tz === "local" ? undefined : tz;
  dayFmt = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  timeFmt = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hour12: true });
  stampFmt = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
}

// Calendar day (YYYY-MM-DD) of an article in the chosen zone; cached per zone.
function dayOf(a) {
  if (a.dayTz !== F.tz) {
    const p = {};
    for (const x of dayFmt.formatToParts(new Date(a.date))) p[x.type] = x.value;
    a.day = p.year + "-" + p.month + "-" + p.day;
    a.dayTz = F.tz;
  }
  return a.day;
}
const timeOf = (a) => timeFmt.format(new Date(a.date));
const stampOf = (iso) => stampFmt.format(new Date(iso));
const tzName = () => (F.tz === "local" ? "your browser's zone (" + Intl.DateTimeFormat().resolvedOptions().timeZone + ")" : F.tz);

function buildTz() {
  const sel = $("tz");
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const names = typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("timeZone")
    : ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney"];
  const rest = [...new Set([...names, F.tz])].filter((n) => n !== "local" && n !== "UTC");
  for (const n of ["local", "UTC", ...rest]) {
    const o = el("option", "", n === "local" ? "Browser time (" + here + ")" : n);
    o.value = n;
    sel.append(o);
  }
  sel.value = F.tz;
}

function readUrl() {
  const p = new URLSearchParams(location.search);
  F.sources = new Set((p.get("source") || "").split(",").map((s) => s.trim()).filter(Boolean));
  const tag = p.get("tag") || "";
  F.tag = /^[\w-]{1,30}$/.test(tag) ? tag : "";
  F.q = (p.get("q") || "").slice(0, 100);
  const from = p.get("from") || "", to = p.get("to") || "";
  F.from = DATE_RE.test(from) ? from : "";
  F.to = DATE_RE.test(to) ? to : "";
  const days = parseInt(p.get("days") || "", 10);
  F.days = days >= 1 && days <= 3650 && !F.from && !F.to ? days : 0;
  F.sev = p.get("sev") === "critical";
  F.compact = p.get("view") === "compact";
  const cols = parseInt(p.get("cols") || "", 10);
  F.cols = cols === 2 || cols === 3 ? cols : 1;
  let tz = p.get("tz") || "";
  if (!tz || !validTz(tz)) {
    tz = "";
    try { tz = localStorage.getItem(TZ_KEY) || ""; } catch (e) {}
  }
  F.tz = tz && validTz(tz) ? tz : "local";
}

function writeUrl() {
  const p = new URLSearchParams();
  if (F.sources.size) p.set("source", [...F.sources].join(","));
  if (F.tag) p.set("tag", F.tag);
  if (F.q) p.set("q", F.q);
  if (F.from) p.set("from", F.from);
  if (F.to) p.set("to", F.to);
  if (F.days) p.set("days", String(F.days));
  if (F.sev) p.set("sev", "critical");
  if (F.compact) p.set("view", "compact");
  if (F.cols > 1) p.set("cols", String(F.cols));
  if (F.tz !== "local") p.set("tz", F.tz);
  const qs = p.toString();
  history.replaceState(null, "", qs ? "?" + qs : location.pathname);
}

function syncControls() {
  $("q").value = F.q;
  $("from").value = F.from;
  $("to").value = F.to;
  $("tag").value = F.tag;
  $("tz").value = F.tz;
  for (const box of $("sources").querySelectorAll("input")) box.checked = F.sources.has(box.dataset.name);
}

async function getJson(path) {
  const r = await fetch(path, { cache: "no-cache" });
  if (!r.ok) throw new Error(path + " returned " + r.status);
  return r.json();
}

const cutoffIso = () => new Date(Date.now() - F.days * 864e5).toISOString().slice(0, 19) + "Z";

function match(a, cut) {
  if (F.sources.size && !F.sources.has(a.source)) return false;
  if (F.tag && !a.tags.includes(F.tag)) return false;
  if (F.sev && a.sev !== "critical") return false;
  if (cut && a.date < cut) return false;
  const day = dayOf(a);
  if (F.from && day < F.from) return false;
  if (F.to && day > F.to) return false;
  if (F.q) {
    const hay = (a.title + " " + a.excerpt + " " + a.tags.join(" ") + " " + a.source).toLowerCase();
    for (const w of F.q.toLowerCase().split(/\s+/).filter(Boolean)) if (!hay.includes(w)) return false;
  }
  return true;
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function dayLabel(day) {
  return new Date(day + "T00:00:00Z").toLocaleDateString(undefined, {
    weekday: "long", day: "numeric", month: "long", timeZone: "UTC",
  });
}

function card(a) {
  const art = el("article");
  const body = el("div");
  const head = el("h3", "title");
  if (a.isNew) head.append(el("span", "badge", "new"));
  head.append(a.title);
  body.append(head, el("div", "meta", [a.source, ...a.tags].join(", ")));
  if (a.sev) body.append(el("div", "sev " + (a.sev === "critical" ? "crit" : "high"), a.sev + (a.why ? ": " + a.why : "")));
  if (a.excerpt) body.append(el("p", "excerpt", a.excerpt));
  body.append(el("code", "url", a.url)); // plain text, intentionally not a link
  art.append(el("div", "when", timeOf(a)), body);
  return art;
}

function clearAll() {
  F.sources.clear(); F.tag = ""; F.q = ""; F.from = ""; F.to = ""; F.days = 0; F.sev = false;
  syncControls();
  changed();
}

function renderChrome() {
  for (const b of $("presets").querySelectorAll("[data-days]")) {
    b.setAttribute("aria-pressed", String(Number(b.dataset.days) === F.days && !F.from && !F.to));
  }
  $("crit").hidden = !(state.hasSev || F.sev);
  $("crit").setAttribute("aria-pressed", String(F.sev));
  $("compact").setAttribute("aria-pressed", String(F.compact));
  document.body.classList.toggle("compact", F.compact);
  document.body.classList.toggle("cols-2", F.cols === 2);
  document.body.classList.toggle("cols-3", F.cols === 3);
  for (const b of document.querySelectorAll("[data-cols]")) {
    b.setAttribute("aria-pressed", String(Number(b.dataset.cols) === F.cols));
  }

  const box = $("active");
  box.replaceChildren();
  const add = (label, remove) => {
    const b = el("button", "chip", label + " ×");
    b.type = "button";
    b.setAttribute("aria-label", "Remove filter: " + label);
    b.addEventListener("click", () => { remove(); syncControls(); changed(); });
    box.append(b);
  };
  for (const s of F.sources) add("Source: " + s, () => F.sources.delete(s));
  if (F.tag) add("Tag: " + F.tag, () => { F.tag = ""; });
  if (F.from) add("From " + F.from, () => { F.from = ""; });
  if (F.to) add("To " + F.to, () => { F.to = ""; });
  const panelCount = F.sources.size + (F.tag ? 1 : 0) + (F.from ? 1 : 0) + (F.to ? 1 : 0);
  $("toggle").textContent = panelCount ? "Filters (" + panelCount + ")" : "Filters";
  const any = panelCount || F.q || F.days || F.sev;
  if (any) {
    const clear = el("button", "link", "Clear all");
    clear.type = "button";
    clear.addEventListener("click", clearAll);
    box.append(clear);
  }
  box.hidden = !any;
}

function render() {
  renderChrome();
  const cut = F.days ? cutoffIso() : "";
  const hits = state.items.filter((a) => match(a, cut));
  const nodes = [];
  let day = "";
  for (const a of hits.slice(0, state.shown)) {
    const d = dayOf(a);
    if (d !== day) { day = d; nodes.push(el("h2", "day", dayLabel(d))); }
    nodes.push(card(a));
  }
  if (!hits.length) nodes.push(el("p", "excerpt", state.items.length ? "No articles match these filters." : "No articles yet."));
  $("list").replaceChildren(...nodes);

  const more = state.loaded < state.months.length;
  $("more").hidden = hits.length <= state.shown;
  $("older").hidden = !more;
  $("all").hidden = !more;
  if (more) $("older").textContent = "Load older month (" + state.months[state.loaded] + ")";
  let s = hits.length + " matching, " + state.items.length + " loaded (" + state.loaded + " of " + state.months.length + " months). Times in " + tzName();
  if (state.updated && !isNaN(Date.parse(state.updated))) s += ". New items last added " + stampOf(state.updated);
  $("status").textContent = s;
}

function refreshTags() {
  const seen = new Set(state.items.flatMap((a) => a.tags));
  if (F.tag) seen.add(F.tag);
  const sel = $("tag");
  sel.replaceChildren(el("option", "", "All tags"));
  sel.firstChild.value = "";
  for (const t of [...seen].sort()) {
    const o = el("option", "", t);
    o.value = t;
    sel.append(o);
  }
  sel.value = F.tag;
}

function buildSources() {
  const box = $("sources");
  for (const name of [...new Set([...state.sources, ...F.sources])]) {
    const label = el("label");
    const c = document.createElement("input");
    c.type = "checkbox";
    c.dataset.name = name;
    c.checked = F.sources.has(name);
    c.addEventListener("change", () => {
      c.checked ? F.sources.add(name) : F.sources.delete(name);
      changed();
    });
    label.append(c, " " + name);
    box.append(label);
  }
}

async function loadMonths(count) {
  while (count-- > 0 && state.loaded < state.months.length) {
    const m = state.months[state.loaded++];
    try {
      const rows = await getJson("data/" + m + ".json");
      for (const r of rows) {
        const date = String(r.date || "");
        if (isNaN(Date.parse(date))) continue;
        const sev = r.sev === "critical" || r.sev === "high" ? r.sev : "";
        if (sev) state.hasSev = true;
        state.items.push({
          title: String(r.title || ""), url: String(r.url || ""), source: String(r.source || ""),
          date, excerpt: String(r.excerpt || ""),
          tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
          sev, why: String(r.why || "").slice(0, 200),
          isNew: !!state.since && date > state.since,
        });
      }
    } catch (e) {
      $("status").textContent = "Could not load " + m + ".";
    }
  }
  state.items.sort((a, b) => (a.date < b.date ? 1 : -1));
  refreshTags();
  render();
}

// Load every month that could hold articles on or after the given YYYY-MM-DD.
async function loadThrough(day) {
  if (!day) return;
  const month = new Date(Date.parse(day + "T00:00:00Z") - 864e5).toISOString().slice(0, 7);
  const needed = state.months.filter((m) => m >= month).length;
  if (needed > state.loaded) await loadMonths(needed - state.loaded);
}

const lowerBound = () => (F.days ? cutoffIso().slice(0, 10) : F.from);

function changed() {
  state.shown = PAGE;
  writeUrl();
  render();
}

function wire() {
  $("q").addEventListener("input", (e) => { F.q = e.target.value.slice(0, 100); changed(); });
  $("tag").addEventListener("change", (e) => { F.tag = e.target.value; changed(); });
  $("from").addEventListener("change", async (e) => {
    F.from = DATE_RE.test(e.target.value) ? e.target.value : "";
    if (F.from) F.days = 0;
    await loadThrough(lowerBound());
    changed();
  });
  $("to").addEventListener("change", (e) => {
    F.to = DATE_RE.test(e.target.value) ? e.target.value : "";
    if (F.to) F.days = 0;
    changed();
  });
  $("presets").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-days]");
    if (!b) return;
    const d = Number(b.dataset.days);
    F.days = F.days === d ? 0 : d;
    F.from = ""; F.to = "";
    syncControls();
    await loadThrough(lowerBound());
    changed();
  });
  $("crit").addEventListener("click", () => { F.sev = !F.sev; changed(); });
  $("compact").addEventListener("click", () => { F.compact = !F.compact; changed(); });
  $("tz").addEventListener("change", (e) => {
    if (!validTz(e.target.value)) return;
    setTz(e.target.value);
    try { localStorage.setItem(TZ_KEY, F.tz); } catch (err) {}
    changed();
  });
  document.querySelector(".colctl").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cols]");
    if (!b) return;
    F.cols = Number(b.dataset.cols);
    changed();
  });
  $("toggle").addEventListener("click", () => {
    const open = $("panel").hidden;
    $("panel").hidden = !open;
    $("toggle").setAttribute("aria-expanded", String(open));
  });
  $("more").addEventListener("click", () => { state.shown += PAGE; render(); });
  $("older").addEventListener("click", () => loadMonths(1));
  $("all").addEventListener("click", () => loadMonths(state.months.length));

  // "New" marker: remember when this browser last looked, kept only in localStorage.
  const save = () => { try { localStorage.setItem(SEEN_KEY, new Date().toISOString()); } catch (e) {} };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") save(); });
  window.addEventListener("pagehide", save);
}

async function init() {
  readUrl();
  setTz(F.tz);
  buildTz();
  try {
    const seen = localStorage.getItem(SEEN_KEY);
    if (seen && !isNaN(Date.parse(seen))) state.since = new Date(seen).toISOString().slice(0, 19) + "Z";
  } catch (e) {}
  wire();
  try {
    const idx = await getJson("data/index.json");
    state.months = (idx.months || []).filter((m) => MONTH_RE.test(m));
    state.sources = (idx.sources || []).map(String);
    state.updated = String(idx.updated || "");
  } catch (e) {
    $("status").textContent = "No data yet. Run the Update feeds workflow once to create it.";
    return;
  }
  buildSources();
  syncControls();
  await loadMonths(1);
  await loadThrough(lowerBound());
  syncControls();
}

init();
