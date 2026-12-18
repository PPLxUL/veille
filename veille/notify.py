"""Envoi des notifications : push (ntfy ou Telegram) et mail (SMTP)."""
import os
from pathlib import Path
import smtplib
from email.message import EmailMessage

import requests

ICONS = {3: "🔴", 2: "🟠", 1: "⚪"}


def push(cfg, title, body, url=None, importance=2):
    p = cfg["notifications"]["push"]
    channel = p.get("channel", "none")
    if channel == "ntfy":
        topic = os.environ.get(p["ntfy_topic_env"])
        if not topic:
            print("[push] NTFY_TOPIC manquant, notification affichée seulement :", title)
            return
        headers = {"Title": title.encode("utf-8"), "Priority": {3: "5", 2: "4"}.get(importance, "3")}
        if url:
            headers["Click"] = url
        requests.post(f"https://ntfy.sh/{topic}", data=body.encode("utf-8"), headers=headers, timeout=15)
    elif channel == "telegram":
        token, chat = os.environ.get(p["telegram_token_env"]), os.environ.get(p["telegram_chat_env"])
        if not (token and chat):
            print("[push] secrets Telegram manquants :", title)
            return
        text = f"{ICONS.get(importance, '')} *{title}*\n{body}" + (f"\n{url}" if url else "")
        requests.post(f"https://api.telegram.org/bot{token}/sendMessage",
                      json={"chat_id": chat, "text": text, "parse_mode": "Markdown",
                            "disable_web_page_preview": True}, timeout=15)
    else:
        print("[push]", title, "|", body)


def send_email(cfg, subject, html):
    e = cfg["notifications"]["email"]
    if not e.get("enabled"):
        return
    host, user = os.environ.get(e["smtp_host_env"]), os.environ.get(e["smtp_user_env"])
    pwd, sender = os.environ.get(e["smtp_password_env"]), os.environ.get(e["sender_env"], user)
    recipients = [r.strip() for r in os.environ.get(e["recipients_env"], "").split(",") if r.strip()]
    if not (host and user and pwd and recipients):
        print("[mail] secrets SMTP manquants, mail non envoyé. Aperçu écrit dans data/recap.html")
        out = Path(__file__).resolve().parent.parent / "data/recap.html"
        out.parent.mkdir(exist_ok=True)
        out.write_text(html, encoding="utf-8")
        return
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, sender, ", ".join(recipients)
    msg.set_content("Ouvrez ce mail en HTML.")
    msg.add_alternative(html, subtype="html")
    with smtplib.SMTP(host, 587, timeout=30) as s:
        s.starttls()
        s.login(user, pwd)
        s.send_message(msg)
