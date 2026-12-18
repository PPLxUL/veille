"""Export du calendrier au format .ics (abonnement dans Outlook ou Google Calendar)."""
import datetime as dt
from zoneinfo import ZoneInfo

PARIS = ZoneInfo("Europe/Paris")

TYPE_LABELS = {
    "EARNINGS": "📊 Résultats", "EX_DIVIDEND": "💶 Détachement dividende", "DIVIDEND_PAY": "💶 Paiement dividende",
    "AGM": "🗳️ Assemblée générale", "CMD": "🎤 Capital Markets Day", "FED": "🏦", "BCE": "🏦", "MACRO": "📈",
}


def _esc(s):
    return s.replace("\\", "\\\\").replace(",", "\\,").replace(";", "\\;").replace("\n", "\\n")


def _fold(line):
    """Coupe les lignes à 75 octets (norme iCalendar, exigée par certains Outlook)."""
    out, cur = [], ""
    for ch in line:
        if len((cur + ch).encode("utf-8")) > 75:
            out.append(cur)
            cur = " " + ch
        else:
            cur += ch
    return "\r\n".join(out + [cur])


def build_ics(events, names):
    """events : lignes de la table events ; names : {ticker: nom}."""
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Veille Equity Research//FR", "CALSCALE:GREGORIAN",
             "METHOD:PUBLISH", "X-WR-CALNAME:Veille Equity Research", "X-WR-TIMEZONE:Europe/Paris",
             "REFRESH-INTERVAL;VALUE=DURATION:PT6H"]
    for ev in events:
        ev = dict(ev)
        label = TYPE_LABELS.get(ev["type"], ev["type"])
        company = names.get(ev["ticker"], ev["ticker"] or "")
        summary = f"{label} {company}".strip() if ev["ticker"] else f"{label} {ev['title']}".strip()
        if ev["ticker"] and not ev.get("confirmed"):
            summary += " (date estimée)"
        d = ev["date"].replace("-", "")
        lines += ["BEGIN:VEVENT", f"UID:{ev['id']}@veille-er", f"DTSTAMP:{now}"]
        if ev.get("time"):
            hh, mm = (int(x) for x in ev["time"].split(":"))
            local = dt.datetime.combine(dt.date.fromisoformat(ev["date"]), dt.time(hh, mm), PARIS)
            lines.append("DTSTART:" + local.astimezone(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
            lines.append("DURATION:PT1H")
        else:
            nxt = (dt.date.fromisoformat(ev["date"]) + dt.timedelta(days=1)).strftime("%Y%m%d")
            lines += [f"DTSTART;VALUE=DATE:{d}", f"DTEND;VALUE=DATE:{nxt}"]
        lines += [f"SUMMARY:{_esc(summary)}", f"DESCRIPTION:{_esc(ev['title'] + ' | source : ' + (ev.get('source') or ''))}",
                  # rappel 1 jour avant
                  "BEGIN:VALARM", "ACTION:DISPLAY", f"DESCRIPTION:{_esc(summary)}", "TRIGGER:-P1D", "END:VALARM",
                  "END:VEVENT"]
    lines.append("END:VCALENDAR")
    return "\r\n".join(_fold(l) for l in lines) + "\r\n"
