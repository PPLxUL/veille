// Vela : application de veille (front-end). Données et comptes : Supabase.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CFG = window.VELA_CONFIG;
const sb = createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);

const CATEGORIES = {
  resultats: "Résultats", guidance: "Guidance", ma: "M&A", dirigeants: "Dirigeants",
  notation: "Analystes / notation", contrat: "Contrats", capital: "Capital / dividende",
  juridique: "Juridique", restructuration: "Restructuration", evenement: "Événements", autre: "Autres",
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

const state = { user: null, profile: null, companies: [], prices: {}, nextEarnings: {}, view: "feed", sub: null,
  minImp: 2, agendaType: "all", feedCat: "", feedOfficial: false };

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
  const [v, s] = (location.hash.slice(1) || "feed").split(":");
  go(["feed", "agenda", "companies", "settings"].includes(v) ? v : "feed", s ? decodeURIComponent(s) : null, false);
  registerSW();
}

// ------------------------------------------------------------------ navigation
function go(view, sub = null, push = true) {
  state.view = view;
  state.sub = sub;
  if (push) history.replaceState(null, "", "#" + view + (sub ? ":" + encodeURIComponent(sub) : ""));
  closeMega();
  document.querySelectorAll(".main-nav button").forEach((b) => b.classList.toggle("active", (b.dataset.nav || b.dataset.mega) === view));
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
document.querySelectorAll("[data-nav]").forEach((b) => (b.onclick = () => go(b.dataset.nav)));
document.querySelectorAll("[data-mega]").forEach((b) => (b.onclick = () => openMega(b.dataset.mega)));
$("#burger").onclick = () => openMega();
$("#mega-close").onclick = closeMega;
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeMega(); closeModal(); } });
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
  const prices = await q(sb.from("prices").select("*").order("date", { ascending: false }).limit(500));
  state.prices = {};
  for (const p of prices) if (!state.prices[p.ticker]) state.prices[p.ticker] = p;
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
function newsRow(n) {
  const official = OFFICIAL.has(n.source);
  return `<a class="news imp-${n.importance}" href="${esc(n.url)}" target="_blank" rel="noopener">
    <div class="meta"><span class="imp"></span><b>${esc(nameOf(n.ticker))}</b><i>·</i>
      <span class="${official ? "official" : ""}">${esc(srcLabel(n))}</span><i>·</i><span>${esc(CATEGORIES[n.category] || n.category)}</span>
      <i>·</i><span class="num">${n.published ? fmtTime(n.published) : ""}</span></div>
    <div class="title">${esc(n.title)}</div></a>`;
}
function marketStrip() {
  const cov = covered().map((c) => c.ticker);
  const items = [...Object.keys(INDEX_NAMES), ...cov].filter((t) => state.prices[t]);
  if (!items.length) return "";
  return `<div class="market">${items.map((t) => {
    const p = state.prices[t], chg = p.change_pct == null ? null : Number(p.change_pct);
    return `<a href="#" ${INDEX_NAMES[t] ? "" : `data-go="companies:${esc(t)}"`} class="quote ${cov.includes(t) ? "covered" : ""}">
      <div class="q-name">${esc(nameOf(t))}</div><div class="q-val">${p.close != null ? fmtNum(p.close, INDEX_NAMES[t] ? 0 : 2) : "–"}</div>
      <div class="chg ${dir(chg)}">${fmtChg(chg)}</div></a>`;
  }).join("")}</div>`;
}

function renderFeed() {
  const sub = state.sub || "all";
  const label = sub === "all" ? "Toutes les sociétés" : sub === "peers" ? "Peers" : nameOf(sub);
  hero({
    crumbs: [`<a href="#" data-go="feed">Fil d'actualité</a>`, ...(sub !== "all" ? [esc(label)] : [])],
    title: sub === "all" ? "Fil d'actualité" : label,
    intro: "Communiqués officiels et presse reconnue sur les sociétés que vous couvrez, classés par importance.",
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

async function loadHeadlines() {
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const cov = covered().map((c) => c.ticker);
  if (!cov.length) return;
  const rows = visibleNews(await q(sb.from("news").select("*").in("ticker", cov).gte("importance", 3).gte("published", since)
    .order("published", { ascending: false }).limit(12))).slice(0, 3);
  const box = $("#headlines");
  if (!rows.length || !box) return;
  const colors = ["navy", "", "blue"];
  box.innerHTML = `<div class="section-head"><h2>À la une</h2><span class="muted small">7 derniers jours</span></div>
    <div class="tiles">${rows.map((n, i) => `<a class="tile ${colors[i]}" href="${esc(n.url)}" target="_blank" rel="noopener">
      <div class="t-label">${esc(nameOf(n.ticker))} · ${esc(CATEGORIES[n.category] || "")}</div>
      <div class="t-title">${esc(n.title)}</div><div class="t-date">${esc(srcLabel(n))} · ${fmtShort(n.published)}</div></a>`).join("")}</div>`;
}

async function loadFeedList() {
  const sub = state.sub || "all";
  let query = sb.from("news").select("*").gte("importance", state.minImp).order("published", { ascending: false }).limit(300);
  if (sub === "peers") query = query.in("ticker", peers().map((c) => c.ticker));
  else if (sub !== "all") query = query.eq("ticker", sub);
  if (state.feedCat) query = query.eq("category", state.feedCat);
  if (state.feedOfficial) query = query.in("source", [...OFFICIAL]);
  const rows = visibleNews(await q(query));
  const list = $("#feed-list");
  if (!list) return;
  if (!rows.length) { list.innerHTML = `<div class="empty">Aucune news pour ces filtres. Essayez « Tout » en haut de page.</div>`; return; }
  let html = "", day = "";
  for (const n of rows) {
    const d = n.published ? fmtDay(n.published) : "";
    if (d !== day) { html += `<div class="daylabel">${esc(d)}</div>`; day = d; }
    html += newsRow(n);
  }
  list.innerHTML = html;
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
    intro: c ? `${c.ticker} · ${c.status === "covered" ? "société couverte" : "peer"}. Cours, prochaines dates et dernières informations importantes.`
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
  const body = `<div class="kpis">
      <div class="kpi"><span>Cours</span><b>${p?.close != null ? fmtNum(p.close) : "–"}</b></div>
      <div class="kpi"><span>Séance</span><b class="chg ${dir(chg)}">${chg == null ? "–" : fmtChg(chg)}</b></div>
      <div class="kpi"><span>Résultats</span><b>${ne ? dateFR(ne.date) : "–"}</b></div>
      <div class="kpi"><span>Seuil d'alerte</span><b>± ${fmtNum(c.price_alert_pct, 0)} %</b></div></div>
    <div class="actions"><button class="pill-btn light" id="cd-mute">${muted ? "Réactiver mes notifications" : "Couper mes notifications"}</button>
      <a class="pill-btn outline" data-go="feed:${esc(sub)}" href="#">Voir tout le fil</a></div>
    ${c.peers?.length ? `<div class="subhead">Peers</div><div class="peers">${c.peers.map((t) => state.companies.some((x) => x.ticker === t)
      ? `<a href="#" class="pill-btn light" data-go="companies:${esc(t)}">${esc(nameOf(t))}</a>`
      : `<span class="pill-btn outline" title="Non suivi : ajoutez-le comme peer">${esc(t)}</span>`).join("")}</div>` : ""}
    <div class="subhead">Prochaines dates</div><div id="cd-events"><div class="skeleton"></div></div>
    <div class="subhead">Informations importantes</div><div id="cd-news"><div class="skeleton"></div></div>`;
  $("#view").innerHTML = sideLayout(tabs, body);
  $("#cd-mute").onclick = async () => {
    const set = new Set(state.profile.muted_tickers || []);
    muted ? set.delete(sub) : set.add(sub);
    await saveProfile({ muted_tickers: [...set] });
    toast(muted ? "Notifications réactivées" : "Notifications coupées pour " + c.name);
    renderCompanies();
  };
  const [news, events] = await Promise.all([
    q(sb.from("news").select("*").eq("ticker", sub).gte("importance", 2).order("published", { ascending: false }).limit(30)),
    q(sb.from("events").select("*").eq("ticker", sub).gte("date", todayISO()).order("date").limit(8)),
  ]);
  if (state.view !== "companies") return;
  $("#cd-events").innerHTML = events.map((e) => `<div class="setting"><span>${EVENT_TYPES[e.type] || e.type}${e.confirmed ? "" : "<small>date estimée</small>"}</span>
    <span class="num">${dateFR(e.date, { day: "numeric", month: "long", year: "numeric" })}</span></div>`).join("") || `<div class="empty">Aucune date connue.</div>`;
  const vis = visibleNews(news).slice(0, 15);
  $("#cd-news").innerHTML = vis.map(newsRow).join("") || `<div class="empty">Rien pour l'instant.</div>`;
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
