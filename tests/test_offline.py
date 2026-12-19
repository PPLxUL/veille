"""Test hors ligne : sources simulées, stockage SQLite en mémoire, aucune connexion internet."""
import datetime as dt
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from veille import classify, main, notify, sources  # noqa: E402
from veille.store import DEFAULT_PROFILE, SqliteStore  # noqa: E402

CASES = [
    ("Schneider Electric to acquire Motivair for $850 million", "ma", 3),
    ("Vertiv reports third quarter 2026 results", "resultats", 3),
    ("Siemens Energy raises full-year outlook", "guidance", 3),
    ("Schneider Electric : chiffre d'affaires du T3 en hausse de 9 %", "resultats", 3),
    ("Vertiv names new CFO", "dirigeants", 2),
    ("Goldman upgrades Vertiv, price target $160", "notation", 2),
    ("Siemens Energy wins 2 billion euro grid contract", "contrat", 2),
    ("8-K (items 2.02 : résultats)", "resultats", 3),
    ("Schneider Electric sponsors a sailing race", "autre", 1),
]
for title, cat, imp in CASES:
    assert classify.classify(title) == (cat, imp), (title, classify.classify(title))
print("classement : OK", len(CASES), "cas")

# --- règles de notification par utilisateur
P = dict(DEFAULT_PROFILE)
news = {"ticker": "NVDA", "status": "covered", "category": "resultats", "importance": 3, "source": "sec"}
assert notify.wants(P, "news", news)
assert not notify.wants({**P, "category_levels": {**P["category_levels"], "resultats": "recap"}}, "news", news)
assert not notify.wants({**P, "official_only": True}, "news", {**news, "source": "google_news"})
assert not notify.wants(P, "news", {**news, "status": "peer"})
assert not notify.wants({**P, "muted_tickers": ["NVDA"]}, "news", news)
assert not notify.wants(P, "news", {**news, "category": "contrat"})
assert notify._in_quiet_hours(P, dt.datetime(2026, 1, 1, 23)) and not notify._in_quiet_hours(P, dt.datetime(2026, 1, 1, 12))
assert not notify.wants({**P, "sources": ["Reuters"]}, "news", {**news, "source": "google_news", "publisher": "Les Echos"})
assert notify.wants({**P, "sources": ["Reuters"]}, "news", {**news, "source": "google_news", "publisher": "Reuters"})
assert sources.publisher_for("https://www.reuters.com/x") == "Reuters" and sources.publisher_for("https://investir.lesechos.fr/a") == "Investir"
assert sources.publisher_for("https://shady.example.com") == ""
print("réglages de notification et sources : OK")

now = dt.datetime.now(dt.timezone.utc)
FAKE = {
    "VST": [{"ticker": "VST", "source": "sec", "title": "8-K (items 2.02 : résultats)", "url": "https://sec.gov/x", "published": now.isoformat()}],
    "ENX.PA": [{"ticker": "ENX.PA", "source": "google_news", "title": "Euronext to acquire Athens Exchange - Reuters",
                "url": "https://news/1", "published": now.isoformat(), "publisher": "Reuters"},
               {"ticker": "ENX.PA", "source": "google_news", "title": "Euronext to acquire Athens Exchange - Les Echos",
                "url": "https://news/1b", "published": now.isoformat()}],
}
rnd = {"n": 0}
main.collect_company = lambda c, lookback_days: FAKE.get(c["ticker"], []) if rnd["n"] else [
    {"ticker": c["ticker"], "source": "rss", "title": f"Ancienne news {c['name']}", "url": f"https://old/{c['ticker']}", "published": now.isoformat()}]
notify._in_quiet_hours = lambda p, now=None: False
sources.quotes = lambda tickers: {t: {"last": 100.0, "prev_close": 93.0 if t == "VST" else 99.5,
                                      "change_pct": (100 / (93.0 if t == "VST" else 99.5) - 1) * 100} for t in tickers}
today = dt.date.today()
tomorrow = today + dt.timedelta(days=1)
sources.company_calendar = lambda t: [{"type": "EARNINGS", "date": tomorrow.isoformat(), "confirmed": 1, "source": "yahoo"}] if t == "ENX.PA" else []
sources.finnhub_earnings = lambda t: []

cfg = main.load_config()
store = SqliteStore(":memory:")
main.run_news(cfg, store)
assert notify.SENT == []
rnd["n"] = 1
main.run_news(cfg, store)
print("push news :", notify.SENT)
assert len(notify.SENT) == 2, "le doublon Google News doit être ignoré"
main.run_news(cfg, store)
assert len(notify.SENT) == 2, "pas de renvoi"
notify.SENT.clear()
if today.weekday() < 5:
    main.run_prices(cfg, store); main.run_prices(cfg, store)
    print("push cours :", notify.SENT)
    assert len(notify.SENT) == 1 and "Vistra" in notify.SENT[0][2]
notify.SENT.clear()
main.run_calendar(cfg, store)
ics = (main.ROOT / "docs/calendar.ics").read_text()
assert "BEGIN:VEVENT" in ics and "Euronext" in ics
main.run_reminders(cfg, store)
print("rappels :", notify.SENT)
assert any("Demain : résultats Euronext" in s[2] for s in notify.SENT)
main.run_morning(cfg, store)
main.run_reactions(cfg, store)
print("TOUT OK")
