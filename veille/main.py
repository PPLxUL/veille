"""Point d'entrée. Usage :

    python -m veille news       # collecte news + communiqués, push si important
    python -m veille prices     # vérifie les seuils de cours (±5 %)
    python -m veille calendar   # met à jour dates de résultats, dividendes, macro + docs/calendar.ics
    python -m veille morning    # envoie le récap du matin par mail
    python -m veille reactions  # exporte data/reactions.csv (news importantes + réaction du cours)
    python -m veille loop       # tourne en continu (serveur ou PC allumé) : news toutes les 2 min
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

ROOT = Path(__file__).resolve().parent.parent
CATEGORY_FR = {"ma": "M&A", "guidance": "Guidance", "resultats": "Résultats", "dirigeants": "Dirigeants",
               "notation": "Analystes / notation", "contrat": "Contrat", "capital": "Capital / dividende",
               "juridique": "Juridique", "evenement": "Événement", "autre": "Autre"}


def load_config():
    cfg = yaml.safe_load((ROOT / "config/config.yaml").read_text(encoding="utf-8"))
    cfg["by_ticker"] = {c["ticker"]: c for c in cfg["companies"]}
    return cfg


def now_utc():
    return dt.datetime.now(dt.timezone.utc)


# ------------------------------------------------------------------ NEWS
def collect_company(c, lookback_days):
    """Chaque source est isolée : si l'une échoue, les autres continuent."""
    items = []
    jobs = []
    if c.get("cik"):
        jobs.append(("sec", lambda: sources.sec_filings(c["cik"], c["ticker"])))
    for url in c.get("feeds") or []:
        jobs.append(("rss", lambda url=url: sources.rss(url, c["ticker"])))
    aliases = c.get("aliases") or [c["name"]]
    jobs.append(("google_news", lambda: [n for n in sources.google_news(c["name"], c["ticker"], days=lookback_days)
                                         if classify.mentions_company(n["title"], aliases)]))
    for label, job in jobs:
        try:
            items += job()
        except Exception as exc:
            print(f"[news] {c['ticker']} {label} : {exc}")
    return items


def run_news(cfg, con):
    s = cfg["settings"]
    cutoff = now_utc() - dt.timedelta(hours=s["news_lookback_hours"])
    for c in cfg["companies"]:
        first_run = con.execute("SELECT COUNT(*) FROM news WHERE ticker=?", (c["ticker"],)).fetchone()[0] == 0
        new = 0
        for it in collect_company(c, lookback_days=2):
            if not it["title"]:
                continue
            # Google News change ses liens d'un passage à l'autre : on dédoublonne sur le titre
            key = it["title"].rsplit(" - ", 1)[0].lower() if it["source"] == "google_news" else (it["url"] or it["title"])
            it["id"] = db.make_id(it["ticker"], key)
            it["category"], it["importance"] = classify.classify(it["title"], it["source"])
            if not db.insert_news(con, it):
                continue
            new += 1
            try:
                recent = dt.datetime.fromisoformat(it["published"]) >= cutoff
            except ValueError:
                recent = True
            if (not first_run and recent and c.get("status") == "covered"
                    and it["importance"] >= s["push_min_importance"]):
                notify.push(cfg, f"{c['name']} · {CATEGORY_FR[it['category']]}", it["title"], it["url"], it["importance"])
                con.execute("UPDATE news SET pushed=1 WHERE id=?", (it["id"],))
        con.commit()
        print(f"[news] {c['ticker']} : {new} nouvelle(s){' (premier passage, pas de push)' if first_run else ''}")


# ------------------------------------------------------------------ COURS
def run_prices(cfg, con):
    today = dt.datetime.now(ZoneInfo(cfg["settings"]["timezone"])).date()
    if today.weekday() >= 5:
        print("[cours] week-end, rien à faire")
        return
    covered = [c["ticker"] for c in cfg["companies"] if c.get("status") == "covered"]
    idx = {i["ticker"]: i for i in cfg.get("indices", [])}
    q = sources.quotes(covered + list(idx))
    for t, v in q.items():
        chg = v["change_pct"]
        con.execute("INSERT OR REPLACE INTO prices VALUES (?,?,?,?)", (t, today.isoformat(), v["last"], chg))
        limit = cfg["settings"]["index_alert_pct"] if t in idx else cfg["settings"]["price_alert_pct"]
        if abs(chg) < limit:
            continue
        direction = "up" if chg > 0 else "down"
        cur = con.execute("INSERT OR IGNORE INTO price_alerts VALUES (?,?,?,?)", (t, today.isoformat(), direction, chg))
        if cur.rowcount:
            name = idx[t]["name"] if t in idx else cfg["by_ticker"][t]["name"]
            arrow = "📈" if chg > 0 else "📉"
            notify.push(cfg, f"{arrow} {name} {chg:+.1f} % aujourd'hui",
                        f"Cours {v['last']:.2f} (clôture veille {v['prev_close']:.2f}). Seuil ±{limit:.0f} % franchi.",
                        importance=3 if abs(chg) >= 2 * limit else 2)
    con.commit()
    print(f"[cours] {len(q)} cours vérifiés")


# ------------------------------------------------------------------ CALENDRIER
def run_calendar(cfg, con):
    for c in cfg["companies"]:
        evs = sources.company_calendar(c["ticker"])
        try:
            evs += sources.finnhub_earnings(c["ticker"])
        except Exception as exc:
            print(f"[calendrier] finnhub {c['ticker']} : {exc}")
        seen = set()
        for e in evs:
            d = dt.date.fromisoformat(e["date"][:10])
            key = (e["type"], d.year, (d.month - 1) // 3)  # une date de résultats par trimestre
            if key in seen:
                continue  # Yahoo prioritaire sur Finnhub
            seen.add(key)
            db.upsert_event(con, {"id": db.make_id(c["ticker"], *key), "ticker": c["ticker"], "type": e["type"],
                                  "date": d.isoformat(), "time": None, "title": f"{e['type']} {c['name']}",
                                  "confirmed": e["confirmed"], "source": e["source"]})
    for f in sorted((ROOT / "config").glob("macro_*.yaml")):
        for e in yaml.safe_load(f.read_text(encoding="utf-8"))["events"]:
            db.upsert_event(con, {"id": db.make_id("MACRO", e["type"], e["date"]), "ticker": None, "type": e["type"],
                                  "date": str(e["date"]), "time": e.get("time"), "title": e["title"],
                                  "confirmed": 1, "source": f.name})
    con.commit()
    rows = con.execute("SELECT * FROM events WHERE date >= date('now','-30 day') ORDER BY date").fetchall()
    out = ROOT / "docs/calendar.ics"
    out.parent.mkdir(exist_ok=True)
    out.write_text(calendar_ics.build_ics(rows, {c["ticker"]: c["name"] for c in cfg["companies"]}), encoding="utf-8")
    print(f"[calendrier] {len(rows)} événements écrits dans {out}")


# ------------------------------------------------------------------ RÉCAP DU MATIN
def _news_table(rows, cfg):
    if not rows:
        return "<p style='color:#888'>Rien de nouveau.</p>"
    trs = []
    for r in rows:
        name = cfg["by_ticker"].get(r["ticker"], {}).get("name", r["ticker"])
        icon = notify.ICONS.get(r["importance"], "")
        trs.append(f"<tr><td>{icon}</td><td><b>{html.escape(name)}</b></td><td>{CATEGORY_FR.get(r['category'], '')}</td>"
                   f"<td><a href='{html.escape(r['url'] or '')}'>{html.escape(r['title'])}</a></td>"
                   f"<td style='color:#888'>{r['source']}</td></tr>")
    return "<table cellpadding='4' style='border-collapse:collapse;font-size:13px'>" + "".join(trs) + "</table>"


def run_morning(cfg, con):
    covered = {c["ticker"] for c in cfg["companies"] if c.get("status") == "covered"}
    rows = con.execute("SELECT * FROM news WHERE in_recap=0 ORDER BY importance DESC, published DESC").fetchall()
    main_rows = [r for r in rows if r["ticker"] in covered]
    peer_rows = [r for r in rows if r["ticker"] not in covered and r["importance"] >= 2]
    agenda = con.execute("SELECT * FROM events WHERE date BETWEEN date('now') AND date('now','+14 day') ORDER BY date, time").fetchall()
    moves = con.execute("SELECT * FROM prices WHERE date=(SELECT MAX(date) FROM prices) ORDER BY ABS(change_pct) DESC").fetchall()

    names = {c["ticker"]: c["name"] for c in cfg["companies"]} | {i["ticker"]: i["name"] for i in cfg.get("indices", [])}
    agenda_html = "".join(
        f"<li>{e['date']}{' ' + e['time'] if e['time'] else ''} · {html.escape(calendar_ics.TYPE_LABELS.get(e['type'], e['type']))} "
        f"{html.escape(names.get(e['ticker'], '') if e['ticker'] else e['title'])}{'' if e['confirmed'] else ' (estimée)'}</li>"
        for e in agenda) or "<li>Rien dans les 14 prochains jours.</li>"
    moves_html = "".join(f"<li>{html.escape(names.get(m['ticker'], m['ticker']))} : {m['change_pct']:+.1f} %</li>" for m in moves)

    today = dt.datetime.now(ZoneInfo(cfg["settings"]["timezone"])).strftime("%d/%m/%Y")
    body = f"""<div style="font-family:Segoe UI,Arial,sans-serif;max-width:820px">
<h2 style="margin-bottom:0">Veille du {today}</h2>
<h3>Sociétés couvertes</h3>{_news_table(main_rows, cfg)}
<h3>Peers</h3>{_news_table(peer_rows, cfg)}
<h3>Agenda des 14 prochains jours</h3><ul>{agenda_html}</ul>
<h3>Dernière séance</h3><ul>{moves_html or '<li>Pas de données.</li>'}</ul>
</div>"""
    notify.send_email(cfg, f"Veille Equity Research · {today}", body)
    con.executemany("UPDATE news SET in_recap=1 WHERE id=?", [(r["id"],) for r in rows])
    con.commit()
    print(f"[récap] {len(main_rows)} news couvertes, {len(peer_rows)} news peers, {len(agenda)} événements")


# ------------------------------------------------------------------ RÉACTIONS (matière pour les posts)
def run_reactions(cfg, con):
    rows = con.execute("SELECT * FROM news WHERE importance>=2 ORDER BY published").fetchall()
    out = ROOT / "data/reactions.csv"
    with out.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["date", "société", "catégorie", "titre", "url", "variation J (%)", "variation J+1 (%)"])
        for r in rows:
            d = r["published"][:10]
            px = con.execute("SELECT date, change_pct FROM prices WHERE ticker=? AND date>=? ORDER BY date LIMIT 2",
                             (r["ticker"], d)).fetchall()
            j = next((p["change_pct"] for p in px if p["date"] == d), None)
            j1 = next((p["change_pct"] for p in px if p["date"] > d), None)
            fmt = lambda v: "" if v is None else f"{v:.2f}".replace(".", ",")
            w.writerow([d, cfg["by_ticker"].get(r["ticker"], {}).get("name", r["ticker"]),
                        CATEGORY_FR.get(r["category"]), r["title"], r["url"], fmt(j), fmt(j1)])
    print(f"[réactions] {len(rows)} lignes écrites dans {out}")


# ------------------------------------------------------------------ BOUCLE CONTINUE
def run_loop(cfg, con):
    last_prices = last_cal = 0.0
    morning_done = None
    tz = ZoneInfo(cfg["settings"]["timezone"])
    while True:
        run_news(cfg, con)
        t = time.time()
        if t - last_prices > 300:
            run_prices(cfg, con); last_prices = t
        if t - last_cal > 6 * 3600:
            run_calendar(cfg, con); last_cal = t
        local = dt.datetime.now(tz)
        if local.hour == cfg["settings"]["morning_hour"] and morning_done != local.date():
            run_morning(cfg, con); morning_done = local.date()
        time.sleep(120)


COMMANDS = {"news": run_news, "prices": run_prices, "calendar": run_calendar, "morning": run_morning,
            "reactions": run_reactions, "loop": run_loop}


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd not in COMMANDS:
        print(__doc__)
        sys.exit(1)
    cfg = load_config()
    con = db.connect(str(ROOT / "data/veille.db"))
    COMMANDS[cmd](cfg, con)


if __name__ == "__main__":
    main()
