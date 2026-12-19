"""Notifications : push web (app Vela) selon les réglages de chaque utilisateur, et mail de récap."""
import datetime as dt
import json
import os
import re
import smtplib
from email.message import EmailMessage
from pathlib import Path
from zoneinfo import ZoneInfo

ICONS = {3: "🔴", 2: "🟠", 1: "⚪"}
PARIS = ZoneInfo("Europe/Paris")
APP_URL = os.environ.get("VELA_APP_URL", "https://pplxul.github.io/veille/")
SENT = []  # trace des envois (utile pour les tests et les logs)


def _in_quiet_hours(profile, now=None):
    h = (now or dt.datetime.now(PARIS)).hour
    start, end = profile.get("quiet_start", 22), profile.get("quiet_end", 7)
    if start == end:
        return False
    return start <= h or h < end if start > end else start <= h < end


def wants(profile, kind, meta):
    """Décide si cet utilisateur veut une notification pour cet événement."""
    if meta.get("ticker") in (profile.get("muted_tickers") or []):
        return False
    if kind == "news":
        level = (profile.get("category_levels") or {}).get(meta["category"], "recap")
        if level != "push" or meta.get("importance", 1) < 2:
            return False
        if meta.get("status") == "peer" and not profile.get("peer_push"):
            return False
        if profile.get("official_only") and meta.get("source") == "google_news":
            return False
        chosen = profile.get("sources") or []
        if chosen and meta.get("source") == "google_news" and meta.get("publisher") not in chosen:
            return False
        return True
    if kind == "price":
        return bool(profile.get("price_alerts", True))
    if kind == "earnings_reminder":
        return bool(profile.get("earnings_reminder", True))
    if kind == "macro_reminder":
        return bool(profile.get("macro_reminder", True))
    return False


def _vapid_claims():
    ua = os.environ.get("SEC_USER_AGENT", "")
    m = re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", ua)
    return {"sub": f"mailto:{m.group(0) if m else 'vela@example.com'}"}


def _webpush(sub, payload, key):
    """Renvoie False si l'abonnement est mort (à supprimer)."""
    from pywebpush import WebPushException, webpush
    try:
        webpush(subscription_info={"endpoint": sub["endpoint"], "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]}},
                data=json.dumps(payload), vapid_private_key=key,
                vapid_claims=_vapid_claims(), ttl=12 * 3600)
        return True
    except WebPushException as exc:
        code = getattr(exc.response, "status_code", None)
        print(f"[push] échec {code} : {exc}")
        return code not in (404, 410)


def dispatch(store, kind, key, title, body, url=None, meta=None, ignore_quiet=False):
    """Envoie à chaque utilisateur qui le souhaite, une seule fois par clé."""
    meta = meta or {}
    payload = {"title": title, "body": body, "url": url or APP_URL, "tag": key[:60]}
    key_cache = {}
    for profile, subs in store.recipients():
        if not wants(profile, kind, meta):
            continue
        if not ignore_quiet and _in_quiet_hours(profile):
            continue  # reste visible dans le fil de l'app
        if not store.log_notification(profile["user_id"], key):
            continue  # déjà envoyé
        SENT.append((profile["user_id"], kind, title))
        if subs and "k" not in key_cache:
            key_cache["k"] = store.vapid_private_key()
        if not subs or not key_cache.get("k"):
            print(f"[push] (aucun appareil) {profile.get('display_name')} : {title} | {body}")
            continue
        for s in subs:
            if not _webpush(s, payload, key_cache["k"]):
                store.delete_subscription(s["endpoint"])
        print(f"[push] {profile.get('display_name')} : {title}")


def send_email(cfg, subject, html):
    e = cfg["notifications"]["email"]
    host, user = os.environ.get(e["smtp_host_env"]), os.environ.get(e["smtp_user_env"])
    pwd, sender = os.environ.get(e["smtp_password_env"]), os.environ.get(e["sender_env"], user)
    recipients = [r.strip() for r in os.environ.get(e["recipients_env"], "").split(",") if r.strip()]
    if not (e.get("enabled") and host and user and pwd and recipients):
        out = Path(__file__).resolve().parent.parent / "data/recap.html"
        out.parent.mkdir(exist_ok=True)
        out.write_text(html, encoding="utf-8")
        print("[mail] SMTP non configuré, aperçu écrit dans data/recap.html")
        return
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, sender, ", ".join(recipients)
    msg.set_content("Ouvrez ce mail en HTML.")
    msg.add_alternative(html, subtype="html")
    with smtplib.SMTP(host, 587, timeout=30) as s:
        s.starttls()
        s.login(user, pwd)
        s.send_message(msg)
