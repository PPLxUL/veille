"""Classement automatique des news par mots-clés (français et anglais).

Importance : 3 = critique (push immédiat), 2 = importante (push),
1 = info (récap du matin seulement). Les règles sont testées dans l'ordre,
la première qui correspond gagne. Ajoutez ou modifiez librement.
"""
import re

RULES = [
    # (catégorie, importance, motifs)
    ("ma", 3, [r"\bacqui(re|res|sition)", r"\bmerger\b", r"\btakeover\b", r"\btender offer\b",
               r"\bOPA\b", r"\bfusion\b", r"\brach[aè]t", r"\bcession\b", r"\bdivest"]),
    ("guidance", 3, [r"\bguidance\b", r"\boutlook\b", r"\bprofit warning\b", r"\bperspectives?\b",
                     r"\bobjectifs? (annuels|financiers|\d{4})", r"\b(raises|cuts|lowers|reaffirms) .*(forecast|outlook|target)",
                     r"\bavertissement sur résultats"]),
    ("resultats", 3, [r"\bearnings (beat|miss|top|tops|surpass|call|report|results|review|recap|highlights)", r"\b(beats?|miss(es)?|tops?) .*(estimates|expectations|consensus)",
                      r"\b(monthly|january|february|march|april|may|june|july|august|september|october|november|december) (revenue|sales)",
                      r"\bpublie (ses|son) (résultats|chiffre)", r"\b(bénéfice|perte) (net|nette|trimestriel)", r"\bEPS\b.*\b(beat|miss|estimate)",
                      r"\b(q[1-4]|h[12]|fy|full[- ]year|half[- ]year|quarter(ly)?|first|second|third|fourth)\b.*\b(results|earnings)\b",
                      r"\b(results|earnings) (for|of)\b", r"\bchiffre d'affaires\b", r"\brésultats? (annuels|semestriels|trimestriels|du)",
                      r"\b8-K\b.*\b2\.02\b", r"\breports? .*(revenue|sales|earnings)"]),
    ("dirigeants", 2, [r"\b(ceo|cfo|chairman|chief executive)\b.*\b(appoint|resign|step|named|depart)",
                       r"\b(appoints?|names?) .*\b(ceo|cfo)\b", r"\bdirecteur général\b", r"\bdémission\b", r"\bnomination\b"]),
    ("notation", 2, [r"\b(upgrade|downgrade)", r"\bprice target\b", r"\bobjectif de cours\b", r"\b(relève|abaisse) .*(recommandation|objectif)",
                     r"\b(moody'?s|s&p global ratings|fitch)\b"]),
    ("contrat", 2, [r"\b(wins?|awarded|secures?|signs?) .*\b(contract|order|deal|agreement)", r"\bcontrat\b", r"\bcommande\b",
                    r"\b(billion|milliard)", r"\bpartnership\b", r"\bpartenariat\b"]),
    ("capital", 2, [r"\bbuyback\b", r"\bshare repurchase\b", r"\brachat d'actions\b", r"\bcapital increase\b",
                    r"\baugmentation de capital\b", r"\bplacement\b", r"\bdividend", r"\bdividende"]),
    ("restructuration", 2, [r"\blayoffs?\b", r"\bjob cuts?\b", r"\bcuts? \d+ jobs\b", r"\bsuppressions? de postes\b", r"\bplan social\b",
                            r"\brestructur", r"\bplant closure\b", r"\bfermeture d'usine\b"]),
    ("juridique", 2, [r"\blawsuit\b", r"\binvestigation\b", r"\bprobe\b", r"\bfine[ds]?\b", r"\bamende\b", r"\benquête\b", r"\brecall\b"]),
    ("evenement", 1, [r"\bcapital markets day\b", r"\binvestor day\b", r"\bconference call\b", r"\bwebcast\b",
                      r"\bassemblée générale\b", r"\bannual general meeting\b", r"\bAGM\b"]),
]

_COMPILED = [(cat, imp, [re.compile(p, re.I) for p in pats]) for cat, imp, pats in RULES]


def classify(title, source=""):
    """Renvoie (catégorie, importance)."""
    for cat, imp, pats in _COMPILED:
        if any(p.search(title) for p in pats):
            # Un article de presse sur des résultats est moins urgent que le communiqué officiel
            if source == "google_news" and imp == 3:
                imp = 2
            return cat, imp
    return "autre", 1


# Pages de cotation, produits dérivés, fiches automatiques : du bruit, jamais de l'info
NOISE = [re.compile(p, re.I) for p in [
    r"\b(EURONEXT|NASDAQ|NYSE|XETRA|LSE):[A-Z0-9]", r"\bcotation\b", r"\bturbo\b", r"\bwarrant", r"\bcertificat",
    r"\bcompte de résultat\b", r"\bbasic earnings per share\b", r"\b(stock|share) price (today|chart|history)\b",
    r"\bmarket data\b", r"\bETF\b",
]]


def mentions_company(title, aliases):
    """Filtre les faux positifs de Google News : le titre doit citer la société et ne pas être du bruit."""
    t = title.lower()
    if any(p.search(title) for p in NOISE):
        return False
    return any(a.lower() in t for a in aliases)
