# Veille Equity Research

Suivi automatique des sociétés couvertes : communiqués et news importantes (notification push),
alertes de cours (±5 %), calendrier des résultats, dividendes et réunions Fed/BCE (abonnement Outlook),
récap du matin par mail, et export des réactions de marché pour les posts LinkedIn.

Coût : 0 €. Tout tourne sur GitHub Actions (gratuit) ou sur une machine allumée en permanence.

## Ce que fait chaque commande

| Commande | Rôle | Fréquence prévue |
|---|---|---|
| `python -m veille news` | SEC (US), flux RSS officiels, Google News ; classement ; push si important | toutes les 10 min (GitHub) ou 2 min (`loop`) |
| `python -m veille prices` | cours des sociétés couvertes et des indices ; push si seuil franchi | toutes les 10 min en semaine |
| `python -m veille calendar` | dates de résultats et dividendes + macro ; écrit `docs/calendar.ics` | 1 fois par jour |
| `python -m veille morning` | récap HTML par mail : news, peers, agenda 14 jours, dernière séance | 1 fois par jour |
| `python -m veille reactions` | `data/reactions.csv` : news importantes + variation du cours J et J+1 | à la demande |
| `python -m veille loop` | tout ce qui précède en continu (réactivité 1-2 min) | serveur ou PC allumé |

## Niveaux d'importance

- 🔴 3 critique : résultats, guidance, M&A (communiqué officiel) → push immédiat
- 🟠 2 importante : dirigeants, analystes, gros contrat, dividende, juridique, articles de presse sur résultats/M&A → push
- ⚪ 1 info → récap du matin seulement
- Les peers n'envoient jamais de push : leurs news importantes vont dans le récap.

Les règles sont dans `veille/classify.py` (mots-clés français et anglais), faciles à ajuster.

## Mise en route (une seule fois)

1. **GitHub** : créer un compte, puis un dépôt public `veille` et y déposer ce dossier.
   (Public pour pouvoir publier le calendrier gratuitement. Aucun secret n'est dans les fichiers.)
2. **Notifications push** : installer l'app **ntfy** (Android/iOS), s'abonner à un nom de topic long et
   difficile à deviner (ex. `er-veille-8f3k2q`). Hugo et toi vous abonnez au même topic.
3. **Mail** : créer un compte gratuit Brevo (SMTP), récupérer hôte, identifiant et clé SMTP.
4. **Secrets GitHub** (Settings > Secrets and variables > Actions) :
   `NTFY_TOPIC`, `SEC_USER_AGENT` (ex. `Veille ER votre.mail@exemple.com`), `SMTP_HOST`, `SMTP_USER`,
   `SMTP_PASSWORD`, `SMTP_SENDER`, `RECIPIENTS` (adresses Outlook séparées par des virgules),
   `FINNHUB_KEY` (optionnel).
5. **Calendrier** : activer GitHub Pages (Settings > Pages > branche `main`, dossier `/docs`), puis dans
   Outlook : Ajouter un calendrier > S'abonner à partir du web > `https://<compte>.github.io/veille/calendar.ics`.
6. **Sociétés** : modifier `config/config.yaml` (nom, ticker Yahoo, CIK SEC pour les US, peers).

## Ajouter une société

Ajouter un bloc dans `config/config.yaml` avec `status: covered`. Le premier passage enregistre
l'historique sans envoyer de notification, pour ne pas vous inonder.

## Limites connues

- Cours Yahoo Finance : source non officielle, environ 15 min de délai sur certaines places européennes.
- Dates de résultats : marquées « estimée » tant que la société ne l'a pas confirmée.
- Google News : titres et liens seulement, pas les articles des sites payants.
- GitHub Actions peut retarder une tâche de quelques minutes ; pour 1-2 min, utiliser `loop`.
- Outlook rafraîchit un calendrier abonné toutes les quelques heures.

## Test hors ligne

`python tests/test_offline.py` vérifie le classement, les alertes, le calendrier et le récap avec des données fictives.
