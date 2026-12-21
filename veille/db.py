"""Base de données SQLite (fichier data/veille.db).

Le schéma est du SQL standard : il pourra être migré tel quel vers
Postgres (Supabase) le jour où l'app web arrivera.
"""
import hashlib
import sqlite3
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS news (
    id          TEXT PRIMARY KEY,          -- hash de l'URL ou du titre
    ticker      TEXT NOT NULL,
    source      TEXT NOT NULL,             -- sec, rss, google_news...
    title       TEXT NOT NULL,
    url         TEXT,
    published   TEXT,                      -- ISO 8601 UTC
    category    TEXT,                      -- resultats, guidance, ma, ...
    importance  INTEGER DEFAULT 1,         -- 1 info, 2 importante, 3 critique
    publisher   TEXT,                      -- Reuters, Les Echos, SEC...
    pushed      INTEGER DEFAULT 0,
    in_recap    INTEGER DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_news_ticker ON news(ticker, published);

CREATE TABLE IF NOT EXISTS events (
    id          TEXT PRIMARY KEY,
    ticker      TEXT,                      -- NULL pour un événement macro
    type        TEXT NOT NULL,             -- EARNINGS, DIVIDEND, AGM, FED, BCE...
    date        TEXT NOT NULL,             -- YYYY-MM-DD
    time        TEXT,                      -- HH:MM heure de Paris, optionnel
    title       TEXT NOT NULL,
    confirmed   INTEGER DEFAULT 0,
    source      TEXT,
    updated_at  TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS prices (
    ticker      TEXT NOT NULL,
    date        TEXT NOT NULL,
    close       REAL,
    change_pct  REAL,
    PRIMARY KEY (ticker, date)
);

CREATE TABLE IF NOT EXISTS price_alerts (
    ticker      TEXT NOT NULL,
    date        TEXT NOT NULL,
    direction   TEXT NOT NULL,             -- up / down
    change_pct  REAL,
    PRIMARY KEY (ticker, date, direction)
);

CREATE TABLE IF NOT EXISTS fundamentals (
    ticker      TEXT PRIMARY KEY,
    data        TEXT NOT NULL DEFAULT '{}',
    updated_at  TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS earnings_history (
    ticker        TEXT NOT NULL,
    date          TEXT NOT NULL,
    eps_estimate  REAL,
    eps_actual    REAL,
    surprise_pct  REAL,
    PRIMARY KEY (ticker, date)
);
"""


def connect(path="data/veille.db"):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path)
    con.row_factory = sqlite3.Row
    con.executescript(SCHEMA)
    return con


def make_id(*parts):
    return hashlib.sha1("|".join(str(p) for p in parts).encode()).hexdigest()[:16]


def insert_news(con, item):
    """Insère une news si elle est nouvelle. Renvoie True si nouvelle."""
    item = {"publisher": None, **item}
    cols = [r[1] for r in con.execute("PRAGMA table_info(news)")]
    if "publisher" not in cols:
        con.execute("ALTER TABLE news ADD COLUMN publisher TEXT")
    cur = con.execute(
        """INSERT OR IGNORE INTO news
           (id, ticker, source, title, url, published, category, importance, publisher)
           VALUES (:id, :ticker, :source, :title, :url, :published, :category, :importance, :publisher)""",
        item,
    )
    return cur.rowcount == 1


def upsert_event(con, ev):
    con.execute(
        """INSERT INTO events (id, ticker, type, date, time, title, confirmed, source)
           VALUES (:id, :ticker, :type, :date, :time, :title, :confirmed, :source)
           ON CONFLICT(id) DO UPDATE SET date=excluded.date, time=excluded.time,
             title=excluded.title, confirmed=excluded.confirmed,
             updated_at=datetime('now')""",
        ev,
    )
