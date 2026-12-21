// Vela : application de veille (front-end). Données et comptes : Supabase.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CFG = window.VELA_CONFIG;
const sb = createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);

const CATEGORIES = {
  resultats: "Résultats", guidance: "Guidance", ma: "M&A", dirigeants: "Dirigeants",
  notation: "Analystes / notation", contrat: "Contrats", capital: "Capital / dividende",
  investissement: "Investissements", juridique: "Juridique", restructuration: "Restructuration", evenement: "Événements", autre: "Autres",
};
const EVENT_TYPES = {
  EARNINGS: "Résultats", EX_DIVIDEND: "Détachement du dividende", DIVIDEND_PAY: "Paiement du dividende",
  AGM: "Assemblée générale", FED: "Réserve fédérale", BCE: "BCE", CUSTOM: "Événement",
};
const OFFICIAL = new Set(["sec", "rss"]);
// Presse reconnue (doit correspondre à veille/sources.py)
const PRESS = ["Reuters", "Bloomberg", "Financial Times", "Wall Street Journal", "CNBC", "Barron's", "MarketWatch", "AP",
  "The Economist", "MarketScreener", "Les Echos", "Boursorama", "Zonebourse", "L'Agefi", "Le Figaro", "La Tribune",
  "Investir", "BFM Bourse", "Le Monde"];
const INDEX_NAMES = { "^GSPC": "S&P 500", "^STOXX": "Stoxx 600" };
const SETTINGS_TABS = { notifications: "Notifications", priorites: "Priorités", sources: "Sources de presse",
  alertes: "Alertes", silence: "Heures de silence", compte: "Compte" };

const state = { user: null, profile: null, companies: [], prices: {}, hist: {}, nextEarnings: {}, view: "feed", sub: null,
  minImp: 2, agendaType: "all", feedCat: "", feedOfficial: false, range: "1A" };
// Dernière visite : les news publiées depuis sont marquées « Nouveau »
const SEEN_KEY = "vela-seen";
const prevSeen = Number(localStorage.getItem(SEEN_KEY) || Date.now());
setTimeout(() => localStorage.setItem(SEEN_KEY, String(Date.now())), 4000);

// ------------------------------------------------------------------ utilitaires
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nameOf = (t) => state.companies.find((c) => c.ticker === t)?.name || INDEX_NAMES[t] || t || "";
const covered = () => state.companies.filter((c) => c.status === "covered");
const peers = () => state.companies.filter((c) => c.status === "peer");
const fmtDay = (d) => new Date(d).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Paris" });
const fmtShort = (d) => new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
const fmtTime = (d) => new Date(d).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
const fmtNum = (v, d = 2) => Number(v).toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtChg = (v) => (v == null ? "" : `${v > 0 ? "▲ +" : v < 0 ? "▼ " : ""}${fmtNum(v, 1)} %`);
const dir = (v) => (v == null || Math.abs(v) < 0.05 ? "flat" : v > 0 ? "up" : "down");
const todayISO = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
const dateFR = (iso, opts = { day: "numeric", month: "long" }) => new Date(iso + "T12:00").toLocaleDateString("fr-FR", opts);

const fmtBig = (v, cur = "") => {
  if (v == null) return "–";
  const a = Math.abs(v);
  const [x, u] = a >= 1e12 ? [v / 1e12, "000 Md"] : a >= 1e9 ? [v / 1e9, "Md"] : [v / 1e6, "M"];
  if (u === "000 Md") return `${fmtNum(v / 1e9, 0)} Md${cur ? " " + cur : ""}`;
  return `${fmtNum(x, x >= 100 ? 0 : 1)} ${u}${cur ? " " + cur : ""}`;
};
const fmtX = (v) => (v == null || !isFinite(v) || v <= 0 ? "–" : fmtNum(v, 1) + "x");
const pctCell = (v) => (v == null ? `<td>–</td>` : `<td class="${dir(v)}">${v > 0 ? "+" : ""}${fmtNum(v, 1)} %</td>`);
const daysTo = (iso) => Math.round((new Date(iso + "T12:00") - new Date(todayISO() + "T12:00")) / 864e5);
// Les titres Google News finissent par « - Reuters » : la source est déjà affichée à côté
const cleanTitle = (n) => (n.source === "google_news" ? n.title.replace(/\s+[-–|]\s+[^-–|]{2,45}$/, "") : n.title);

// Retour haptique : vibration sur Android, interrupteur natif (iOS 18 et plus) sur iPhone
const haptic = (() => {
  let label = null;
  return () => {
    if (navigator.vibrate) { navigator.vibrate(8); return; }
    if (!/iphone|ipad|ipod/i.test(navigator.userAgent)) return;
    if (!label) {
      const i = document.createElement("input");
      i.type = "checkbox"; i.setAttribute("switch", ""); i.id = "haptic-switch"; i.style.display = "none";
      label = document.createElement("label"); label.htmlFor = "haptic-switch"; label.style.display = "none";
      document.body.append(i, label);
    }
    label.click();
  };
})();
document.addEventListener("click", (e) => {
  if (e.target.closest("button, [data-go], .chip, .tile, .quote, .seg button, .toggle, .news, .more")) haptic();
}, true);

// Requête qui n'affiche pas d'erreur (tables optionnelles)
async function qs(promise) {
  const { data, error } = await promise;
  if (error) { console.warn(error.message); return []; }
  return data || [];
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.add("hidden"), 2600);
}
function openModal(title, html) {
  $("#modal-title").textContent = title;
  $("#modal-body").innerHTML = html;
  $("#modal").classList.remove("hidden");
}
const closeModal = () => $("#modal").classList.add("hidden");
$("#modal-close").onclick = closeModal;
$("#modal").onclick = (e) => { if (e.target.id === "modal") closeModal(); };

async function q(promise) {
  const { data, error } = await promise;
  if (error) { console.error(error); toast("Erreur : " + error.message); throw error; }
  return data;
}

// ------------------------------------------------------------------ connexion
$("#login-form").onsubmit = async (e) => {
  e.preventDefault();
  $("#login-error").textContent = "";
  const { error } = await sb.auth.signInWithPassword({ email: $("#login-email").value.trim(), password: $("#login-password").value });
  if (error) $("#login-error").textContent = "Identifiants incorrects.";
};
$("#logout").onclick = async (e) => { e.preventDefault(); await sb.auth.signOut(); location.reload(); };

sb.auth.onAuthStateChange((_event, session) => {
  if (session?.user && !state.user) start(session.user);
  if (!session) { state.user = null; $("#app").classList.add("hidden"); $("#login").classList.remove("hidden"); }
});

async function start(user) {
  state.user = user;
  $("#login").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#util-user").textContent = user.email.split("@")[0];
  await loadProfile();
  await loadCompanies();
  routeFromHash();
  registerSW();
}

// ------------------------------------------------------------------ navigation
function go(view, sub = null, push = true) {
  state.view = view;
  state.sub = sub;
  const hash = "#" + view + (sub ? ":" + encodeURIComponent(sub) : "");
  if (push && location.hash !== hash) history.pushState(null, "", hash);
  closeMega(); closeSearch();
  document.querySelectorAll(".main-nav button").forEach((b) => b.classList.toggle("active", (b.dataset.nav || b.dataset.mega) === view));
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.tab === view));
  ({ feed: renderFeed, agenda: renderAgenda, companies: renderCompanies, settings: renderSettings })[view]?.();
  window.scrollTo({ top: 0, behavior: "instant" });
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-go]");
  if (!a) return;
  e.preventDefault();
  const [v, s] = a.dataset.go.split(":");
  go(v, s || null);
});
function routeFromHash() {
  if (!state.user) return;
  const [v, s] = (location.hash.slice(1) || "feed").split(":");
  go(["feed", "agenda", "companies", "settings"].includes(v) ? v : "feed", s ? decodeURIComponent(s) : null, false);
}
window.addEventListener("popstate", routeFromHash);
window.addEventListener("hashchange", routeFromHash);
document.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => (b.dataset.tab === "search" ? openSearch() : go(b.dataset.tab))));
$("#search-btn").onclick = () => openSearch();
document.querySelectorAll("[data-nav]").forEach((b) => (b.onclick = () => go(b.dataset.nav)));
document.querySelectorAll("[data-mega]").forEach((b) => (b.onclick = () => openMega(b.dataset.mega)));
$("#burger").onclick = () => openMega();
$("#mega-close").onclick = closeMega;
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeMega(); closeModal(); closeSearch(); }
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "");
  if (state.user && ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing))) { e.preventDefault(); openSearch(); }
});
$("#refresh").onclick = async () => {
  $("#refresh").classList.add("spin");
  try { await loadCompanies(); go(state.view, state.sub, false); toast("Actualisé"); }
  finally { $("#refresh").classList.remove("spin"); }
};
$("#util-ics").onclick = (e) => { e.preventDefault(); copyIcs(); };

function megaColumns() {
  const link = (target, label, sub = "") => `<li><a href="#" data-go="${esc(target)}">${esc(label)}</a>${sub ? `<span class="sub">${esc(sub)}</span>` : ""}</li>`;
  return {
    feed: `<div class="mega-col"><h4><a href="#" data-go="feed">Fil d'actualité</a></h4><ul>
      ${link("feed", "Toutes les sociétés")}${covered().map((c) => link("feed:" + c.ticker, c.name)).join("")}${link("feed:peers", "Peers")}</ul></div>`,
    agenda: `<div class="mega-col"><h4><a href="#" data-go="agenda">Agenda</a></h4><ul>
      ${link("agenda", "Prochains événements")}<li><a href="#" id="mega-add-event">Ajouter un événement</a></li>
      <li><a href="#" id="mega-ics">Calendrier Outlook</a></li></ul></div>`,
    companies: `<div class="mega-col"><h4><a href="#" data-go="companies">Sociétés</a></h4><ul>
      ${covered().map((c) => link("companies:" + c.ticker, c.name, c.ticker)).join("")}
      <li><a href="#" id="mega-add-company">Ajouter une société</a></li></ul></div>`,
    peers: `<div class="mega-col"><h4><a href="#" data-go="companies:${esc(peers()[0]?.ticker || "")}">Peers</a></h4><ul>
      ${peers().map((c) => link("companies:" + c.ticker, c.name, c.ticker)).join("")}</ul></div>`,
    settings: `<div class="mega-col"><h4><a href="#" data-go="settings">Réglages</a></h4><ul>
      ${Object.entries(SETTINGS_TABS).map(([k, v]) => link("settings:" + k, v)).join("")}</ul></div>`,
  };
}
function openMega(section) {
  const cols = megaColumns();
  const order = section === "companies" ? ["companies", "peers", "feed", "agenda"]
    : section === "settings" ? ["settings", "feed", "agenda", "companies"] : ["feed", "agenda", "companies", "settings"];
  $("#mega-cols").innerHTML = order.map((k) => cols[k]).join("");
  $("#mega").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  $("#mega-add-event")?.addEventListener("click", (e) => { e.preventDefault(); closeMega(); eventForm(); });
  $("#mega-add-company")?.addEventListener("click", (e) => { e.preventDefault(); closeMega(); companyForm(null); });
  $("#mega-ics")?.addEventListener("click", (e) => { e.preventDefault(); closeMega(); copyIcs(); });
}
function closeMega() { $("#mega").classList.add("hidden"); document.body.style.overflow = ""; }

function hero({ crumbs, title, intro, chips = "" }) {
  $("#crumbs").innerHTML = [`<a href="#" data-go="feed">Vela</a>`, ...crumbs].join("<span>›</span>");
  $("#hero-title").textContent = title;
  $("#hero-intro").textContent = intro;
  $("#hero-chips").innerHTML = chips;
  ["#hero-title", "#hero-intro", "#hero-chips"].forEach((s) => { const el = $(s); el.style.animation = "none"; void el.offsetHeight; el.style.animation = ""; });
}
function sideLayout(tabsHtml, bodyHtml) {
  return `<div class="side"><nav class="side-tabs">${tabsHtml}</nav><div class="side-body" id="side-body">${bodyHtml}</div></div>`;
}
const tabBtn = (target, label, active, extra = "") => `<button data-go="${esc(target)}" class="${active ? "active" : ""} ${extra}">${esc(label)}</button>`;

// ------------------------------------------------------------------ données
async function loadProfile() {
  let rows = await q(sb.from("profiles").select("*").eq("user_id", state.user.id));
  if (!rows.length) rows = await q(sb.from("profiles").insert({ user_id: state.user.id, display_name: state.user.email.split("@")[0] }).select());
  state.profile = rows[0];
}
async function saveProfile(patch) {
  Object.assign(state.profile, patch);
  await q(sb.from("profiles").update({ ...patch, updated_at: new Date().toISOString() }).eq("user_id", state.user.id));
}
async function loadCompanies() {
  state.companies = await q(sb.from("companies").select("*").eq("active", true).order("name"));
  const since = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
  const prices = await q(sb.from("prices").select("ticker,date,close,change_pct").gte("date", since).order("date").limit(3000));
  state.prices = {}; state.hist = {};
  for (const p of prices) {
    (state.hist[p.ticker] ||= []).push(p);
    state.prices[p.ticker] = p; // trié par date croissante : la dernière ligne gagne
  }
  const evs = await q(sb.from("events").select("*").eq("type", "EARNINGS").gte("date", todayISO()).order("date"));
  state.nextEarnings = {};
  for (const e of evs) if (!state.nextEarnings[e.ticker]) state.nextEarnings[e.ticker] = e;
}
function visibleNews(rows) {
  const hidden = Object.entries(state.profile.category_levels || {}).filter(([, v]) => v === "off").map(([k]) => k);
  const chosen = state.profile.sources || [];
  return rows.filter((n) => !hidden.includes(n.category) &&
    (n.source !== "google_news" || (PRESS.includes(n.publisher) && (!chosen.length || chosen.includes(n.publisher)))));
}
const srcLabel = (n) => (OFFICIAL.has(n.source) ? (n.source === "sec" ? "SEC" : "Communiqué officiel") : n.publisher || "Presse");

// ------------------------------------------------------------------ FIL
const STOP = new Set("the and for with from that this after over into amid says said will have has its are was were des les une pour avec dans sur par qui que aux est son ses leur plus nouvelle nouveau new".split(" "));
function storyKey(n) {
  const t = cleanTitle(n).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const nums = new Set((t.match(/\d+(?:[.,]\d+)?/g) || []).map((x) => x.replace(",", ".")).filter((x) => !/^(19|20)\d\d$/.test(x) && x.length > 1));
  const words = new Set(t.replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w)));
  return { nums, words };
}
function sameStory(a, b) {
  let inter = 0;
  for (const w of a.words) if (b.words.has(w)) inter++;
  const jac = inter / Math.max(1, a.words.size + b.words.size - inter);
  const num = [...a.nums].some((x) => b.nums.has(x) && (x.includes(".") || x.length >= 2));
  return jac >= 0.4 || (num && inter >= 1);
}
// Regroupe les articles qui parlent du même sujet (même société, moins de 48 h d'écart)
function clusterNews(rows) {
  const out = [];
  for (const n of rows) {
    const k = storyKey(n), t = new Date(n.published).getTime();
    const host = out.find((c) => c.lead.ticker === n.ticker && Math.abs(c.t - t) < 48 * 3600e3 && sameStory(c.k, k));
    if (host) {
      host.others.push(n);
      // le communiqué officiel, puis l'article le plus important, passe devant
      const better = (OFFICIAL.has(n.source) && !OFFICIAL.has(host.lead.source)) || n.importance > host.lead.importance;
      if (better) { host.others = host.others.filter((x) => x !== n).concat(host.lead); host.lead = n; }
    } else out.push({ lead: n, k, t, others: [] });
  }
  return out;
}
let clusterSeq = 0;
function newsRow(n, opts = {}) {
  const official = OFFICIAL.has(n.source);
  const when = n.published ? (opts.date ? `${fmtShort(n.published)} · ${fmtTime(n.published)}` : fmtTime(n.published)) : "";
  const isNew = n.published && new Date(n.published).getTime() > prevSeen;
  return `<a class="news imp-${n.importance}" href="${esc(n.url)}" target="_blank" rel="noopener">
    <div class="meta"><span class="imp"></span><b>${esc(nameOf(n.ticker))}</b><i>·</i>
      <span class="${official ? "official" : ""}">${esc(srcLabel(n))}</span><i>·</i><span>${esc(CATEGORIES[n.category] || n.category)}</span>
      <i>·</i><span class="num">${when}</span>${isNew ? `<span class="new">Nouveau</span>` : ""}</div>
    <div class="title">${esc(cleanTitle(n))}</div></a>`;
}
function clusterRow(c, opts = {}) {
  if (!c.others.length) return newsRow(c.lead, opts);
  const id = "cl" + ++clusterSeq;
  const pubs = [...new Set(c.others.map(srcLabel))];
  return newsRow(c.lead, opts) +
    `<button class="more" data-cluster="${id}" style="background:none;border:0;padding:0 0 16px;text-align:left">
      <b>+ ${c.others.length} ${c.others.length > 1 ? "autres sources" : "autre source"}</b> sur ce sujet : ${esc(pubs.slice(0, 4).join(", "))}${pubs.length > 4 ? "…" : ""}</button>
    <div class="cluster" id="${id}">${c.others.map((n) => `<a href="${esc(n.url)}" target="_blank" rel="noopener"><b>${esc(srcLabel(n))}</b> · ${esc(cleanTitle(n))}</a>`).join("")}</div>`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-cluster]");
  if (b) document.getElementById(b.dataset.cluster)?.classList.toggle("open");
});
function newsListHtml(rows, { byDay = true, date = false } = {}) {
  const clusters = clusterNews(rows);
  if (!byDay) return clusters.map((c) => clusterRow(c, { date })).join("");
  let html = "", day = "";
  for (const c of clusters) {
    const d = c.lead.published ? fmtDay(c.lead.published) : "";
    if (d !== day) { html += `<div class="daylabel">${esc(d)}</div>`; day = d; }
    html += clusterRow(c);
  }
  return html;
}

function sparkline(t) {
  const h = (state.hist[t] || []).slice(-22).map((p) => Number(p.close)).filter((v) => v > 0);
  if (h.length < 3) return "";
  const min = Math.min(...h), max = Math.max(...h), r = max - min || 1;
  const d = h.map((v, i) => `${i ? "L" : "M"}${(i / (h.length - 1) * 100).toFixed(1)},${(20 - (v - min) / r * 18 - 1).toFixed(1)}`).join("");
  return `<svg class="spark ${dir(h.at(-1) / h[0] * 100 - 100)}" viewBox="0 0 100 20" preserveAspectRatio="none"><path d="${d}" vector-effect="non-scaling-stroke"/></svg>`;
}
function marketStrip() {
  const cov = covered().map((c) => c.ticker);
  const items = [...Object.keys(INDEX_NAMES), ...cov].filter((t) => state.prices[t]);
  if (!items.length) return "";
  return `<div class="market">${items.map((t) => {
    const p = state.prices[t], chg = p.change_pct == null ? null : Number(p.change_pct);
    return `<a href="#" ${INDEX_NAMES[t] ? "" : `data-go="companies:${esc(t)}"`} class="quote ${cov.includes(t) ? "covered" : ""}" title="Tendance sur un mois">
      <div class="q-name">${esc(nameOf(t))}</div><div class="q-val">${p.close != null ? fmtNum(p.close, INDEX_NAMES[t] ? 0 : 2) : "–"}</div>
      <div class="chg ${dir(chg)}">${fmtChg(chg)}</div>${sparkline(t)}</a>`;
  }).join("")}</div>`;
}

function renderFeed() {
  const sub = state.sub || "all";
  const label = sub === "all" ? "Toutes les sociétés" : sub === "peers" ? "Peers" : nameOf(sub);
  hero({
    crumbs: [`<a href="#" data-go="feed">Fil d'actualité</a>`, ...(sub !== "all" ? [esc(label)] : [])],
    title: sub === "all" ? "Fil d'actualité" : label,
    intro: "Communiqués officiels et presse reconnue sur les sociétés que vous couvrez, classés par importance. Les articles sur un même sujet sont regroupés.",
    chips: [[3, "Critique"], [2, "Important"], [1, "Tout"]].map(([v, l]) =>
      `<button class="chip ${state.minImp === v ? "active" : ""}" data-imp="${v}">${l}</button>`).join(""),
  });
  document.querySelectorAll("[data-imp]").forEach((b) => (b.onclick = () => { state.minImp = Number(b.dataset.imp); renderFeed(); }));

  const tabs = tabBtn("feed", "Toutes les sociétés", sub === "all") +
    `<div class="group">Couverture</div>` + covered().map((c) => tabBtn("feed:" + c.ticker, c.name, sub === c.ticker, "covered")).join("") +
    `<div class="group">Autres</div>` + tabBtn("feed:peers", "Peers", sub === "peers");
  const body = `<h3>${esc(label)}</h3><div class="toolbar">
      <select id="feed-category"><option value="">Toutes catégories</option>${Object.entries(CATEGORIES).map(([k, v]) =>
        `<option value="${k}" ${state.feedCat === k ? "selected" : ""}>${v}</option>`).join("")}</select>
      <label class="check"><input type="checkbox" id="feed-official" ${state.feedOfficial ? "checked" : ""}> Communiqués officiels seulement</label></div>
    <div id="feed-list">${'<div class="skeleton"></div>'.repeat(5)}</div>`;
  $("#view").innerHTML = marketStrip() + (sub === "all" ? `<div id="headlines"></div>` : "") + sideLayout(tabs, body);
  $("#feed-category").onchange = (e) => { state.feedCat = e.target.value; loadFeedList(); };
  $("#feed-official").onchange = (e) => { state.feedOfficial = e.target.checked; loadFeedList(); };
  if (sub === "all") loadHeadlines().catch(console.error);
  loadFeedList().catch(console.error);
}

// À la une : les sujets des 3 derniers jours, classés par importance puis par nombre de sources qui en parlent
async function loadHeadlines() {
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const cov = covered().map((c) => c.ticker);
  if (!cov.length) return;
  const rows = visibleNews(await q(sb.from("news").select("*").in("ticker", cov).gte("importance", 2).gte("published", since)
    .order("published", { ascending: false }).limit(200)));
  const top = clusterNews(rows).sort((a, b) => b.lead.importance - a.lead.importance || b.others.length - a.others.length || b.t - a.t).slice(0, 3);
  const box = $("#headlines");
  if (!top.length || !box) return;
  const colors = ["navy", "", "blue"];
  box.innerHTML = `<div class="section-head"><h2>À la une</h2><span class="muted small">3 derniers jours</span></div>
    <div class="tiles">${top.map(({ lead: n, others }, i) => `<a class="tile ${colors[i]}" href="${esc(n.url)}" target="_blank" rel="noopener">
      <div class="t-label">${esc(nameOf(n.ticker))} · ${esc(CATEGORIES[n.category] || "")}</div>
      <div class="t-title">${esc(cleanTitle(n))}</div>
      <div class="t-date">${esc(srcLabel(n))}${others.length ? ` et ${others.length} autre${others.length > 1 ? "s" : ""}` : ""} · ${fmtShort(n.published)}</div></a>`).join("")}</div>`;
}

async function loadFeedList() {
  const sub = state.sub || "all";
  let query = sb.from("news").select("*").gte("importance", state.minImp).order("published", { ascending: false }).limit(400);
  if (sub === "peers") query = query.in("ticker", peers().map((c) => c.ticker));
  else if (sub !== "all") query = query.eq("ticker", sub);
  if (state.feedCat) query = query.eq("category", state.feedCat);
  if (state.feedOfficial) query = query.in("source", [...OFFICIAL]);
  const rows = visibleNews(await q(query));
  const list = $("#feed-list");
  if (!list) return;
  list.innerHTML = rows.length ? newsListHtml(rows) : `<div class="empty">Aucune news pour ces filtres. Essayez « Tout » en haut de page.</div>`;
}

// ------------------------------------------------------------------ AGENDA
async function copyIcs() {
  try { await navigator.clipboard.writeText(CFG.calendarUrl); toast("Lien du calendrier copié"); }
  catch { openModal("Calendrier Outlook", `<p class="lead">Copiez ce lien, puis dans Outlook : Ajouter un calendrier › S'abonner à partir du web.</p><input readonly value="${esc(CFG.calendarUrl)}">`); }
}

async function renderAgenda() {
  hero({
    crumbs: [`<a href="#" data-go="agenda">Agenda</a>`],
    title: "Agenda",
    intro: "Publications de résultats, dividendes, assemblées et réunions des banques centrales, synchronisés avec Outlook.",
    chips: [["all", "Tout"], ["companies", "Sociétés"], ["macro", "Macro"]].map(([v, l]) =>
      `<button class="chip ${state.agendaType === v ? "active" : ""}" data-atype="${v}">${l}</button>`).join("") +
      `<button class="chip" id="hero-add-event">Ajouter un événement</button><button class="chip" id="hero-ics">Calendrier Outlook</button>`,
  });
  document.querySelectorAll("[data-atype]").forEach((b) => (b.onclick = () => { state.agendaType = b.dataset.atype; renderAgenda(); }));
  $("#hero-add-event").onclick = eventForm;
  $("#hero-ics").onclick = copyIcs;

  $("#view").innerHTML = `<div class="skeleton"></div><div class="skeleton"></div>`;
  const since = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  let rows = await q(sb.from("events").select("*").gte("date", since).order("date").order("time").limit(500));
  if (state.agendaType === "companies") rows = rows.filter((e) => e.ticker);
  if (state.agendaType === "macro") rows = rows.filter((e) => !e.ticker && e.type !== "CUSTOM");
  const months = [...new Set(rows.map((e) => e.date.slice(0, 7)))];
  const sub = months.includes(state.sub) ? state.sub : months[0];
  const monthName = (m) => { const s = dateFR(m + "-15", { month: "long", year: "numeric" }); return s[0].toUpperCase() + s.slice(1); };
  const tabs = months.map((m) => tabBtn("agenda:" + m, monthName(m), m === sub)).join("");
  const list = rows.filter((e) => sub && e.date.startsWith(sub)).map((e) => {
    const co = state.companies.find((c) => c.ticker === e.ticker);
    const d = new Date(e.date + "T12:00:00");
    const main = e.type === "CUSTOM" ? esc(e.title) : e.ticker ? esc(nameOf(e.ticker)) : esc(e.title.replace(/^(Fed|BCE) : /, ""));
    const subl = [e.time ? e.time.slice(0, 5) + " heure de Paris" : "", e.ticker && !e.confirmed ? "date estimée" : "",
      e.type === "CUSTOM" && e.ticker ? esc(nameOf(e.ticker)) : ""].filter(Boolean).join(" · ");
    return `<div class="event ${co?.status === "covered" ? "covered" : ""}"><div class="d"><b>${d.getDate()}</b><span>${d.toLocaleDateString("fr-FR", { weekday: "short" })}</span></div>
      <div class="w"><span class="type">${EVENT_TYPES[e.type] || e.type}</span>${main}${subl ? `<small>${subl}</small>` : ""}</div>
      ${e.type === "CUSTOM" ? `<button class="icon-btn" data-del-event="${esc(e.id)}" aria-label="Supprimer"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button>` : "<span></span>"}</div>`;
  }).join("");
  $("#view").innerHTML = sideLayout(tabs, `<h3>${sub ? monthName(sub) : "Agenda"}</h3>${list || `<div class="empty">Rien de prévu.</div>`}`);
  document.querySelectorAll("[data-del-event]").forEach((b) => (b.onclick = async () => {
    await q(sb.from("events").delete().eq("id", b.dataset.delEvent));
    toast("Événement supprimé"); renderAgenda();
  }));
}

function eventForm() {
  const opts = state.companies.map((c) => `<option value="${esc(c.ticker)}">${esc(c.name)}</option>`).join("");
  openModal("Nouvel événement", `<form class="form" id="event-form">
    <label>Titre<input name="title" required placeholder="Capital Markets Day, assemblée générale…"></label>
    <label>Date<input name="date" type="date" required></label>
    <label>Heure (optionnel, heure de Paris)<input name="time" type="time"></label>
    <label>Société (optionnel)<select name="ticker"><option value="">Aucune</option>${opts}</select></label>
    <div><button class="pill-btn">Ajouter</button></div></form>`);
  $("#event-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    await q(sb.from("events").insert({ id: "custom-" + crypto.randomUUID(), type: "CUSTOM", title: f.title, date: f.date,
      time: f.time || null, ticker: f.ticker || null, confirmed: true, source: "app" }));
    closeModal(); toast("Événement ajouté"); if (state.view === "agenda") renderAgenda();
  };
}

// ------------------------------------------------------------------ SOCIÉTÉS
async function renderCompanies() {
  const sub = state.companies.some((c) => c.ticker === state.sub) ? state.sub : covered()[0]?.ticker || state.companies[0]?.ticker;
  const c = state.companies.find((x) => x.ticker === sub);
  hero({
    crumbs: [`<a href="#" data-go="companies">Sociétés</a>`, ...(c ? [esc(c.name)] : [])],
    title: c ? c.name : "Sociétés",
    intro: c ? `${c.ticker} · ${c.status === "covered" ? "société couverte" : "peer"}. Cours, multiples, réaction aux résultats, comparables et dernières informations.`
      : "Ajoutez les sociétés que vous couvrez et leurs peers.",
    chips: `<button class="chip" id="hero-add-company">Ajouter une société</button>` + (c ? `<button class="chip" id="hero-edit">Modifier</button>` : ""),
  });
  $("#hero-add-company").onclick = () => companyForm(null);
  if (c) $("#hero-edit").onclick = () => companyForm(c);

  const tabs = `<div class="group">Couverture</div>` + covered().map((x) => tabBtn("companies:" + x.ticker, x.name, x.ticker === sub, "covered")).join("") +
    `<div class="group">Peers</div>` + peers().map((x) => tabBtn("companies:" + x.ticker, x.name, x.ticker === sub)).join("");
  if (!c) { $("#view").innerHTML = sideLayout(tabs, `<div class="empty">Aucune société pour l'instant.</div>`); return; }

  const p = state.prices[sub], chg = p?.change_pct == null ? null : Number(p.change_pct), ne = state.nextEarnings[sub];
  const muted = (state.profile.muted_tickers || []).includes(sub);
  const dLeft = ne ? daysTo(ne.date) : null;
  const body = `<div class="kpis">
      <div class="kpi"><span>Cours</span><b>${p?.close != null ? fmtNum(p.close) : "–"}</b></div>
      <div class="kpi"><span>Séance</span><b class="chg ${dir(chg)}">${chg == null ? "–" : fmtChg(chg)}</b></div>
      <div class="kpi"><span>Résultats</span><b>${ne ? dateFR(ne.date) : "–"}</b>${dLeft != null ? `<small class="muted small" style="display:block">dans ${dLeft} jour${dLeft > 1 ? "s" : ""}${ne.confirmed ? "" : ", date estimée"}</small>` : ""}</div>
      <div class="kpi"><span>Seuil d'alerte</span><b>± ${fmtNum(c.price_alert_pct, 0)} %</b></div></div>
    <div id="cd-fund"></div>
    <div class="actions"><button class="pill-btn light" id="cd-mute">${muted ? "Réactiver mes notifications" : "Couper mes notifications"}</button>
      <a class="pill-btn outline" data-go="feed:${esc(sub)}" href="#">Voir tout le fil</a></div>
    <div class="subhead">Cours de bourse</div><div id="cd-chart"><div class="skeleton" style="height:260px"></div></div>
    <div id="cd-reactions"></div>
    <div id="cd-comps"></div>
    <div class="subhead">Prochaines dates</div><div id="cd-events"><div class="skeleton"></div></div>
    <div class="subhead">Informations importantes</div><div id="cd-news"><div class="skeleton"></div></div>
    <div id="cd-about"></div>`;
  $("#view").innerHTML = sideLayout(tabs, body);
  $("#cd-mute").onclick = async () => {
    const set = new Set(state.profile.muted_tickers || []);
    muted ? set.delete(sub) : set.add(sub);
    await saveProfile({ muted_tickers: [...set] });
    toast(muted ? "Notifications réactivées" : "Notifications coupées pour " + c.name);
    renderCompanies();
  };

  const peerTickers = (c.peers || []).filter((t) => state.companies.some((x) => x.ticker === t));
  const since2y = new Date(Date.now() - 2 * 366 * 864e5).toISOString().slice(0, 10);
  const since1y = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
  const histOf = (t, since) => qs(sb.from("prices").select("date,close").eq("ticker", t).gte("date", since).order("date").limit(1000));
  const [news, events, hist, funds, earn, ...peerHist] = await Promise.all([
    q(sb.from("news").select("*").eq("ticker", sub).gte("importance", 2).order("published", { ascending: false }).limit(60)),
    q(sb.from("events").select("*").eq("ticker", sub).gte("date", todayISO()).order("date").limit(8)),
    histOf(sub, since2y),
    qs(sb.from("fundamentals").select("*").in("ticker", [sub, ...peerTickers])),
    qs(sb.from("earnings_history").select("*").eq("ticker", sub).order("date", { ascending: false }).limit(8)),
    ...peerTickers.map((t) => histOf(t, since1y)),
  ]);
  if (state.view !== "companies" || state.sub && state.sub !== sub) return;
  const fund = Object.fromEntries(funds.map((f) => [f.ticker, f.data || {}]));
  const series = hist.map((r) => ({ d: r.date, v: Number(r.close) })).filter((r) => r.v > 0);

  $("#cd-events").innerHTML = events.map((e) => `<div class="setting"><span>${EVENT_TYPES[e.type] || e.type}${e.confirmed ? "" : "<small>date estimée</small>"}</span>
    <span class="num">${dateFR(e.date, { day: "numeric", month: "long", year: "numeric" })}</span></div>`).join("") || `<div class="empty">Aucune date connue.</div>`;
  const vis = visibleNews(news);
  $("#cd-news").innerHTML = vis.length ? newsListHtml(vis.slice(0, 40), { byDay: false, date: true }) : `<div class="empty">Rien pour l'instant.</div>`;

  renderFundamentals(c, fund[sub], p?.close);
  renderChart(series, earn.map((e) => e.date));
  renderReactions(earn, series);
  const hists = { [sub]: series };
  peerTickers.forEach((t, i) => (hists[t] = peerHist[i].map((r) => ({ d: r.date, v: Number(r.close) }))));
  renderComps(sub, peerTickers, fund, hists);
  const f = fund[sub] || {};
  if (f.summary) $("#cd-about").innerHTML = `<div class="subhead">Profil</div><p class="about">${f.sector ? `<b>${esc(f.sector)}${f.industry ? " · " + esc(f.industry) : ""}${f.country ? " · " + esc(f.country) : ""}</b><br>` : ""}${esc(f.summary)}</p><p class="source-note">Source : Yahoo Finance (texte en anglais).</p>`;
}

function renderFundamentals(c, f, close) {
  const box = $("#cd-fund");
  if (!box || !f || !Object.keys(f).length) return;
  const cur = f.currency === "GBp" ? "GBP" : f.currency || "";
  const yieldPct = f.div_rate && close ? (f.div_rate / close) * 100 : null;
  const upside = f.target && close ? (f.target / close - 1) * 100 : null;
  const RECO = { strong_buy: "Achat fort", buy: "Achat", hold: "Conserver", underperform: "Sous-performance", sell: "Vente", strong_sell: "Vente forte" };
  let gauge = "";
  if (f.low_52w && f.high_52w && close) {
    const pos = Math.min(100, Math.max(0, ((close - f.low_52w) / (f.high_52w - f.low_52w)) * 100));
    gauge = `<div class="subhead" style="margin-top:22px">Plage sur 52 semaines</div><div class="gauge"><i style="left:calc(${pos.toFixed(1)}% - 1px)"></i></div>
      <div class="gauge-legend"><span>${fmtNum(f.low_52w)}</span><span>cours ${fmtNum(close)}</span><span>${fmtNum(f.high_52w)}</span></div>`;
  }
  box.innerHTML = `<div class="kpis" style="margin-top:0;border-top:0">
      <div class="kpi"><span>Capitalisation</span><b>${fmtBig(f.market_cap, cur)}</b></div>
      <div class="kpi"><span>VE / EBITDA</span><b>${fmtX(f.ev_ebitda)}</b></div>
      <div class="kpi"><span>PER 12 mois</span><b>${fmtX(f.pe_fwd)}</b></div>
      <div class="kpi"><span>Rendement</span><b>${yieldPct != null ? fmtNum(yieldPct, 1) + " %" : "–"}</b></div></div>
    ${f.target ? `<div class="setting" style="border-bottom:0;padding-top:4px"><span>Objectif moyen des analystes
      <small>${f.analysts ? f.analysts + " analystes · " : ""}${RECO[f.reco] || ""}</small></span>
      <span class="num">${fmtNum(f.target)} <span class="chg ${dir(upside)}">${upside != null ? `(${upside > 0 ? "+" : ""}${fmtNum(upside, 1)} %)` : ""}</span></span></div>` : ""}
    ${gauge}<p class="source-note" style="margin-bottom:18px">Multiples et consensus : Yahoo Finance, mis à jour chaque matin. Indicatif, à recouper avec FactSet.</p>`;
}

const RANGES = { "1M": 31, "3M": 92, "6M": 183, "YTD": 0, "1A": 366, "2A": 732 };
function renderChart(series, earnDates) {
  const box = $("#cd-chart");
  if (!box) return;
  if (series.length < 5) {
    box.innerHTML = `<div class="empty">Historique en cours de constitution : il sera complet après le prochain passage du matin.</div>`;
    return;
  }
  const draw = () => {
    const days = RANGES[state.range];
    const from = state.range === "YTD" ? todayISO().slice(0, 4) + "-01-01" : new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
    const s = series.filter((r) => r.d >= from);
    if (s.length < 2) { box.querySelector(".chart").innerHTML = `<div class="empty">Pas assez de données sur cette période.</div>`; return; }
    const perf = (s.at(-1).v / s[0].v - 1) * 100;
    box.querySelector(".perf").innerHTML = `<span class="chg ${dir(perf)}">${fmtChg(perf)}</span> sur la période · plus haut ${fmtNum(Math.max(...s.map((r) => r.v)))} · plus bas ${fmtNum(Math.min(...s.map((r) => r.v)))}`;
    const el = box.querySelector(".chart");
    const W = el.clientWidth || 700, H = el.clientHeight || 260, padR = 52, padB = 22, padT = 10;
    const vals = s.map((r) => r.v), min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
    const lo = min - span * 0.06, hi = max + span * 0.06;
    const X = (i) => (i / (s.length - 1)) * (W - padR), Y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const line = s.map((r, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(r.v).toFixed(1)}`).join("");
    const ticks = Array.from({ length: 4 }, (_, k) => lo + ((hi - lo) * (k + 0.5)) / 4);
    const nX = Math.min(5, s.length);
    const xLabels = Array.from({ length: nX }, (_, k) => Math.round((k * (s.length - 1)) / Math.max(1, nX - 1)));
    const marks = earnDates.filter((d) => d >= s[0].d).map((d) => s.findIndex((r) => r.d >= d)).filter((i) => i >= 0);
    const short = (d) => new Date(d + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short", ...(days > 200 || state.range === "YTD" ? { year: "2-digit" } : {}) });
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}">
      <defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#244A7C" stop-opacity=".16"/><stop offset="1" stop-color="#244A7C" stop-opacity="0"/></linearGradient></defs>
      <g class="grid">${ticks.map((v) => `<line x1="0" x2="${W - padR}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${W - padR + 8}" y="${Y(v) + 4}">${fmtNum(v, v >= 1000 ? 0 : 2)}</text>`).join("")}
        ${xLabels.map((i, k) => `<text x="${X(i)}" y="${H - 4}" text-anchor="${k === 0 ? "start" : k === nX - 1 ? "end" : "middle"}">${short(s[i].d)}</text>`).join("")}</g>
      <path class="area" d="${line}L${X(s.length - 1)},${H - padB}L0,${H - padB}Z"/>
      <path class="line" d="${line}"/>
      <g class="mark">${marks.map((i) => `<line x1="${X(i)}" x2="${X(i)}" y1="${padT}" y2="${H - padB}"/><circle cx="${X(i)}" cy="${H - padB}" r="3.5"/>`).join("")}</g>
      <g class="cross" style="display:none"><line y1="${padT}" y2="${H - padB}"/><circle r="4.5"/></g>
    </svg><div class="tip" style="display:none"></div>`;
    const cross = el.querySelector(".cross"), tip = el.querySelector(".tip");
    const move = (ev) => {
      const r = el.getBoundingClientRect();
      const i = Math.max(0, Math.min(s.length - 1, Math.round(((ev.clientX - r.left) / (W - padR)) * (s.length - 1))));
      cross.style.display = ""; tip.style.display = "";
      cross.querySelector("line").setAttribute("x1", X(i)); cross.querySelector("line").setAttribute("x2", X(i));
      cross.querySelector("circle").setAttribute("cx", X(i)); cross.querySelector("circle").setAttribute("cy", Y(s[i].v));
      const ch = (s[i].v / s[0].v - 1) * 100;
      tip.innerHTML = `${dateFR(s[i].d, { day: "numeric", month: "short", year: "numeric" })} · <b>${fmtNum(s[i].v)}</b> · ${ch > 0 ? "+" : ""}${fmtNum(ch, 1)} %${marks.includes(i) ? " · résultats" : ""}`;
      tip.style.left = Math.min(Math.max(X(i), 90), W - 90) + "px";
    };
    el.onpointermove = move; el.onpointerdown = move;
    el.onpointerleave = () => { cross.style.display = "none"; tip.style.display = "none"; };
  };
  box.innerHTML = `<div class="chart-head"><div class="perf"></div><div class="ranges">${Object.keys(RANGES).map((k) =>
    `<button data-range="${k}" class="${k === state.range ? "on" : ""}">${k}</button>`).join("")}</div></div>
    <div class="chart"></div>
    <p class="source-note"><i style="display:inline-block;width:14px;border-top:1.5px dashed #ECB266;vertical-align:middle;margin-right:6px"></i>publication de résultats · survolez ou touchez le graphique pour lire un cours</p>`;
  box.querySelectorAll("[data-range]").forEach((b) => (b.onclick = () => {
    state.range = b.dataset.range;
    box.querySelectorAll("[data-range]").forEach((x) => x.classList.toggle("on", x === b));
    draw();
  }));
  draw();
  window.onresize = () => { clearTimeout(renderChart._t); renderChart._t = setTimeout(() => $("#cd-chart .chart") && draw(), 150); };
}

// Réaction du cours : clôture de la veille de la publication -> clôture du lendemain (couvre avant ouverture et après clôture)
function reaction(series, date) {
  const i = series.findIndex((r) => r.d >= date);
  if (i <= 0) return null;
  const after = series[i].d === date ? i + 1 : i;
  if (after >= series.length) return null;
  return (series[after].v / series[i - 1].v - 1) * 100;
}
function renderReactions(earn, series) {
  const box = $("#cd-reactions");
  if (!box || !earn.length) return;
  const rows = earn.map((e) => ({ ...e, move: reaction(series, e.date) }));
  const moves = rows.map((r) => r.move).filter((v) => v != null);
  const avgAbs = moves.length ? moves.reduce((a, b) => a + Math.abs(b), 0) / moves.length : null;
  const beats = rows.filter((r) => r.surprise_pct != null && r.surprise_pct > 0).length;
  box.innerHTML = `<div class="subhead">Résultats publiés et réaction du cours</div>
    <p class="lead" style="margin:14px 0 10px">${beats} publication${beats > 1 ? "s" : ""} sur ${rows.length} au-dessus du consensus.
      ${avgAbs != null ? `Mouvement moyen de ${fmtNum(avgAbs, 1)} % (en valeur absolue) autour des résultats.` : ""}</p>
    <div class="table-wrap"><table class="data"><thead><tr><th>Publication</th><th>BPA attendu</th><th>BPA publié</th><th>Surprise</th><th>Réaction du cours</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${dateFR(r.date, { day: "numeric", month: "short", year: "numeric" })}</td>
      <td>${r.eps_estimate != null ? fmtNum(r.eps_estimate) : "–"}</td><td>${r.eps_actual != null ? fmtNum(r.eps_actual) : "–"}</td>
      ${pctCell(r.surprise_pct)}${pctCell(r.move)}</tr>`).join("")}</tbody></table></div>
    <p class="source-note">BPA : Yahoo Finance. Réaction : clôture de la veille de la publication jusqu'à la clôture du lendemain.</p>`;
}

function perfSince(s, days, ytd = false) {
  if (!s || s.length < 2) return null;
  const from = ytd ? todayISO().slice(0, 4) + "-01-01" : new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const base = s.find((r) => r.d >= from);
  if (!base || base === s.at(-1) || s[0].d > from && !ytd && days > 40) return null;
  return (s.at(-1).v / base.v - 1) * 100;
}
function renderComps(sub, peerTickers, fund, hists) {
  const box = $("#cd-comps");
  if (!box || !peerTickers.length) return;
  const all = [sub, ...peerTickers];
  const row = (t) => {
    const f = fund[t] || {}, s = hists[t];
    return { t, cap: f.market_cap, cur: f.currency === "GBp" ? "GBP" : f.currency, ev: f.ev_ebitda, pe: f.pe_fwd,
      m1: perfSince(s, 31), ytd: perfSince(s, 0, true), y1: perfSince(s, 365) };
  };
  const rows = all.map(row);
  const med = (k) => {
    const v = rows.slice(1).map((r) => r[k]).filter((x) => x != null && isFinite(x) && x > (k === "ev" || k === "pe" ? 0 : -1e9)).sort((a, b) => a - b);
    if (!v.length) return null;
    const m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  };
  const line = (r, cls = "") => `<tr class="${cls}" ${cls ? "" : `data-go="companies:${esc(r.t)}"`}><td>${cls === "median" ? "Médiane des peers" : esc(nameOf(r.t))}</td>
    <td>${cls === "median" ? "" : fmtBig(r.cap, r.cur)}</td><td>${fmtX(r.ev)}</td><td>${fmtX(r.pe)}</td>${pctCell(r.m1)}${pctCell(r.ytd)}${pctCell(r.y1)}</tr>`;
  box.innerHTML = `<div class="subhead">Comparables</div><div class="table-wrap" style="margin-top:14px"><table class="data">
    <thead><tr><th>Société</th><th>Capitalisation</th><th>VE / EBITDA</th><th>PER 12 mois</th><th>1 mois</th><th>YTD</th><th>1 an</th></tr></thead>
    <tbody>${line(rows[0], "me")}${rows.slice(1).map((r) => line(r)).join("")}
    ${rows.length > 2 ? line({ ev: med("ev"), pe: med("pe"), m1: med("m1"), ytd: med("ytd"), y1: med("y1") }, "median") : ""}</tbody></table></div>
    <p class="source-note">Peers définis sur la fiche (bouton Modifier). Multiples Yahoo Finance, performances calculées sur les clôtures.</p>`;
}

function companyForm(c) {
  const isNew = !c;
  c = c || { status: "covered", price_alert_pct: 5, aliases: [], peers: [] };
  openModal(isNew ? "Ajouter une société" : "Modifier " + c.name, `<form class="form" id="company-form">
    ${isNew ? `<label>Rechercher une société (nom ou ticker)<input id="co-search" placeholder="Schneider, Siemens Energy, NVDA…" autocomplete="off"></label>
      <div id="co-suggest" class="suggest"></div>` : ""}
    <label>Nom<input name="name" required value="${esc(c.name || "")}"></label>
    <label>Ticker Yahoo Finance<input name="ticker" required ${isNew ? "" : "readonly"} value="${esc(c.ticker || "")}" placeholder="SU.PA, NVDA, ENR.DE…"></label>
    <label>Statut<select name="status">
      <option value="covered" ${c.status === "covered" ? "selected" : ""}>Couverture (alertes)</option>
      <option value="peer" ${c.status === "peer" ? "selected" : ""}>Peer (fil seulement)</option></select></label>
    <label>Seuil d'alerte de cours (± % sur la journée)<input name="price_alert_pct" type="number" step="0.5" min="1" value="${Number(c.price_alert_pct)}"></label>
    <label>Noms utilisés dans la presse (séparés par des virgules)<input name="aliases" value="${esc((c.aliases || []).join(", "))}"></label>
    <label>Peers (tickers séparés par des virgules)<input name="peers" value="${esc((c.peers || []).join(", "))}" placeholder="ABBN.SW, LR.PA"></label>
    <label>CIK SEC (sociétés US : trouvé automatiquement si vide)<input name="cik" value="${esc(c.cik || "")}" placeholder="automatique"></label>
    <label>Flux RSS officiels (un par ligne, optionnel)<textarea name="feeds" rows="2">${esc((c.feeds || []).join("\n"))}</textarea></label>
    <p id="company-error" class="error"></p>
    <div class="actions"><button class="pill-btn">${isNew ? "Ajouter" : "Enregistrer"}</button>
    ${isNew ? "" : `<button type="button" class="pill-btn danger" id="company-delete">Retirer de la veille</button>`}</div>
  </form>`);
  if (isNew) setupCompanySearch();
  const list = (s) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  $("#company-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const row = { ticker: f.ticker.trim().toUpperCase(), name: f.name.trim(), status: f.status, price_alert_pct: Number(f.price_alert_pct) || 5,
      aliases: list(f.aliases).length ? list(f.aliases) : [f.name.trim()], peers: list(f.peers).map((t) => t.toUpperCase()),
      cik: f.cik.trim() || null, feeds: list(f.feeds), active: true };
    if (!/^[A-Z0-9.^=-]{1,15}$/.test(row.ticker)) { $("#company-error").textContent = "Ticker invalide : choisissez une société dans la recherche."; return; }
    const { error } = await sb.from("companies").upsert(row);
    if (error) { $("#company-error").textContent = "Ajout impossible : " + error.message; return; }
    closeModal();
    toast(isNew ? `${row.name} ajoutée : premières news au prochain passage` : "Enregistré");
    await loadCompanies(); go("companies", row.ticker);
  };
  if (!isNew) $("#company-delete").onclick = async () => {
    await q(sb.from("companies").update({ active: false }).eq("ticker", c.ticker));
    closeModal(); toast(c.name + " retirée"); await loadCompanies(); go("companies");
  };
}

function setupCompanySearch() {
  const input = $("#co-search"), box = $("#co-suggest");
  let timer, seq = 0;
  input.oninput = () => {
    clearTimeout(timer);
    const term = input.value.trim();
    if (term.length < 2) { box.innerHTML = ""; return; }
    timer = setTimeout(async () => {
      const my = ++seq;
      box.innerHTML = `<div class="muted small">Recherche…</div>`;
      const { data, error } = await sb.functions.invoke("search", { body: { q: term } });
      if (my !== seq) return;
      if (error || !Array.isArray(data)) {
        box.innerHTML = `<div class="muted small">Recherche indisponible pour le moment. Saisissez le nom et le ticker à la main
          (<a href="https://finance.yahoo.com/lookup?s=${encodeURIComponent(term)}" target="_blank" rel="noopener">trouver le ticker</a>).</div>`;
        return;
      }
      if (!data.length) { box.innerHTML = `<div class="muted small">Aucun résultat.</div>`; return; }
      box.innerHTML = data.map((r, i) => `<button type="button" class="suggest-item" data-i="${i}">
        <b>${esc(r.name)}</b><span>${esc(r.ticker)} · ${esc(r.exchange)}</span></button>`).join("");
      box.querySelectorAll(".suggest-item").forEach((b) => (b.onclick = () => {
        const r = data[Number(b.dataset.i)];
        const clean = r.name.replace(/\s+(S\.?A\.?|SE|N\.?V\.?|AG|plc|PLC|Inc\.?|Corp(oration)?\.?|Co\.?|Ltd\.?|Holdings?|Group)$/i, "").replace(/,$/, "").trim();
        $("#company-form [name=name]").value = clean;
        $("#company-form [name=ticker]").value = r.ticker;
        $("#company-form [name=aliases]").value = clean;
        box.innerHTML = `<div class="small">Sélectionnée : ${esc(r.name)} (${esc(r.ticker)}, ${esc(r.exchange)})</div>`;
      }));
    }, 300);
  };
}

// ------------------------------------------------------------------ RÉGLAGES
function renderSettings() {
  const sub = SETTINGS_TABS[state.sub] ? state.sub : "notifications";
  hero({
    crumbs: [`<a href="#" data-go="settings">Réglages</a>`, esc(SETTINGS_TABS[sub])],
    title: SETTINGS_TABS[sub],
    intro: "Chaque membre règle ses propres notifications : priorités, sources, alertes de cours et heures de silence.",
  });
  const tabs = Object.entries(SETTINGS_TABS).map(([k, v]) => tabBtn("settings:" + k, v, k === sub)).join("");
  const toggle = (key, label, help = "") => `<div class="setting"><span>${label}${help ? `<small>${help}</small>` : ""}</span>
    <label class="toggle"><input type="checkbox" data-pref="${key}" ${state.profile[key] ? "checked" : ""}><i></i></label></div>`;
  let body = "";
  if (sub === "notifications") body = `<p class="lead" id="push-status"></p><div class="actions"><button id="push-btn" class="pill-btn">Activer les notifications</button>
    <button id="push-test" class="pill-btn light hidden">Tester</button></div>`;
  if (sub === "priorites") {
    const levels = state.profile.category_levels || {};
    body = `<p class="lead">Notification : alerte immédiate. Fil : visible dans l'app seulement. Masqué : jamais affiché.</p>` +
      Object.entries(CATEGORIES).map(([k, v]) => `<div class="setting"><span>${v}</span><div class="seg" data-cat="${k}">${[["push", "Notification"], ["recap", "Fil"], ["off", "Masqué"]]
        .map(([val, lab]) => `<button data-val="${val}" class="${(levels[k] || "recap") === val ? "on" : ""}">${lab}</button>`).join("")}</div></div>`).join("");
  }
  if (sub === "sources") {
    const chosen = new Set(state.profile.sources?.length ? state.profile.sources : PRESS);
    body = `<p class="lead">Seules ces sources apparaissent et déclenchent des notifications. Les communiqués officiels (SEC, sociétés) sont toujours inclus.</p>
      <div class="sources" id="sources">${PRESS.map((p) => `<label class="src"><input type="checkbox" value="${esc(p)}" ${chosen.has(p) ? "checked" : ""}> ${esc(p)}</label>`).join("")}</div>`;
  }
  if (sub === "alertes") body = toggle("official_only", "Communiqués officiels seulement", "La presse n'envoie pas de notification") +
    toggle("price_alerts", "Alertes de cours", "Seuil réglable sur chaque fiche société") + toggle("earnings_reminder", "Rappel la veille des résultats") +
    toggle("macro_reminder", "Rappel la veille Fed, BCE") + toggle("peer_push", "Notifications pour les peers");
  if (sub === "silence") {
    const hours = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, "0")} h</option>`).join("");
    body = `<p class="lead">Aucune notification sur ce créneau, sauf les rappels de la veille. Tout reste visible dans le fil.</p>
      <div class="setting"><span>Début</span><select id="quiet-start" style="max-width:140px">${hours}</select></div>
      <div class="setting"><span>Fin</span><select id="quiet-end" style="max-width:140px">${hours}</select></div>`;
  }
  if (sub === "compte") body = `<div class="setting"><span>Connecté en tant que<small>${esc(state.user.email)}</small></span>
    <button class="pill-btn light" id="logout2">Se déconnecter</button></div>`;
  $("#view").innerHTML = sideLayout(tabs, body);

  document.querySelectorAll(".seg").forEach((seg) => seg.querySelectorAll("button").forEach((b) => (b.onclick = async () => {
    await saveProfile({ category_levels: { ...(state.profile.category_levels || {}), [seg.dataset.cat]: b.dataset.val } });
    seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    toast("Enregistré");
  })));
  document.querySelectorAll("[data-pref]").forEach((i) => (i.onchange = async () => { await saveProfile({ [i.dataset.pref]: i.checked }); toast("Enregistré"); }));
  $("#sources")?.querySelectorAll("input").forEach((i) => (i.onchange = async () => {
    const sel = [...$("#sources").querySelectorAll("input:checked")].map((x) => x.value);
    await saveProfile({ sources: sel.length === PRESS.length ? [] : sel });
    toast("Enregistré");
  }));
  for (const [id, key] of [["#quiet-start", "quiet_start"], ["#quiet-end", "quiet_end"]]) {
    const el = $(id); if (!el) continue;
    el.value = state.profile[key];
    el.onchange = async () => { await saveProfile({ [key]: Number(el.value) }); toast("Enregistré"); };
  }
  $("#logout2")?.addEventListener("click", async () => { await sb.auth.signOut(); location.reload(); });
  if (sub === "notifications") renderPushStatus();
}

// ------------------------------------------------------------------ RECHERCHE RAPIDE (Ctrl K ou /)
function openSearch() {
  if (!state.user) return;
  closeMega();
  $("#search").classList.remove("hidden");
  const input = $("#search-input");
  input.value = "";
  renderSearch("");
  setTimeout(() => input.focus(), 30);
}
function closeSearch() { $("#search")?.classList.add("hidden"); }
$("#search").onclick = (e) => { if (e.target.id === "search") closeSearch(); };
let searchTimer, searchSeq = 0;
$("#search-input").oninput = (e) => {
  clearTimeout(searchTimer);
  const term = e.target.value.trim();
  renderSearch(term);
  if (term.length >= 3) searchTimer = setTimeout(() => searchNews(term), 220);
};
$("#search-input").onkeydown = (e) => {
  const items = [...document.querySelectorAll("#search-results a")];
  if (!items.length) return;
  let i = items.findIndex((a) => a.classList.contains("sel"));
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    i = e.key === "ArrowDown" ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
    items.forEach((a, k) => a.classList.toggle("sel", k === i));
    items[i].scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") {
    e.preventDefault();
    (items[i] || items[0]).click();
  }
};
const norm = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
function renderSearch(term) {
  const t = norm(term);
  const cos = state.companies.filter((c) => !t || norm(c.name).includes(t) || norm(c.ticker).includes(t) || (c.aliases || []).some((a) => norm(a).includes(t)));
  const pages = [["Fil d'actualité", "feed"], ["Agenda", "agenda"], ["Notifications", "settings:notifications"], ["Priorités", "settings:priorites"],
    ["Sources de presse", "settings:sources"], ["Heures de silence", "settings:silence"]].filter(([l]) => t && norm(l).includes(t));
  $("#search-results").innerHTML =
    (cos.length ? `<div class="grp">Sociétés</div>` + cos.slice(0, 8).map((c) => `<a href="#" data-go="companies:${esc(c.ticker)}">${esc(c.name)}
      <small>${esc(c.ticker)} · ${c.status === "covered" ? "couverture" : "peer"}${state.prices[c.ticker]?.change_pct != null ? " · " + fmtChg(Number(state.prices[c.ticker].change_pct)) : ""}</small></a>`).join("") : "") +
    (pages.length ? `<div class="grp">Pages</div>` + pages.map(([l, g]) => `<a href="#" data-go="${g}">${l}</a>`).join("") : "") +
    `<div id="search-news">${t.length >= 3 ? `<div class="grp">News</div><div class="empty small">Recherche…</div>` : t ? "" : `<div class="empty small muted">Tapez au moins 3 lettres pour chercher dans les news des 12 derniers mois.</div>`}</div>`;
  document.querySelector("#search-results a")?.classList.add("sel");
}
async function searchNews(term) {
  const my = ++searchSeq;
  const safe = term.replace(/[%,()*]/g, " ");
  const rows = visibleNews(await qs(sb.from("news").select("*").ilike("title", `%${safe}%`).order("published", { ascending: false }).limit(15)));
  if (my !== searchSeq || !$("#search-news")) return;
  $("#search-news").innerHTML = `<div class="grp">News</div>` + (rows.length ? rows.map((n) => `<a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(cleanTitle(n))}
    <small>${esc(nameOf(n.ticker))} · ${esc(srcLabel(n))} · ${n.published ? fmtShort(n.published) : ""}</small></a>`).join("") : `<div class="empty small">Aucune news ne contient « ${esc(term)} ».</div>`);
  if (!document.querySelector("#search-results a.sel")) document.querySelector("#search-results a")?.classList.add("sel");
}

// ------------------------------------------------------------------ NOTIFICATIONS PUSH
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

async function registerSW() {
  if ("serviceWorker" in navigator) {
    try { await navigator.serviceWorker.register("sw.js"); } catch (e) { console.warn(e); }
  }
}

async function renderPushStatus() {
  const status = $("#push-status"), btn = $("#push-btn");
  if (!status) return;
  $("#push-test").classList.add("hidden");
  if (isIOS && !isStandalone) {
    status.textContent = "Sur iPhone, ouvrez Vela dans Safari, touchez Partager puis « Sur l'écran d'accueil ». Ouvrez ensuite Vela depuis l'icône pour activer les notifications.";
    btn.classList.add("hidden"); return;
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    status.textContent = "Ce navigateur ne gère pas les notifications push."; btn.classList.add("hidden"); return;
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub && Notification.permission === "granted") {
    status.textContent = "Les notifications sont actives sur cet appareil.";
    btn.textContent = "Désactiver sur cet appareil"; btn.classList.remove("hidden");
    $("#push-test").classList.remove("hidden");
    btn.onclick = async () => {
      await sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      await sub.unsubscribe(); renderPushStatus();
    };
  } else if (Notification.permission === "denied") {
    status.textContent = "Notifications bloquées. Autorisez-les dans les réglages du téléphone (Réglages › Notifications › Vela).";
    btn.classList.add("hidden");
  } else {
    status.textContent = "Recevez les alertes importantes, même lorsque l'app est fermée.";
    btn.textContent = "Activer les notifications"; btn.classList.remove("hidden");
    btn.onclick = enablePush;
  }
}

function b64ToUint8(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function enablePush() {
  const cfg = await q(sb.from("app_config").select("value").eq("key", "vapid_public"));
  if (!cfg.length) { toast("Le serveur prépare les notifications, réessayez dans 10 minutes."); return; }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") { renderPushStatus(); return; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(cfg[0].value) });
  const j = sub.toJSON();
  await q(sb.from("push_subscriptions").upsert({ endpoint: j.endpoint, user_id: state.user.id, p256dh: j.keys.p256dh,
    auth: j.keys.auth, device: (isIOS ? "iPhone" : navigator.platform) || "appareil" }));
  toast("Notifications activées");
  renderPushStatus();
}

document.addEventListener("click", async (e) => {
  if (e.target.id !== "push-test") return;
  const reg = await navigator.serviceWorker.ready;
  reg.showNotification("Vela · test", { body: "Les notifications fonctionnent sur cet appareil.", icon: "icons/icon-192.png" });
});

// ------------------------------------------------------------------ démarrage
if (!CFG.supabaseUrl.startsWith("http")) {
  document.body.innerHTML = `<div class="empty">Vela n'est pas encore configurée (config.js).</div>`;
} else {
  const { data } = await sb.auth.getSession();
  if (data.session?.user) start(data.session.user);
  else $("#login").classList.remove("hidden");
}
