"""Couche de stockage.

- SupabaseStore : production (app Vela). Activé si SUPABASE_URL et SUPABASE_SERVICE_KEY sont définis.
- SqliteStore   : tests hors ligne et usage local sans Supabase.
Les deux exposent exactement les mêmes méthodes.
"""
import datetime as dt
import json
import os
import sqlite3
from pathlib import Path

import requests
import yaml

from . import db as sqlite_db

ROOT = Path(__file__).resolve().parent.parent


def generate_vapid():
    """Renvoie (clé privée, clé publique) au format base64url attendu par Web Push."""
    import base64
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    k = ec.generate_private_key(ec.SECP256R1())
    raw = k.private_numbers().private_value.to_bytes(32, "big")
    pub = k.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    b64 = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=").decode()
    return b64(raw), b64(pub)


def get_store():
    url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_KEY")
    if url and key:
        return SupabaseStore(url, key)
    return SqliteStore(str(ROOT / "data/veille.db"))


# =====================================================================
class SupabaseStore:
    def __init__(self, url, key):
        self.base = url.rstrip("/") + "/rest/v1"
        self.no_publisher = False
        self.h = {"apikey": key, "Content-Type": "application/json"}
        if not key.startswith("sb_"):  # anciennes clés JWT : aussi en Bearer ; nouvelles clés sb_secret_ : apikey seul
            self.h["Authorization"] = f"Bearer {key}"

    # -- utilitaires
    def _get(self, table, params):
        r = requests.get(f"{self.base}/{table}", headers=self.h, params=params, timeout=30)
        r.raise_for_status()
        return r.json()

    def _post(self, table, rows, on_conflict=None, ignore=False, returning=False):
        if not rows:
            return []
        prefer = ["resolution=ignore-duplicates" if ignore else "resolution=merge-duplicates",
                  "return=representation" if returning else "return=minimal"]
        params = {"on_conflict": on_conflict} if on_conflict else {}
        r = requests.post(f"{self.base}/{table}", headers={**self.h, "Prefer": ",".join(prefer)},
                          params=params, data=json.dumps(rows, default=str), timeout=30)
        r.raise_for_status()
        return r.json() if returning else []

    # -- sociétés
    def companies(self):
        return self._get("companies", {"active": "eq.true", "order": "status,name"})

    def update_company(self, ticker, patch):
        r = requests.patch(f"{self.base}/companies", headers=self.h, params={"ticker": f"eq.{ticker}"},
                           data=json.dumps(patch), timeout=30)
        r.raise_for_status()

    # -- news
    def news_count(self, ticker):
        r = requests.get(f"{self.base}/news", headers={**self.h, "Prefer": "count=exact", "Range": "0-0"},
                         params={"ticker": f"eq.{ticker}", "select": "id"}, timeout=30)
        r.raise_for_status()
        return int(r.headers.get("Content-Range", "*/0").split("/")[-1] or 0)

    def insert_news_batch(self, items):
        """Insère, renvoie seulement les news réellement nouvelles."""
        cols = ["id", "ticker", "source", "title", "url", "published", "category", "importance", "publisher"]
        if self.no_publisher:
            cols.remove("publisher")
        uniq = {i["id"]: {k: i.get(k) for k in cols} for i in items}
        try:
            return self._post("news", list(uniq.values()), on_conflict="id", ignore=True, returning=True)
        except requests.HTTPError as exc:
            # Colonne "publisher" absente tant que supabase/002_sources.sql n'a pas été exécuté
            if "publisher" in exc.response.text and not self.no_publisher:
                print("[vela] colonne publisher absente : exécutez supabase/002_sources.sql")
                self.no_publisher = True
                return self.insert_news_batch(items)
            raise

    def _get_all(self, table, params, page=1000):
        """Supabase renvoie 1000 lignes maximum par requête : on pagine."""
        out, offset = [], 0
        while True:
            rows = self._get(table, {**params, "limit": str(page), "offset": str(offset)})
            out += rows
            if len(rows) < page:
                return out
            offset += page

    def news_since(self, since_iso):
        return self._get_all("news", {"created_at": f"gte.{since_iso}", "order": "importance.desc,published.desc,id"})

    def important_news(self):
        return self._get_all("news", {"importance": "gte.2", "order": "published.asc,id"})

    def update_news(self, rows):
        cols = ["id", "ticker", "source", "title", "url", "published", "category", "importance", "publisher"]
        if self.no_publisher:
            cols.remove("publisher")
        self._post("news", [{k: r.get(k) for k in cols} for r in rows], on_conflict="id")

    def delete_news(self, ids):
        for i in range(0, len(ids), 100):
            chunk = ",".join(f'"{x}"' for x in ids[i:i + 100])
            r = requests.delete(f"{self.base}/news", headers=self.h, params={"id": f"in.({chunk})"}, timeout=30)
            r.raise_for_status()

    # -- événements
    def upsert_events(self, events):
        self._post("events", events, on_conflict="id")

    def events_between(self, d1, d2):
        return self._get("events", {"and": f"(date.gte.{d1},date.lte.{d2})", "order": "date,time"})

    # -- cours
    def upsert_price(self, ticker, date, close, chg):
        self._post("prices", [{"ticker": ticker, "date": date, "close": close, "change_pct": chg}], on_conflict="ticker,date")

    def upsert_prices(self, rows):
        for i in range(0, len(rows), 1000):
            self._post("prices", rows[i:i + 1000], on_conflict="ticker,date")

    def upsert_fundamentals(self, rows):
        self._post("fundamentals", [{**r, "updated_at": dt.datetime.now(dt.timezone.utc).isoformat()} for r in rows],
                   on_conflict="ticker")

    def upsert_earnings_history(self, rows):
        self._post("earnings_history", rows, on_conflict="ticker,date")

    def add_price_alert(self, ticker, date, direction, chg):
        rows = self._post("price_alerts", [{"ticker": ticker, "date": date, "direction": direction, "change_pct": chg}],
                          on_conflict="ticker,date,direction", ignore=True, returning=True)
        return bool(rows)

    def latest_prices(self):
        last = self._get("prices", {"select": "date", "order": "date.desc", "limit": "1"})
        return self._get("prices", {"date": f"eq.{last[0]['date']}"}) if last else []

    def prices_from(self, ticker, date, limit=2):
        return self._get("prices", {"ticker": f"eq.{ticker}", "date": f"gte.{date}", "order": "date", "limit": str(limit)})

    # -- utilisateurs et notifications
    def recipients(self):
        """[(profil, [abonnements push])]"""
        profiles = self._get("profiles", {})
        subs = self._get("push_subscriptions", {})
        return [(p, [s for s in subs if s["user_id"] == p["user_id"]]) for p in profiles]

    def log_notification(self, user_id, key):
        return bool(self._post("notifications_log", [{"user_id": user_id, "key": key}],
                               on_conflict="user_id,key", ignore=True, returning=True))

    def vapid_private_key(self):
        """Clé privée des notifications : créée automatiquement au premier passage."""
        rows = self._get("app_secrets", {"key": "eq.vapid_private"})
        if rows:
            return rows[0]["value"]
        priv, pub = generate_vapid()
        self._post("app_secrets", [{"key": "vapid_private", "value": priv}], on_conflict="key")
        self._post("app_config", [{"key": "vapid_public", "value": pub}], on_conflict="key")
        print("[vela] clés de notification créées")
        return priv

    def delete_subscription(self, endpoint):
        requests.delete(f"{self.base}/push_subscriptions", headers=self.h, params={"endpoint": f"eq.{endpoint}"}, timeout=30)


# =====================================================================
DEFAULT_PROFILE = {
    "user_id": "local", "display_name": "local",
    "category_levels": {"resultats": "push", "guidance": "push", "ma": "push", "dirigeants": "push", "notation": "recap",
                        "contrat": "recap", "capital": "recap", "juridique": "recap", "evenement": "recap", "autre": "recap"},
    "official_only": False, "price_alerts": True, "earnings_reminder": True, "macro_reminder": True,
    "peer_push": False, "quiet_start": 22, "quiet_end": 7, "muted_tickers": [],
}


class SqliteStore:
    def __init__(self, path):
        self.con = sqlite_db.connect(path)
        self.con.executescript("CREATE TABLE IF NOT EXISTS notifications_log (user_id TEXT, key TEXT, PRIMARY KEY (user_id, key));")

    def _rows(self, sql, args=()):
        return [dict(r) for r in self.con.execute(sql, args).fetchall()]

    def companies(self):
        cfg = yaml.safe_load((ROOT / "config/config.yaml").read_text(encoding="utf-8"))
        return [{"price_alert_pct": cfg["settings"]["price_alert_pct"], "feeds": [], "peers": [], "cik": None, **c}
                for c in cfg["companies"]]

    def update_company(self, ticker, patch):
        pass

    def news_count(self, ticker):
        return self.con.execute("SELECT COUNT(*) FROM news WHERE ticker=?", (ticker,)).fetchone()[0]

    def insert_news_batch(self, items):
        new = [i for i in items if sqlite_db.insert_news(self.con, i)]
        self.con.commit()
        return new

    def news_since(self, since_iso):
        return self._rows("SELECT * FROM news WHERE created_at >= ? ORDER BY importance DESC, published DESC",
                          (since_iso.replace("T", " ")[:19],))

    def important_news(self):
        return self._rows("SELECT * FROM news WHERE importance>=2 ORDER BY published")

    def update_news(self, rows):
        self.con.executemany("UPDATE news SET category=?, importance=?, publisher=? WHERE id=?",
                             [(r["category"], r["importance"], r.get("publisher"), r["id"]) for r in rows])
        self.con.commit()

    def delete_news(self, ids):
        self.con.executemany("DELETE FROM news WHERE id=?", [(i,) for i in ids])
        self.con.commit()

    def upsert_events(self, events):
        for e in events:
            sqlite_db.upsert_event(self.con, {**e, "confirmed": int(e["confirmed"])})
        self.con.commit()

    def events_between(self, d1, d2):
        return self._rows("SELECT * FROM events WHERE date BETWEEN ? AND ? ORDER BY date, time", (d1, d2))

    def upsert_price(self, ticker, date, close, chg):
        self.con.execute("INSERT OR REPLACE INTO prices VALUES (?,?,?,?)", (ticker, date, close, chg))
        self.con.commit()

    def upsert_prices(self, rows):
        self.con.executemany("INSERT OR REPLACE INTO prices VALUES (?,?,?,?)",
                             [(r["ticker"], r["date"], r["close"], r["change_pct"]) for r in rows])
        self.con.commit()

    def upsert_fundamentals(self, rows):
        self.con.executemany("INSERT OR REPLACE INTO fundamentals (ticker, data) VALUES (?,?)",
                             [(r["ticker"], json.dumps(r["data"])) for r in rows])
        self.con.commit()

    def upsert_earnings_history(self, rows):
        self.con.executemany("INSERT OR REPLACE INTO earnings_history VALUES (?,?,?,?,?)",
                             [(r["ticker"], r["date"], r["eps_estimate"], r["eps_actual"], r["surprise_pct"]) for r in rows])
        self.con.commit()

    def add_price_alert(self, ticker, date, direction, chg):
        cur = self.con.execute("INSERT OR IGNORE INTO price_alerts VALUES (?,?,?,?)", (ticker, date, direction, chg))
        self.con.commit()
        return cur.rowcount == 1

    def latest_prices(self):
        return self._rows("SELECT * FROM prices WHERE date=(SELECT MAX(date) FROM prices) ORDER BY ABS(change_pct) DESC")

    def prices_from(self, ticker, date, limit=2):
        return self._rows("SELECT * FROM prices WHERE ticker=? AND date>=? ORDER BY date LIMIT ?", (ticker, date, limit))

    def recipients(self):
        return [(DEFAULT_PROFILE, [])]

    def log_notification(self, user_id, key):
        cur = self.con.execute("INSERT OR IGNORE INTO notifications_log VALUES (?,?)", (user_id, key))
        self.con.commit()
        return cur.rowcount == 1

    def vapid_private_key(self):
        return os.environ.get("VAPID_PRIVATE_KEY")

    def delete_subscription(self, endpoint):
        pass
