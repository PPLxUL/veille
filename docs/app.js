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
const SOURCE_LABEL = { sec: "SEC", rss: "Communiqué", google_news: "Presse" };

const state = { user: null, profile: null, companies: [], prices: {}, nextEarnings: {}, minImp: 2 };

// ------------------------------------------------------------------ utilitaires
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nameOf = (t) => state.companies.find((c) => c.ticker === t)?.name || t || "";
const fmtDay = (d) => new Date(d).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Paris" });
const fmtTime = (d) => new Date(d).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
const fmtNum = (v, d = 2) => Number(v).toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtChg = (v) => v == null ? "" : `${v > 0 ? "▲" : v < 0 ? "▼" : ""} ${v > 0 ? "+" : ""}${fmtNum(v, 1)} %`.trim();
const dir = (v) => (v == null || Math.abs(v) < 0.05 ? "flat" : v > 0 ? "up" : "down");
const INDEX_NAMES = { "^GSPC": "S&P 500", "^STOXX": "Stoxx 600" };
const todayISO = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });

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
$("#logout").onclick = async () => { await sb.auth.signOut(); location.reload(); };

sb.auth.onAuthStateChange((_event, session) => {
  if (session?.user && !state.user) start(session.user);
  if (!session) { state.user = null; $("#app").classList.add("hidden"); $("#login").classList.remove("hidden"); }
});

async function start(user) {
  state.user = user;
  $("#login").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#account-email").textContent = user.email;
  await loadProfile();
  await loadCompanies();
  renderFeed();
  registerSW();
}

// ------------------------------------------------------------------ navigation
document.querySelectorAll(".tabbar button").forEach((b) => (b.onclick = () => show(b.dataset.view)));
function show(view) {
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("hidden", v.id !== "view-" + view));
  ({ feed: renderFeed, agenda: renderAgenda, companies: renderCompanies, settings: renderSettings })[view]();
  window.scrollTo(0, 0);
}
$("#refresh").onclick = async () => {
  $("#refresh").classList.add("spin");
  try { await loadCompanies(); } finally { $("#refresh").classList.remove("spin"); }
  show(document.querySelector(".tabbar button.active").dataset.view);
  toast("Actualisé");
};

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
  const prices = await q(sb.from("prices").select("*").order("date", { ascending: false }).limit(400));
  state.prices = {};
  for (const p of prices) if (!state.prices[p.ticker]) state.prices[p.ticker] = p;
  const evs = await q(sb.from("events").select("*").eq("type", "EARNINGS").gte("date", todayISO()).order("date"));
  state.nextEarnings = {};
  for (const e of evs) if (!state.nextEarnings[e.ticker]) state.nextEarnings[e.ticker] = e;
  const opts = state.companies.map((c) => `<option value="${esc(c.ticker)}">${esc(c.name)}</option>`).join("");
  $("#feed-company").innerHTML = `<option value="">Toutes les sociétés</option>` + opts;
  $("#feed-category").innerHTML = `<option value="">Toutes catégories</option>` +
    Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
}

// ------------------------------------------------------------------ FIL
document.querySelectorAll("#imp-chips .chip").forEach((c) => (c.onclick = () => {
  document.querySelectorAll("#imp-chips .chip").forEach((x) => x.classList.toggle("active", x === c));
  state.minImp = Number(c.dataset.imp);
  renderFeed();
}));
["#feed-company", "#feed-category", "#feed-official"].forEach((s) => ($(s).onchange = renderFeed));

function newsCard(n) {
  const official = OFFICIAL.has(n.source);
  const src = official ? (n.source === "sec" ? "SEC" : "Communiqué") : (n.publisher || "Presse");
  return `<a class="news imp-${n.importance}" href="${esc(n.url)}" target="_blank" rel="noopener"><span class="bar"></span><div>
    <div class="meta"><span class="company">${esc(nameOf(n.ticker))}</span>
      <span class="tag ${official ? "official" : ""}">${esc(src)}</span>
      <span class="tag">${esc(CATEGORIES[n.category] || n.category)}</span>
      <span class="time">${n.published ? fmtTime(n.published) : ""}</span></div>
    <div class="title">${esc(n.title)}</div></div></a>`;
}

function renderMarket() {
  const covered = state.companies.filter((c) => c.status === "covered").map((c) => c.ticker);
  const items = [...Object.keys(INDEX_NAMES), ...covered].filter((t) => state.prices[t]);
  $("#market").innerHTML = items.map((t) => {
    const p = state.prices[t], chg = p.change_pct == null ? null : Number(p.change_pct);
    return `<div class="quote ${covered.includes(t) ? "covered" : ""}"><div class="q-name">${esc(INDEX_NAMES[t] || nameOf(t))}</div>
      <div class="q-val">${p.close != null ? fmtNum(p.close, INDEX_NAMES[t] ? 0 : 2) : "–"}</div>
      <div class="chg ${dir(chg)} small">${fmtChg(chg)}</div></div>`;
  }).join("");
}

async function renderFeed() {
  const list = $("#feed-list");
  renderMarket();
  if (!list.children.length) list.innerHTML = '<div class="skeleton"></div>'.repeat(5);
  let query = sb.from("news").select("*").gte("importance", state.minImp).order("published", { ascending: false }).limit(300);
  if ($("#feed-company").value) query = query.eq("ticker", $("#feed-company").value);
  if ($("#feed-category").value) query = query.eq("category", $("#feed-category").value);
  if ($("#feed-official").checked) query = query.in("source", [...OFFICIAL]);
  const hidden = Object.entries(state.profile.category_levels || {}).filter(([, v]) => v === "off").map(([k]) => k);
  const chosen = state.profile.sources || [];
  const rows = (await q(query)).filter((n) => !hidden.includes(n.category) &&
    (n.source !== "google_news" || (PRESS.includes(n.publisher) && (!chosen.length || chosen.includes(n.publisher)))));
  if (!rows.length) { list.innerHTML = `<div class="empty">Aucune news pour ces filtres.</div>`; return; }
  let html = "", day = "";
  for (const n of rows) {
    const d = n.published ? fmtDay(n.published) : "";
    if (d !== day) { html += `${day ? "</div>" : ""}<div class="day">${esc(d)}</div><div class="reveal">`; day = d; }
    html += newsCard(n);
  }
  list.innerHTML = html + "</div>";
}

// ------------------------------------------------------------------ AGENDA
$("#agenda-filter").onchange = renderAgenda;
$("#copy-ics").onclick = async () => {
  try { await navigator.clipboard.writeText(CFG.calendarUrl); toast("Lien copié"); }
  catch { openModal("Lien du calendrier", `<p class="small">Copiez ce lien :</p><input readonly value="${esc(CFG.calendarUrl)}">`); }
};

async function renderAgenda() {
  const since = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  let rows = await q(sb.from("events").select("*").gte("date", since).order("date").order("time").limit(400));
  const f = $("#agenda-filter").value;
  if (f === "companies") rows = rows.filter((e) => e.ticker);
  if (f === "macro") rows = rows.filter((e) => !e.ticker && e.type !== "CUSTOM");
  const list = $("#agenda-list");
  if (!rows.length) { list.innerHTML = `<div class="empty">Rien de prévu.</div>`; return; }
  let html = "", month = "";
  for (const e of rows) {
    const d = new Date(e.date + "T12:00:00");
    const m = d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    if (m !== month) { html += `<div class="day">${esc(m)}</div>`; month = m; }
    const co = state.companies.find((c) => c.ticker === e.ticker);
    const main = e.type === "CUSTOM" ? esc(e.title) : e.ticker ? esc(nameOf(e.ticker)) : esc(e.title.replace(/^(Fed|BCE) : /, ""));
    const sub = [e.time ? e.time + " heure de Paris" : "", e.ticker && !e.confirmed ? "date estimée" : "",
      e.type === "CUSTOM" && e.ticker ? esc(nameOf(e.ticker)) : ""].filter(Boolean).join(" · ");
    html += `<div class="event ${co?.status === "covered" ? "covered" : ""}"><div class="date"><b>${d.getDate()}</b><span>${d.toLocaleDateString("fr-FR", { weekday: "short" })}</span></div>
      <div class="what"><span class="type">${EVENT_TYPES[e.type] || e.type}</span>${main}${sub ? `<small>${sub}</small>` : ""}</div>
      ${e.type === "CUSTOM" ? `<button class="icon-btn" data-del-event="${esc(e.id)}" title="Supprimer" aria-label="Supprimer"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button>` : ""}</div>`;
  }
  list.innerHTML = html;
  list.querySelectorAll("[data-del-event]").forEach((b) => (b.onclick = async () => {
    await q(sb.from("events").delete().eq("id", b.dataset.delEvent));
    renderAgenda();
  }));
}

$("#add-event").onclick = () => {
  const opts = state.companies.map((c) => `<option value="${esc(c.ticker)}">${esc(c.name)}</option>`).join("");
  openModal("Nouvel événement", `<form class="form" id="event-form">
    <label>Titre<input name="title" required placeholder="Capital Markets Day, AG, salon..."></label>
    <label>Date<input name="date" type="date" required></label>
    <label>Heure (optionnel, heure de Paris)<input name="time" type="time"></label>
    <label>Société (optionnel)<select name="ticker"><option value="">Aucune</option>${opts}</select></label>
    <button class="btn primary">Ajouter</button></form>`);
  $("#event-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    await q(sb.from("events").insert({ id: "custom-" + crypto.randomUUID(), type: "CUSTOM", title: f.title, date: f.date,
      time: f.time || null, ticker: f.ticker || null, confirmed: true, source: state.user.email }));
    closeModal(); toast("Événement ajouté"); renderAgenda();
  };
};

// ------------------------------------------------------------------ SOCIÉTÉS
function companyRow(c) {
  const p = state.prices[c.ticker];
  const chg = p && p.change_pct != null ? Number(p.change_pct) : null;
  const ne = state.nextEarnings[c.ticker];
  const muted = (state.profile.muted_tickers || []).includes(c.ticker);
  const sub = [c.ticker, ne ? "résultats " + new Date(ne.date + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) + (ne.confirmed ? "" : " (est.)") : "",
    muted ? "notifications coupées" : ""].filter(Boolean).join(" · ");
  return `<div class="company-row ${c.status}" data-ticker="${esc(c.ticker)}">
    <div><span class="c-name">${esc(c.name)}</span><small>${esc(sub)}</small></div>
    <div class="c-last">${p?.close != null ? fmtNum(p.close) : "–"}</div>
    <div>${chg == null ? "" : `<span class="pill ${dir(chg) === "flat" ? "" : dir(chg)}">${fmtChg(chg)}</span>`}</div></div>`;
}
function renderCompanies() {
  const cov = state.companies.filter((c) => c.status === "covered");
  const peers = state.companies.filter((c) => c.status === "peer");
  $("#covered-list").innerHTML = cov.map(companyRow).join("") || `<div class="empty">Aucune société couverte.</div>`;
  $("#peer-list").innerHTML = peers.map(companyRow).join("") || `<div class="empty">Aucun peer.</div>`;
  $("#covered-list").className = $("#peer-list").className = "reveal";
  document.querySelectorAll(".company-row").forEach((r) => (r.onclick = () => companyDetail(r.dataset.ticker)));
}

async function companyDetail(ticker) {
  const c = state.companies.find((x) => x.ticker === ticker);
  const [news, events] = await Promise.all([
    q(sb.from("news").select("*").eq("ticker", ticker).gte("importance", 2).order("published", { ascending: false }).limit(15)),
    q(sb.from("events").select("*").eq("ticker", ticker).gte("date", todayISO()).order("date").limit(6)),
  ]);
  const muted = (state.profile.muted_tickers || []).includes(ticker);
  const missingPeers = (c.peers || []).filter((t) => !state.companies.some((x) => x.ticker === t));
  openModal(c.name, `
    <p class="muted small" style="margin:4px 0 0">${esc(c.ticker)} · ${c.status === "covered" ? "couverture" : "peer"}${c.cik ? " · SEC " + esc(c.cik) : ""}</p>
    ${(() => { const p = state.prices[ticker], chg = p?.change_pct == null ? null : Number(p.change_pct), ne = state.nextEarnings[ticker];
      return `<div class="kpis"><div class="kpi"><span>Cours</span><b>${p?.close != null ? fmtNum(p.close) : "–"}</b></div>
        <div class="kpi"><span>Séance</span><b class="chg ${dir(chg)}">${chg == null ? "–" : fmtChg(chg)}</b></div>
        <div class="kpi"><span>Résultats</span><b>${ne ? new Date(ne.date + "T12:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : "–"}</b></div></div>`; })()}
    <div class="row"><button class="btn small" id="cd-edit">Modifier</button>
      <button class="btn small" id="cd-mute">${muted ? "Réactiver mes notifications" : "Couper mes notifications"}</button></div>
    ${c.peers?.length ? `<p class="small"><b>Peers :</b> ${c.peers.map((t) => esc(nameOf(t))).join(", ")}${missingPeers.length ? `<br><span class="muted">Non suivis : ${missingPeers.map(esc).join(", ")}. Ajoutez-les comme peer pour voir leurs news.</span>` : ""}</p>` : ""}
    <h4>Prochaines dates</h4>
    ${events.map((e) => `<div class="switch-row" style="border-top:0;border-bottom:1px solid var(--stone-300)"><span>${EVENT_TYPES[e.type] || e.type}${e.confirmed ? "" : '<small>date estimée</small>'}</span><span class="num">${new Date(e.date + "T12:00").toLocaleDateString("fr-FR")}</span></div>`).join("") || `<p class="muted small">Aucune date connue.</p>`}
    <h4>Dernières news importantes</h4>
    ${news.map(newsCard).join("") || `<p class="muted small">Rien pour l'instant.</p>`}`);
  $("#cd-edit").onclick = () => companyForm(c);
  $("#cd-mute").onclick = async () => {
    const set = new Set(state.profile.muted_tickers || []);
    muted ? set.delete(ticker) : set.add(ticker);
    await saveProfile({ muted_tickers: [...set] });
    toast(muted ? "Notifications réactivées" : "Notifications coupées pour " + c.name);
    companyDetail(ticker);
  };
}

$("#add-company").onclick = () => companyForm(null);
function companyForm(c) {
  const isNew = !c;
  c = c || { status: "covered", price_alert_pct: 5, aliases: [], peers: [] };
  openModal(isNew ? "Ajouter une société" : "Modifier " + c.name, `<form class="form" id="company-form">
    ${isNew ? `<label>Rechercher une société (nom ou ticker)<input id="co-search" placeholder="Schneider, Siemens Energy, NVDA..." autocomplete="off"></label>
      <div id="co-suggest" class="suggest"></div>` : ""}
    <label>Nom<input name="name" required value="${esc(c.name || "")}" placeholder="Schneider Electric"></label>
    <label>Ticker Yahoo Finance<input name="ticker" required ${isNew ? "" : "readonly"} value="${esc(c.ticker || "")}" placeholder="SU.PA, NVDA, ENR.DE..."></label>
    <label>Statut<select name="status">
      <option value="covered" ${c.status === "covered" ? "selected" : ""}>Couverte (alertes)</option>
      <option value="peer" ${c.status === "peer" ? "selected" : ""}>Peer (fil seulement)</option></select></label>
    <label>Seuil d'alerte de cours (± % sur la journée)<input name="price_alert_pct" type="number" step="0.5" min="1" value="${Number(c.price_alert_pct)}"></label>
    <label>Noms utilisés dans la presse (séparés par des virgules)<input name="aliases" value="${esc((c.aliases || []).join(", "))}" placeholder="Schneider Electric, Schneider"></label>
    <label>Peers (tickers séparés par des virgules)<input name="peers" value="${esc((c.peers || []).join(", "))}" placeholder="ABBN.SW, LR.PA"></label>
    <label>CIK SEC (sociétés US : trouvé automatiquement si vide)<input name="cik" value="${esc(c.cik || "")}" placeholder="automatique"></label>
    <label>Flux RSS officiels (un par ligne, optionnel)<textarea name="feeds" rows="2">${esc((c.feeds || []).join("\n"))}</textarea></label>
    <p id="company-error" class="error small"></p>
    <button class="btn primary">${isNew ? "Ajouter" : "Enregistrer"}</button>
    ${isNew ? "" : `<button type="button" class="btn danger" id="company-delete">Retirer de la veille</button>`}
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
    toast(isNew ? `${row.name} ajoutée : premières news d'ici 10 minutes` : "Enregistré");
    await loadCompanies(); renderCompanies();
  };
  if (!isNew) $("#company-delete").onclick = async () => {
    await q(sb.from("companies").update({ active: false }).eq("ticker", c.ticker));
    closeModal(); toast(c.name + " retirée"); await loadCompanies(); renderCompanies();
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
          (<a href="https://finance.yahoo.com/lookup?s=${encodeURIComponent(term)}" target="_blank" rel="noopener">trouver le ticker ↗</a>).</div>`;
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
  const levels = state.profile.category_levels || {};
  $("#levels").innerHTML = Object.entries(CATEGORIES).map(([k, v]) => `<div class="level-row"><span>${v}</span>
    <div class="seg" data-cat="${k}">${[["push", "Notification"], ["recap", "Fil"], ["off", "Masqué"]].map(([val, lab]) =>
      `<button data-val="${val}" class="${(levels[k] || "recap") === val ? "on" : ""}">${lab}</button>`).join("")}</div></div>`).join("");
  document.querySelectorAll(".seg").forEach((seg) => seg.querySelectorAll("button").forEach((b) => (b.onclick = async () => {
    const lv = { ...(state.profile.category_levels || {}), [seg.dataset.cat]: b.dataset.val };
    await saveProfile({ category_levels: lv });
    seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    toast("Enregistré");
  })));
  document.querySelectorAll("[data-pref]").forEach((i) => {
    i.checked = !!state.profile[i.dataset.pref];
    i.onchange = async () => { await saveProfile({ [i.dataset.pref]: i.checked }); toast("Enregistré"); };
  });
  const hours = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, "0")} h</option>`).join("");
  for (const [id, key] of [["#quiet-start", "quiet_start"], ["#quiet-end", "quiet_end"]]) {
    $(id).innerHTML = hours;
    $(id).value = state.profile[key];
    $(id).onchange = async () => { await saveProfile({ [key]: Number($(id).value) }); toast("Enregistré"); };
  }
  const chosen = new Set(state.profile.sources?.length ? state.profile.sources : PRESS);
  $("#sources").innerHTML = PRESS.map((p) => `<label class="src"><input type="checkbox" value="${esc(p)}" ${chosen.has(p) ? "checked" : ""}> ${esc(p)}</label>`).join("");
  $("#sources").querySelectorAll("input").forEach((i) => (i.onchange = async () => {
    const sel = [...$("#sources").querySelectorAll("input:checked")].map((x) => x.value);
    await saveProfile({ sources: sel.length === PRESS.length ? [] : sel });
    toast("Enregistré");
  }));
  renderPushStatus();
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
  $("#push-test").classList.add("hidden");
  if (isIOS && !isStandalone) {
    status.innerHTML = "Sur iPhone, ouvrez Vela dans <b>Safari</b>, touchez <b>Partager</b> puis <b>Sur l'écran d'accueil</b>. Ouvrez ensuite Vela depuis l'icône pour activer les notifications.";
    btn.classList.add("hidden"); return;
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    status.textContent = "Ce navigateur ne gère pas les notifications push."; btn.classList.add("hidden"); return;
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub && Notification.permission === "granted") {
    status.textContent = "Notifications actives sur cet appareil.";
    btn.textContent = "Désactiver sur cet appareil"; btn.classList.remove("hidden");
    $("#push-test").classList.remove("hidden");
    btn.onclick = async () => {
      await sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      await sub.unsubscribe(); renderPushStatus();
    };
  } else if (Notification.permission === "denied") {
    status.textContent = "Notifications bloquées. Autorisez-les dans les réglages du téléphone (Réglages > Notifications > Vela).";
    btn.classList.add("hidden");
  } else {
    status.textContent = "Recevez les alertes importantes, même app fermée.";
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

$("#push-test").onclick = async () => {
  const reg = await navigator.serviceWorker.ready;
  reg.showNotification("Vela · test", { body: "Les notifications fonctionnent sur cet appareil.", icon: "icons/icon-192.png" });
};

// ------------------------------------------------------------------ démarrage
if (!CFG.supabaseUrl.startsWith("http")) {
  document.body.innerHTML = `<div class="empty">Vela n'est pas encore configurée (config.js).</div>`;
} else {
  const { data } = await sb.auth.getSession();
  if (data.session?.user) start(data.session.user);
  else $("#login").classList.remove("hidden");
}
