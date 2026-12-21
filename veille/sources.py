"""Collecteurs de données. Chaque fonction renvoie une liste de dicts simples.

Sources :
- SEC EDGAR (officiel, gratuit) : dépôts 8-K, 10-Q, 10-K des sociétés US
- Flux RSS officiels (diffuseurs de communiqués, sites IR)
- Google News RSS (presse, en complément)
- Yahoo Finance via yfinance (cours, dates de résultats et de dividendes)
- Finnhub (optionnel, clé gratuite) : calendrier de résultats
"""
import datetime as dt
import os
import time
import urllib.parse

import feedparser
import requests

# La SEC exige un User-Agent avec un contact. Mettez le vôtre dans le secret SEC_USER_AGENT.
SEC_UA = os.environ.get("SEC_USER_AGENT", "Veille Equity Research contact@example.com")
HTTP_TIMEOUT = 20

SEC_ITEMS = {
    "1.01": "accord important", "1.02": "fin d'accord important", "2.01": "acquisition/cession finalisée",
    "2.02": "résultats", "2.03": "nouvelle dette", "2.05": "restructuration", "2.06": "dépréciation", "3.02": "émission d'actions",
    "5.02": "changement de dirigeants", "5.07": "vote AG", "7.01": "communication (Reg FD)", "8.01": "autre événement",
}
SEC_FORMS = {"8-K", "10-Q", "10-K", "6-K", "20-F", "SC 13D", "S-4", "DEF 14A"}


def _iso(struct_time):
    if not struct_time:
        return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
    return dt.datetime(*struct_time[:6], tzinfo=dt.timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------- SEC EDGAR
def sec_filings(cik, ticker, limit=15):
    cik10 = str(cik).zfill(10)
    r = requests.get(f"https://data.sec.gov/submissions/CIK{cik10}.json",
                     headers={"User-Agent": SEC_UA}, timeout=HTTP_TIMEOUT)
    r.raise_for_status()
    rec = r.json()["filings"]["recent"]
    out = []
    for i in range(min(limit, len(rec["form"]))):
        form = rec["form"][i]
        if form not in SEC_FORMS:
            continue
        items = [x.strip() for x in (rec.get("items", [""] * 999)[i] or "").split(",") if x.strip() and x.strip() != "9.01"]
        labels = ", ".join(SEC_ITEMS.get(x, x) for x in items)
        acc = rec["accessionNumber"][i].replace("-", "")
        url = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc}/{rec['primaryDocument'][i]}"
        title = f"{form}" + (f" (items {', '.join(items)} : {labels})" if items else "")
        published = rec["acceptanceDateTime"][i] or rec["filingDate"][i]
        out.append({"ticker": ticker, "source": "sec", "title": title, "url": url, "publisher": "SEC",
                    "published": published.replace(".000Z", "+00:00")})
    return out


_SEC_TICKERS = {}


def sec_cik_for(ticker):
    """CIK SEC d'un ticker US (ex. NVDA -> 1045810), None si introuvable."""
    if not _SEC_TICKERS:
        r = requests.get("https://www.sec.gov/files/company_tickers.json", headers={"User-Agent": SEC_UA}, timeout=HTTP_TIMEOUT)
        r.raise_for_status()
        _SEC_TICKERS.update({v["ticker"].upper(): str(v["cik_str"]) for v in r.json().values()})
    return _SEC_TICKERS.get(ticker.upper().replace("-", "."), _SEC_TICKERS.get(ticker.upper()))


# ---------------------------------------------------------------- RSS
# Sources de presse reconnues : seules celles-ci sont collectées (domaine -> nom affiché)
TRUSTED_EN = {
    "reuters.com": "Reuters", "bloomberg.com": "Bloomberg", "ft.com": "Financial Times", "wsj.com": "Wall Street Journal",
    "cnbc.com": "CNBC", "barrons.com": "Barron's", "marketwatch.com": "MarketWatch", "apnews.com": "AP",
    "economist.com": "The Economist", "marketscreener.com": "MarketScreener",
}
TRUSTED_FR = {
    "lesechos.fr": "Les Echos", "boursorama.com": "Boursorama", "zonebourse.com": "Zonebourse", "agefi.fr": "L'Agefi",
    "lefigaro.fr": "Le Figaro", "latribune.fr": "La Tribune", "investir.lesechos.fr": "Investir", "bfmtv.com": "BFM Bourse",
    "lemonde.fr": "Le Monde",
}
TRUSTED = {**TRUSTED_EN, **TRUSTED_FR}


def publisher_for(url, fallback=""):
    host = urllib.parse.urlparse(url or "").netloc.lower().removeprefix("www.")
    for dom, name in sorted(TRUSTED.items(), key=lambda kv: -len(kv[0])):
        if host == dom or host.endswith("." + dom):
            return name
    return fallback


def rss(url, ticker, source="rss", publisher=""):
    feed = feedparser.parse(url, agent=SEC_UA)
    out = []
    for e in feed.entries:
        src = e.get("source") or {}
        pub = publisher_for(src.get("href", ""), src.get("title", "")) if source == "google_news" else publisher
        out.append({"ticker": ticker, "source": source, "title": e.get("title", "").strip(), "url": e.get("link"),
                    "published": _iso(e.get("published_parsed") or e.get("updated_parsed")), "publisher": pub})
    return out


def google_news(name, ticker, days=2):
    """Titres de la presse reconnue uniquement (requêtes limitées aux domaines de confiance)."""
    out = []
    editions = (("fr", "FR", "FR:fr", TRUSTED_FR), ("en-US", "US", "US:en", TRUSTED_EN))
    for hl, gl, ceid, domains in editions:
        sites = " OR ".join(f"site:{d}" for d in domains)
        q = urllib.parse.quote(f'"{name}" ({sites}) when:{days}d')
        url = f"https://news.google.com/rss/search?q={q}&hl={hl}&gl={gl}&ceid={ceid}"
        out += [i for i in rss(url, ticker, source="google_news") if i["publisher"] in TRUSTED.values()]
        time.sleep(1)
    return out


# ---------------------------------------------------------------- Cours
def finnhub_quote(ticker):
    key = os.environ.get("FINNHUB_KEY")
    if not key or "." in ticker or ticker.startswith("^"):
        return None  # Finnhub gratuit : temps réel pour les actions US uniquement
    r = requests.get("https://finnhub.io/api/v1/quote", params={"symbol": ticker, "token": key}, timeout=HTTP_TIMEOUT)
    r.raise_for_status()
    j = r.json()
    if not j.get("c") or not j.get("pc"):
        return None
    return {"last": j["c"], "prev_close": j["pc"], "change_pct": (j["c"] / j["pc"] - 1) * 100, "source": "finnhub"}


def quotes(tickers):
    """Renvoie {ticker: {"last": x, "prev_close": y, "change_pct": z, "source": s}}.
    Finnhub (temps réel, US) en priorité, Yahoo Finance pour le reste et en secours."""
    import yfinance as yf
    res = {}
    for t in tickers:
        try:
            q = finnhub_quote(t)
            if q:
                res[t] = q
                continue
        except Exception as exc:
            print(f"[cours] finnhub {t} : {exc}")
        try:
            fi = yf.Ticker(t).fast_info
            last, prev = fi["last_price"], fi["previous_close"]
            if last and prev:
                res[t] = {"last": last, "prev_close": prev, "change_pct": (last / prev - 1) * 100, "source": "yahoo"}
        except Exception as exc:  # une société en erreur ne bloque pas les autres
            print(f"[cours] {t} : {exc}")
    return res


# ---------------------------------------------------------------- Calendrier société
def company_calendar(ticker):
    """Dates de résultats et de dividendes connues de Yahoo Finance."""
    import yfinance as yf
    events = []
    try:
        cal = yf.Ticker(ticker).calendar or {}
    except Exception as exc:
        print(f"[calendrier] {ticker} : {exc}")
        return events
    earn = cal.get("Earnings Date") or []
    if earn:
        d = earn[0]
        # Yahoo donne une fourchette quand la date n'est pas confirmée
        events.append({"type": "EARNINGS", "date": d.isoformat(), "confirmed": int(len(earn) == 1),
                       "source": "yahoo"})
    if cal.get("Ex-Dividend Date"):
        events.append({"type": "EX_DIVIDEND", "date": cal["Ex-Dividend Date"].isoformat(), "confirmed": 1, "source": "yahoo"})
    if cal.get("Dividend Date"):
        events.append({"type": "DIVIDEND_PAY", "date": cal["Dividend Date"].isoformat(), "confirmed": 1, "source": "yahoo"})
    return events


def finnhub_earnings(ticker, days_ahead=200):
    key = os.environ.get("FINNHUB_KEY")
    if not key:
        return []
    today = dt.date.today()
    r = requests.get("https://finnhub.io/api/v1/calendar/earnings", timeout=HTTP_TIMEOUT,
                     params={"from": today.isoformat(), "to": (today + dt.timedelta(days=days_ahead)).isoformat(),
                             "symbol": ticker, "token": key})
    r.raise_for_status()
    return [{"type": "EARNINGS", "date": e["date"], "confirmed": 0, "source": "finnhub",
             "hour": e.get("hour")} for e in r.json().get("earningsCalendar", [])]


# ---------------------------------------------------------------- Données de marché (Yahoo Finance, quotidien)
def price_history(tickers, period="2y"):
    """Clôtures quotidiennes : [{ticker, date, close, change_pct}]."""
    import yfinance as yf
    rows = []
    for t in tickers:
        try:
            h = yf.Ticker(t).history(period=period, auto_adjust=False)
        except Exception as exc:
            print(f"[historique] {t} : {exc}")
            continue
        if h is None or h.empty or "Close" not in h:
            continue
        close = h["Close"].dropna()
        chg = close.pct_change() * 100
        for idx, v in close.items():
            c = chg.get(idx)
            rows.append({"ticker": t, "date": idx.date().isoformat(), "close": round(float(v), 4),
                         "change_pct": None if c != c or c is None else round(float(c), 3)})
    return rows


FUNDAMENTAL_KEYS = {
    "marketCap": "market_cap", "enterpriseValue": "ev", "currency": "currency", "trailingPE": "pe",
    "forwardPE": "pe_fwd", "enterpriseToEbitda": "ev_ebitda", "enterpriseToRevenue": "ev_sales",
    "priceToBook": "pb", "dividendRate": "div_rate", "fiftyTwoWeekHigh": "high_52w", "fiftyTwoWeekLow": "low_52w",
    "targetMeanPrice": "target", "numberOfAnalystOpinions": "analysts", "recommendationKey": "reco",
    "beta": "beta", "revenueGrowth": "rev_growth", "ebitdaMargins": "ebitda_margin", "sector": "sector",
    "industry": "industry", "country": "country", "longBusinessSummary": "summary",
}


def fundamentals(ticker):
    """Multiples, consensus et profil (Yahoo Finance). Données indicatives, pas FactSet."""
    import yfinance as yf
    info = yf.Ticker(ticker).info or {}
    data = {}
    for k, v in FUNDAMENTAL_KEYS.items():
        x = info.get(k)
        if x is None or (isinstance(x, float) and x != x):
            continue
        data[v] = x
    if ticker.endswith(".L") and info.get("currency") == "GBp":
        data["currency"] = "GBp"  # pence : les montants par action sont en pence, la capitalisation en livres
    if isinstance(data.get("summary"), str):
        data["summary"] = data["summary"][:900]
    return data


def earnings_history(ticker, limit=12):
    """Résultats passés : BPA attendu, publié et surprise (Yahoo Finance)."""
    import yfinance as yf
    df = yf.Ticker(ticker).get_earnings_dates(limit=limit)
    rows = []
    if df is None or df.empty:
        return rows
    for idx, r in df.iterrows():
        act = r.get("Reported EPS")
        if act is None or act != act:
            continue  # date future
        num = lambda x: None if x is None or x != x else round(float(x), 4)
        rows.append({"ticker": ticker, "date": idx.date().isoformat(), "eps_estimate": num(r.get("EPS Estimate")),
                     "eps_actual": num(act), "surprise_pct": num(r.get("Surprise(%)"))})
    return rows
