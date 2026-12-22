"""Moteur de collecte de Vela. Usage :

    python -m veille tick       # news + cours (déclenché toutes les 5 min par cron-job.org)
    python -m veille news       # news + communiqués ; push selon les réglages de chacun
    python -m veille prices     # seuils de cours (par société) et indices
    python -m veille calendar   # dates de résultats, dividendes, macro + docs/calendar.ics
    python -m veille reminders  # rappels de la veille (résultats, Fed, BCE), à lancer vers 18h
    python -m veille morning    # récap du matin par mail (optionnel)
    python -m veille reclassify # applique les nouvelles règles de classement aux news des 90 derniers jours
    python -m veille market     # historique des cours, multiples, résultats passés
    python -m veille reactions  # data/reactions.csv : news importantes + réaction du cours J et J+1
    python -m veille loop       # tout en continu (machine allumée en permanence)
"""
import csv
import datetime as dt
import html
import sys
import time
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

from . import calendar_ics, classify, db, notify, sources
from .store import get_store

ROOT = Path(__file__).resolve().parent.parent
PARIS = ZoneInfo("Europe/Paris")
CATEGORY_FR = {"ma": "M&A", "guidance": "Guidance", "resultats": "Résultats", "dirigeants": "Dirigeants",
               "notation": "Analystes / notation", "contrat": "Contrat", "investissement": "Investissement", "capital": "Capital / dividende",
               "juridique": "Juridique", "restructuration": "Restructuration", "evenement": "Événement", "autre": "Autre"}


def load_config():
    return yaml.safe_load((ROOT / "config/config.yaml").read_text(encoding="utf-8"))


def now_utc():
    return dt.datetime.now(dt.timezone.utc)


# ------------------------------------------------------------------ NEWS
def collect_company(c, lookback_days):
    """Chaque source est isolée : si l'une échoue, les autres continuent."""
    items, jobs = [], []
    if c.get("cik"):
        jobs.append(("sec", lambda: sources.sec_filings(c["cik"], c["ticker"])))
    for url in c.get("feeds") or []:
        jobs.append(("rss", lambda url=url: sources.rss(url, c["ticker"], publisher=c["name"])))
    aliases = c.get("aliases") or [c["name"]]
    jobs.append(("google_news", lambda: [n for n in sources.google_news(c["name"], c["ticker"], days=lookback_days)
                                         if classify.mentions_company(n["title"], aliases)]))
    for label, job in jobs:
        try:
            items += job()
        except Exception as exc:
            print(f"[news] {c['ticker']} {label} : {exc}")
    return items


def run_news(cfg, store):
    cutoff = now_utc() - dt.timedelta(hours=cfg["settings"]["news_lookback_hours"])
    for c in store.companies():
        # Société US ajoutée depuis l'app sans CIK : on le retrouve automatiquement
        if not c.get("cik") and c["ticker"].replace("-", "").isalpha():
            try:
                cik = sources.sec_cik_for(c["ticker"])
                if cik:
                    store.update_company(c["ticker"], {"cik": cik})
                    c["cik"] = cik
                    print(f"[news] {c['ticker']} : CIK SEC trouvé ({cik})")
            except Exception as exc:
                print(f"[news] {c['ticker']} : recherche CIK impossible ({exc})")
        first_run = store.news_count(c["ticker"]) == 0
        items = []
        for it in collect_company(c, lookback_days=2):
            if not it["title"]:
                continue
            # Google News change ses liens d'un passage à l'autre : on dédoublonne sur le titre
            key = it["title"].rsplit(" - ", 1)[0].lower() if it["source"] == "google_news" else (it["url"] or it["title"])
            it["id"] = db.make_id(it["ticker"], key)
            it["category"], it["importance"] = classify.classify(it["title"], it["source"])
            items.append(it)
        new = store.insert_news_batch(items)
        print(f"[news] {c['ticker']} : {len(new)} nouvelle(s){' (premier passage, pas de push)' if first_run else ''}")
        if first_run:
            continue
        for it in new:
            try:
                recent = dt.datetime.fromisoformat(str(it["published"])) >= cutoff
            except ValueError:
                recent = True
            if recent and it["importance"] >= 2:
                notify.dispatch(store, "news", it["id"], f"{c['name']} · {CATEGORY_FR.get(it['category'], 'Info')}",
                                it["title"], it["url"],
                                {"ticker": c["ticker"], "status": c.get("status"), "category": it["category"],
                                 "importance": it["importance"], "source": it["source"], "publisher": it.get("publisher")})


def fr(v, d=2, sign=False):
    """Nombre au format français : 1 234,56"""
    txt = f"{v:{'+' if sign else ''},.{d}f}".replace(",", " ").replace(".", ",")
    return txt


# ------------------------------------------------------------------ COURS
def run_prices(cfg, store):
    today = dt.datetime.now(PARIS).date()
    if today.weekday() >= 5:
        print("[cours] week-end, rien à faire")
        return
    companies = {c["ticker"]: c for c in store.companies()}  # cours de tout le monde, alertes seulement pour les couvertes
    idx = {i["ticker"]: i for i in cfg.get("indices", [])}
    q = sources.quotes(list(companies) + list(idx))
    for t, v in q.items():
        chg = v["change_pct"]
        store.upsert_price(t, today.isoformat(), v["last"], chg)
        limit = float(cfg["settings"]["index_alert_pct"] if t in idx else companies[t].get("price_alert_pct") or 5)
        if abs(chg) < limit or (t in companies and companies[t].get("status") != "covered"):
            continue
        direction = "up" if chg > 0 else "down"
        if store.add_price_alert(t, today.isoformat(), direction, chg):
            name = idx[t]["name"] if t in idx else companies[t]["name"]
            notify.dispatch(store, "price", f"price:{t}:{today}:{direction}",
                            f"{name} {'▲' if chg > 0 else '▼'} {fr(chg, 1, sign=True)} % aujourd'hui",
                            f"Cours {fr(v['last'])} (clôture veille {fr(v['prev_close'])}). Seuil de ±{fr(limit, 0)} % franchi.",
                            meta={"ticker": t}, ignore_quiet=False)
    print(f"[cours] {len(q)} cours vérifiés")


# ------------------------------------------------------------------ CALENDRIER
def run_calendar(cfg, store):
    companies = store.companies()
    events = []
    for c in companies:
        evs = sources.company_calendar(c["ticker"])
        try:
            evs += sources.finnhub_earnings(c["ticker"])
        except Exception as exc:
            print(f"[calendrier] finnhub {c['ticker']} : {exc}")
        seen = set()
        for e in evs:
            d = dt.date.fromisoformat(e["date"][:10])
            key = (e["type"], d.year, (d.month - 1) // 3)  # une date par type et par trimestre
            if key in seen:
                continue  # Yahoo prioritaire sur Finnhub
            seen.add(key)
            events.append({"id": db.make_id(c["ticker"], *key), "ticker": c["ticker"], "type": e["type"],
                           "date": d.isoformat(), "time": None, "title": f"{e['type']} {c['name']}",
                           "confirmed": bool(e["confirmed"]), "source": e["source"]})
    for f in sorted((ROOT / "config").glob("macro_*.yaml")):
        for e in yaml.safe_load(f.read_text(encoding="utf-8"))["events"]:
            events.append({"id": db.make_id("MACRO", e["type"], e["date"]), "ticker": None, "type": e["type"],
                           "date": str(e["date"]), "time": e.get("time"), "title": e["title"],
                           "confirmed": True, "source": f.name})
    store.upsert_events(events)
    today = dt.date.today()
    rows = store.events_between((today - dt.timedelta(days=30)).isoformat(), (today + dt.timedelta(days=400)).isoformat())
    out = ROOT / "docs/calendar.ics"
    out.parent.mkdir(exist_ok=True)
    out.write_text(calendar_ics.build_ics(rows, {c["ticker"]: c["name"] for c in companies}), encoding="utf-8")
    print(f"[calendrier] {len(rows)} événements écrits dans {out}")


# ------------------------------------------------------------------ RAPPELS DE LA VEILLE
def run_reminders(cfg, store):
    tomorrow = (dt.datetime.now(PARIS).date() + dt.timedelta(days=1)).isoformat()
    names = {c["ticker"]: c for c in store.companies()}
    for e in store.events_between(tomorrow, tomorrow):
        if e["ticker"]:
            c = names.get(e["ticker"])
            if not c or e["type"] != "EARNINGS":
                continue
            notify.dispatch(store, "earnings_reminder", f"rappel:{e['id']}:{tomorrow}",
                            f"Demain : résultats {c['name']}",
                            "Date confirmée." if e["confirmed"] else "Date estimée, à vérifier sur le site investisseurs.",
                            meta={"ticker": c["ticker"]}, ignore_quiet=True)
        elif e["type"] in ("FED", "BCE"):
            notify.dispatch(store, "macro_reminder", f"rappel:{e['id']}:{tomorrow}", f"Demain : {e['title']}",
                            f"Annonce prévue à {e['time']} (heure de Paris)." if e.get("time") else "", ignore_quiet=True)
    print(f"[rappels] événements du {tomorrow} traités")


# ------------------------------------------------------------------ RÉCAP DU MATIN (mail, optionnel)
def _news_table(rows, names):
    if not rows:
        return "<p style='color:#888'>Rien de nouveau.</p>"
    trs = [f"<tr><td>{notify.ICONS.get(r['importance'], '')}</td><td><b>{html.escape(names.get(r['ticker'], r['ticker']))}</b></td>"
           f"<td>{CATEGORY_FR.get(r['category'], '')}</td><td><a href='{html.escape(r['url'] or '')}'>{html.escape(r['title'])}</a></td>"
           f"<td style='color:#888'>{r['source']}</td></tr>" for r in rows]
    return "<table cellpadding='4' style='border-collapse:collapse;font-size:13px'>" + "".join(trs) + "</table>"


def run_morning(cfg, store):
    companies = store.companies()
    covered = {c["ticker"] for c in companies if c.get("status") == "covered"}
    names = {c["ticker"]: c["name"] for c in companies} | {i["ticker"]: i["name"] for i in cfg.get("indices", [])}
    rows = store.news_since((now_utc() - dt.timedelta(hours=24)).isoformat())
    main_rows = [r for r in rows if r["ticker"] in covered]
    peer_rows = [r for r in rows if r["ticker"] not in covered and r["importance"] >= 2]
    today = dt.date.today()
    agenda = store.events_between(today.isoformat(), (today + dt.timedelta(days=14)).isoformat())
    moves = store.latest_prices()
    agenda_html = "".join(
        f"<li>{e['date']}{' ' + e['time'] if e.get('time') else ''} · {html.escape(calendar_ics.TYPE_LABELS.get(e['type'], e['type']))} "
        f"{html.escape(names.get(e['ticker'], '') if e['ticker'] else e['title'])}{'' if e['confirmed'] else ' (estimée)'}</li>"
        for e in agenda) or "<li>Rien dans les 14 prochains jours.</li>"
    moves_html = "".join(f"<li>{html.escape(names.get(m['ticker'], m['ticker']))} : {float(m['change_pct']):+.1f} %</li>" for m in moves)
    day = dt.datetime.now(PARIS).strftime("%d/%m/%Y")
    body = f"""<div style="font-family:Segoe UI,Arial,sans-serif;max-width:820px">
<h2 style="margin-bottom:0">Vela · veille du {day}</h2>
<h3>Sociétés couvertes</h3>{_news_table(main_rows, names)}
<h3>Peers</h3>{_news_table(peer_rows, names)}
<h3>Agenda des 14 prochains jours</h3><ul>{agenda_html}</ul>
<h3>Dernière séance</h3><ul>{moves_html or '<li>Pas de données.</li>'}</ul></div>"""
    notify.send_email(cfg, f"Vela · veille du {day}", body)
    print(f"[récap] {len(main_rows)} news couvertes, {len(peer_rows)} news peers, {len(agenda)} événements")


# ------------------------------------------------------------------ RÉACTIONS
def run_reactions(cfg, store):
    names = {c["ticker"]: c["name"] for c in store.companies()}
    rows = store.important_news()
    out = ROOT / "data/reactions.csv"
    out.parent.mkdir(exist_ok=True)
    fmt = lambda v: "" if v is None else f"{float(v):.2f}".replace(".", ",")
    with out.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["date", "société", "catégorie", "titre", "url", "variation J (%)", "variation J+1 (%)"])
        for r in rows:
            d = str(r["published"])[:10]
            px = store.prices_from(r["ticker"], d)
            j = next((p["change_pct"] for p in px if str(p["date"]) == d), None)
            j1 = next((p["change_pct"] for p in px if str(p["date"]) > d), None)
            w.writerow([d, names.get(r["ticker"], r["ticker"]), CATEGORY_FR.get(r["category"]), r["title"], r["url"], fmt(j), fmt(j1)])
    print(f"[réactions] {len(rows)} lignes écrites dans {out}")


# ------------------------------------------------------------------ RECLASSEMENT (après un changement de règles)
def run_reclassify(cfg, store):
    rows = store.news_since((now_utc() - dt.timedelta(days=90)).isoformat())
    changed, noise = [], []
    names = {n.lower(): n for n in sources.TRUSTED.values()}
    for r in rows:
        upd = {}
        if r["source"] == "google_news":
            if any(p.search(r["title"]) for p in classify.NOISE):
                noise.append(r["id"]); continue
            if not r.get("publisher"):
                # anciennes news : la source figure à la fin du titre (« ... - Reuters »)
                pub = names.get(r["title"].rsplit(" - ", 1)[-1].strip().lower()) if " - " in r["title"] else None
                if pub:  # source non reconnue : conservée mais masquée dans l'app
                    upd["publisher"] = pub
        cat, imp = classify.classify(r["title"], r["source"])
        if (cat, imp) != (r["category"], r["importance"]):
            upd.update(category=cat, importance=imp)
        if upd:
            changed.append({**r, **upd})
    store.update_news(changed)
    store.delete_news(noise)
    print(f"[reclassement] {len(rows)} news relues, {len(changed)} reclassées, {len(noise)} supprimées (bruit)")


# ------------------------------------------------------------------ BOUCLE CONTINUE
def run_loop(cfg, store):
    last_prices = last_cal = 0.0
    done = {}
    while True:
        run_news(cfg, store)
        t = time.time()
        if t - last_prices > 300:
            run_prices(cfg, store); last_prices = t
        if t - last_cal > 6 * 3600:
            run_calendar(cfg, store); last_cal = t
        local = dt.datetime.now(PARIS)
        for hour, job in ((cfg["settings"]["morning_hour"], run_morning), (18, run_reminders)):
            if local.hour == hour and done.get(job.__name__) != local.date():
                job(cfg, store); done[job.__name__] = local.date()
        time.sleep(120)


# ------------------------------------------------------------------ DONNÉES DE MARCHÉ (quotidien)
def run_market(cfg, store):
    """Historique 2 ans des cours, multiples/consensus et résultats passés (BPA publié vs attendu)."""
    companies = store.companies()
    tickers = [c["ticker"] for c in companies] + [i["ticker"] for i in cfg.get("indices", [])]
    rows = sources.price_history(tickers)
    store.upsert_prices(rows)
    print(f"[marché] {len(rows)} clôtures historiques")
    fund, hist = [], []
    for c in companies:
        try:
            fund.append({"ticker": c["ticker"], "data": sources.fundamentals(c["ticker"])})
        except Exception as exc:
            print(f"[marché] fondamentaux {c['ticker']} : {exc}")
        try:
            hist += sources.earnings_history(c["ticker"])
        except Exception as exc:
            print(f"[marché] résultats passés {c['ticker']} : {exc}")
    try:
        store.upsert_fundamentals(fund)
        store.upsert_earnings_history(hist)
        print(f"[marché] {len(fund)} fiches, {len(hist)} publications passées")
    except Exception as exc:  # tables créées par supabase/003_marches.sql
        print(f"[marché] tables absentes ? lancer supabase/003_marches.sql : {exc}")


def run_tick(cfg, store):
    """Passage court lancé toutes les 5 minutes : news puis cours."""
    run_news(cfg, store)
    run_prices(cfg, store)


COMMANDS = {"tick": run_tick, "news": run_news, "prices": run_prices, "calendar": run_calendar, "reminders": run_reminders,
            "morning": run_morning, "reactions": run_reactions, "reclassify": run_reclassify, "market": run_market, "loop": run_loop}


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd not in COMMANDS:
        print(__doc__)
        sys.exit(1)
    store = get_store()
    print(f"[vela] stockage : {type(store).__name__}")
    if hasattr(store, "base"):
        store.vapid_private_key()  # crée les clés de notification au tout premier passage
    COMMANDS[cmd](load_config(), store)


if __name__ == "__main__":
    main()
