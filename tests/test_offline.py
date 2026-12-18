"""Test hors ligne : sources simulées, aucune connexion internet."""
import datetime as dt
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from veille import classify, main, sources  # noqa: E402

CASES = [
    ("Schneider Electric to acquire Motivair for $850 million", "ma", 3),
    ("Vertiv reports third quarter 2026 results", "resultats", 3),
    ("Siemens Energy raises full-year outlook", "guidance", 3),
    ("Schneider Electric : chiffre d'affaires du T3 en hausse de 9 %", "resultats", 3),
    ("Vertiv names new CFO", "dirigeants", 2),
    ("Goldman upgrades Vertiv, price target $160", "notation", 2),
    ("Siemens Energy wins 2 billion euro grid contract", "contrat", 2),
    ("8-K (items 2.02, 9.01 : résultats, 9.01)", "resultats", 3),
    ("Schneider Electric sponsors a sailing race", "autre", 1),
]
for title, cat, imp in CASES:
    got = classify.classify(title)
    assert got == (cat, imp), (title, got)
print("classement : OK", len(CASES), "cas")

now = dt.datetime.now(dt.timezone.utc)
FAKE_NEWS = {
    "VST": [{"ticker": "VST", "source": "sec", "title": "8-K (items 2.02 : résultats)", "url": "https://sec.gov/x",
             "published": now.isoformat()}],
    "ENX.PA": [{"ticker": "ENX.PA", "source": "google_news", "title": "Euronext to acquire Athens Exchange",
               "url": "https://news/1", "published": now.isoformat()},
              {"ticker": "ENX.PA", "source": "google_news", "title": "Météo : un week-end pluvieux", "url": "https://news/2",
               "published": now.isoformat()}],
}
round_ = {"n": 0}
def fake_collect(c, lookback_days):
    items = FAKE_NEWS.get(c["ticker"], []) if round_["n"] else [
        {"ticker": c["ticker"], "source": "rss", "title": f"Ancienne news {c['name']}", "url": f"https://old/{c['ticker']}",
         "published": now.isoformat()}]
    return [i for i in items if i["source"] != "google_news" or classify.mentions_company(i["title"], c["aliases"])]
main.collect_company = fake_collect
pushed = []
main.notify.push = lambda cfg, t, b, url=None, importance=2: pushed.append((t, b, importance))
sources.quotes = lambda tickers: {t: {"last": 100.0, "prev_close": 93.0 if t == "VST" else 99.5,
                                      "change_pct": (100 / (93.0 if t == "VST" else 99.5) - 1) * 100} for t in tickers}
today = dt.date.today()
sources.company_calendar = lambda t: [{"type": "EARNINGS", "date": (today + dt.timedelta(days=5)).isoformat(),
                                       "confirmed": 0, "source": "yahoo"}] if t == "ENX.PA" else []
sources.finnhub_earnings = lambda t: []

cfg = main.load_config()
con = main.db.connect(":memory:")
main.run_news(cfg, con)                      # premier passage : pas de push
assert pushed == [], pushed
round_["n"] = 1
main.run_news(cfg, con)
print("push news :", pushed)
assert sorted(p[2] for p in pushed) == [2, 3]  # presse = 2, communiqué officiel = 3
pushed.clear()
if today.weekday() < 5:
    main.run_prices(cfg, con); main.run_prices(cfg, con)   # 2e passage : pas de doublon
    print("push cours :", pushed)
    assert len(pushed) == 1 and "Vistra" in pushed[0][0]
main.run_calendar(cfg, con)
ics = (main.ROOT / "docs/calendar.ics").read_text()
assert "BEGIN:VEVENT" in ics and "Euronext (date estimée)" in ics
print("calendrier : OK,", ics.count("BEGIN:VEVENT"), "événements")
main.run_morning(cfg, con)
recap = (main.ROOT / "data/recap.html").read_text()
assert "Athens" in recap and "Météo" not in recap
main.run_reactions(cfg, con)
print("TOUT OK")
