#!/usr/bin/env python3
"""Enrich Bokkatalog xlsx rows with Utgavetittel, Originalspråk, Forfatterkjønn,
Opprinnelsesland, Sidetall, and verified Omslag-URL.

Uses only Python 3.10+ stdlib (urllib, json, re, concurrent.futures) + openpyxl.
All network calls are cached persistently in --cache for safe resumability.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import hashlib
import json
import os
import re
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

import openpyxl

USER_AGENT = "BokillaCatalogEnricher/1.0 (https://github.com/bokilla; local-library-app)"
SSL_CTX = ssl.create_default_context()

# Known small / blank placeholder MD5 hashes sometimes returned by Google Books
BAD_COVER_MD5 = {
    "24368b07b09fb7f5d5b1025614be1272",
    "6e7f2b5c8c89e4b1c5f0828b29d5e8d1",
    "d41d8cd98f00b204e9800998ecf8427e",
}

COUNTRY_MAP_NO = {
    "Norway": "Norge",
    "United Kingdom": "Storbritannia",
    "England": "Storbritannia",
    "Scotland": "Storbritannia",
    "Wales": "Storbritannia",
    "Northern Ireland": "Storbritannia",
    "United States": "USA",
    "United States of America": "USA",
    "Italy": "Italia",
    "Kingdom of Italy": "Italia",
    "France": "Frankrike",
    "Germany": "Tyskland",
    "West Germany": "Tyskland",
    "Weimar Republic": "Tyskland",
    "German Empire": "Tyskland",
    "East Germany": "Tyskland",
    "Austria": "Østerrike",
    "Austria-Hungary": "Østerrike",
    "Austro-Hungarian Empire": "Østerrike",
    "Austrian Empire": "Østerrike",
    "Switzerland": "Sveits",
    "Sweden": "Sverige",
    "Denmark": "Danmark",
    "Kingdom of Denmark": "Danmark",
    "Iceland": "Island",
    "Finland": "Finland",
    "Netherlands": "Nederland",
    "Kingdom of the Netherlands": "Nederland",
    "Belgium": "Belgia",
    "Spain": "Spania",
    "Portugal": "Portugal",
    "Ireland": "Irland",
    "Poland": "Polen",
    "Second Polish Republic": "Polen",
    "Poland-Lithuania": "Polen",
    "Russia": "Russland",
    "Russian Empire": "Russland",
    "Soviet Union": "Russland",
    "Ukraine": "Ukraina",
    "Czech Republic": "Tsjekkia",
    "Czechoslovakia": "Tsjekkia",
    "Bohemia": "Tsjekkia",
    "Hungary": "Ungarn",
    "Romania": "Romania",
    "Bulgaria": "Bulgaria",
    "Greece": "Hellas",
    "Turkey": "Tyrkia",
    "Ottoman Empire": "Tyrkia",
    "Iran": "Iran",
    "Israel": "Israel",
    "Egypt": "Egypt",
    "South Africa": "Sør-Afrika",
    "Nigeria": "Nigeria",
    "Kenya": "Kenya",
    "Algeria": "Algerie",
    "Morocco": "Marokko",
    "Japan": "Japan",
    "Empire of Japan": "Japan",
    "South Korea": "Sør-Korea",
    "Korea": "Sør-Korea",
    "China": "Kina",
    "People's Republic of China": "Kina",
    "Republic of China": "Taiwan",
    "Taiwan": "Taiwan",
    "India": "India",
    "British Raj": "India",
    "Vietnam": "Vietnam",
    "Australia": "Australia",
    "New Zealand": "New Zealand",
    "Canada": "Canada",
    "Mexico": "Mexico",
    "Brazil": "Brasil",
    "Argentina": "Argentina",
    "Chile": "Chile",
    "Colombia": "Colombia",
    "Peru": "Peru",
    "Uruguay": "Uruguay",
    "Cuba": "Cuba",
    "Puerto Rico": "Puerto Rico",
    "Jamaica": "Jamaica",
    "Trinidad and Tobago": "Trinidad og Tobago",
    "Slovenia": "Slovenia",
    "Croatia": "Kroatia",
    "Serbia": "Serbia",
    "Yugoslavia": "Jugoslavia",
    "Socialist Federal Republic of Yugoslavia": "Jugoslavia",
    "Bosnia and Herzegovina": "Bosnia-Hercegovina",
    "Estonia": "Estland",
    "Latvia": "Latvia",
    "Lithuania": "Litauen",
    "Lebanon": "Libanon",
    "Palestine": "Palestina",
    "Syria": "Syria",
    "Iraq": "Iraq",
    "Sri Lanka": "Sri Lanka",
    "Pakistan": "Pakistan",
    "Bangladesh": "Bangladesh",
    "Zimbabwe": "Zimbabwe",
    "Ghana": "Ghana",
    "Senegal": "Senegal",
    "Cameroon": "Kamerun",
    "Barbados": "Barbados",
    "Guyana": "Guyana",
    "Ancient Greece": "Hellas (antikken)",
    "Roman Empire": "Romerriket",
    "Ancient Rome": "Romerriket",
    "Tibet": "Tibet",
    "Faroe Islands": "Færøyene",
    "Luxembourg": "Luxembourg",
    "Slovakia": "Slovakia",
    "Belarus": "Belarus",
    "Georgia": "Georgia",
    "Armenia": "Armenia",
}

LANG_MAP_NO = {
    "English": "Engelsk",
    "Norwegian": "Norsk",
    "Norwegian Bokmål": "Norsk",
    "Norwegian Nynorsk": "Norsk",
    "Bokmål": "Norsk",
    "Nynorsk": "Norsk",
    "Danish": "Dansk",
    "Swedish": "Svensk",
    "Icelandic": "Islandsk",
    "Italian": "Italiensk",
    "French": "Fransk",
    "German": "Tysk",
    "Dutch": "Nederlandsk",
    "Spanish": "Spansk",
    "Portuguese": "Portugisisk",
    "Polish": "Polsk",
    "Russian": "Russisk",
    "Ukrainian": "Ukrainsk",
    "Czech": "Tsjekkisk",
    "Hungarian": "Ungarsk",
    "Romanian": "Rumensk",
    "Bulgarian": "Bulgarsk",
    "Greek": "Gresk",
    "Ancient Greek": "Gammelgresk",
    "Latin": "Latin",
    "Japanese": "Japansk",
    "Korean": "Koreansk",
    "Chinese": "Kinesisk",
    "Mandarin Chinese": "Kinesisk",
    "Hebrew": "Hebraisk",
    "Modern Hebrew": "Hebraisk",
    "Arabic": "Arabisk",
    "Persian": "Persisk",
    "Turkish": "Tyrkisk",
    "Finnish": "Finsk",
    "Estonian": "Estisk",
    "Slovenian": "Slovensk",
    "Croatian": "Kroatisk",
    "Serbian": "Serbisk",
    "Serbo-Croatian": "Serbokroatisk",
    "Catalan": "Katalansk",
    "Irish": "Irsk",
    "Welsh": "Walisisk",
    "Tibetan": "Tibetansk",
    "Sanskrit": "Sanskrit",
    "Vietnamese": "Vietnamesisk",
    "Hindi": "Hindi",
    "Bengali": "Bengali",
    "Afrikaans": "Afrikaans",
}

LANG_TO_WD_CODE = {
    "Engelsk": "en",
    "Norsk": "nb",
    "Italiensk": "it",
    "Fransk": "fr",
    "Tysk": "de",
    "Dansk": "da",
    "Svensk": "sv",
    "Nederlandsk": "nl",
    "Spansk": "es",
    "Portugisisk": "pt",
    "Polsk": "pl",
    "Russisk": "ru",
    "Japansk": "ja",
    "Koreansk": "ko",
}

COUNTRY_DEFAULT_LANG = {
    "Norge": "Norsk",
    "Sverige": "Svensk",
    "Danmark": "Dansk",
    "Island": "Islandsk",
    "Finland": "Finsk",
    "Storbritannia": "Engelsk",
    "USA": "Engelsk",
    "Irland": "Engelsk",
    "Australia": "Engelsk",
    "New Zealand": "Engelsk",
    "Canada": "Engelsk",
    "Sør-Afrika": "Engelsk",
    "Italia": "Italiensk",
    "Frankrike": "Fransk",
    "Tyskland": "Tysk",
    "Østerrike": "Tysk",
    "Sveits": "Tysk",
    "Nederland": "Nederlandsk",
    "Belgia": "Fransk",
    "Spania": "Spansk",
    "Portugal": "Portugisisk",
    "Polen": "Polsk",
    "Russland": "Russisk",
    "Ukraina": "Ukrainsk",
    "Tsjekkia": "Tsjekkisk",
    "Ungarn": "Ungarsk",
    "Romania": "Rumensk",
    "Japan": "Japansk",
    "Sør-Korea": "Koreansk",
    "Kina": "Kinesisk",
    "Iran": "Persisk",
    "Israel": "Hebraisk",
    "Slovenia": "Slovensk",
    "Kroatia": "Kroatisk",
    "Serbia": "Serbisk",
    "Argentina": "Spansk",
    "Chile": "Spansk",
    "Colombia": "Spansk",
    "Mexico": "Spansk",
    "Brasil": "Portugisisk",
    "Cuba": "Spansk",
    "Hellas": "Gresk",
    "Tyrkia": "Tyrkisk",
}

GENDER_QIDS = {
    "Q6581072": "Kvinne",      # female
    "Q1052281": "Kvinne",      # transgender female
    "Q6581097": "Mann",        # male
    "Q2449503": "Mann",        # transgender male
    "Q48270": "Ikke-binær",    # non-binary
    "Q1097630": "Ikke-binær",  # intersex
    "Q12964198": "Ikke-binær", # genderqueer
    "Q18116794": "Ikke-binær", # genderfluid
    "Q505371": "Ikke-binær",   # agender
}

# Explicit fixes for edge-case authors / pen names / disambiguations
AUTHOR_OVERRIDES = {
    "dalai lama (tenzin gyatso)": ("Mann", "Tibet", "Tibetansk"),
    "dalai lama": ("Mann", "Tibet", "Tibetansk"),
    "zerocalcare": ("Mann", "Italia", "Italiensk"),
    "uketsu": ("Mann", "Japan", "Japansk"),
    "jason (john arne sæterøy)": ("Mann", "Norge", "Norsk"),
    "qntm (sam hughes)": ("Mann", "Storbritannia", "Engelsk"),
    "sjón": ("Mann", "Island", "Islandsk"),
    "bell hooks": ("Kvinne", "USA", "Engelsk"),
    "m. john harrison": ("Mann", "Storbritannia", "Engelsk"),
    "arkady & boris strugatsky": ("Mann", "Russland", "Russisk"),
    "strugatsky": ("Mann", "Russland", "Russisk"),
    "h.r. giger": ("Mann", "Sveits", "Tysk"),
    "m.c. escher": ("Mann", "Nederland", "Nederlandsk"),
    "lonely planet": ("Flere / Antologi", "Australia", "Engelsk"),
    "philip k. dick": ("Mann", "USA", "Engelsk"),
    "j. m. coetzee": ("Mann", "Sør-Afrika", "Engelsk"),
    "j.m. coetzee": ("Mann", "Sør-Afrika", "Engelsk"),
    "w. g. sebald": ("Mann", "Tyskland", "Tysk"),
    "w.g. sebald": ("Mann", "Tyskland", "Tysk"),
    "t. s. eliot": ("Mann", "Storbritannia", "Engelsk"),
    "e. m. forster": ("Mann", "Storbritannia", "Engelsk"),
    "v. s. naipaul": ("Mann", "Trinidad og Tobago", "Engelsk"),
    "d. h. lawrence": ("Mann", "Storbritannia", "Engelsk"),
    "g. k. chesterton": ("Mann", "Storbritannia", "Engelsk"),
    "c. s. lewis": ("Mann", "Storbritannia", "Engelsk"),
    "h. p. lovecraft": ("Mann", "USA", "Engelsk"),
    "a. s. byatt": ("Kvinne", "Storbritannia", "Engelsk"),
    "k. o. knausgård": ("Mann", "Norge", "Norsk"),
    "han kang": ("Kvinne", "Sør-Korea", "Koreansk"),
    "junji ito": ("Mann", "Japan", "Japansk"),
    "olga tokarczuk": ("Kvinne", "Polen", "Polsk"),
    "donatella di pietrantonio": ("Kvinne", "Italia", "Italiensk"),
    "shuichi oshimi": ("Mann", "Japan", "Japansk"),
    "ocean vuong": ("Mann", "USA", "Engelsk"),
    "amalie skram": ("Kvinne", "Norge", "Norsk"),
    "virginia woolf": ("Kvinne", "Storbritannia", "Engelsk"),
    "daniel pennac": ("Mann", "Frankrike", "Fransk"),
    "andrev walden": ("Mann", "Sverige", "Svensk"),
    "michelle de kretser": ("Kvinne", "Australia", "Engelsk"),
    "yuval noah harari": ("Mann", "Israel", "Hebraisk"),
    "marija gimbutas": ("Kvinne", "Litauen", "Engelsk"),
    "susan sontag": ("Kvinne", "USA", "Engelsk"),
    "camille paglia": ("Kvinne", "USA", "Engelsk"),
    "harriet backer": ("Kvinne", "Norge", "Norsk"),
    "ben lerner": ("Mann", "USA", "Engelsk"),
    "samantha harvey": ("Kvinne", "Storbritannia", "Engelsk"),
    "herta müller": ("Kvinne", "Romania", "Tysk"),
    "slavoj žižek": ("Mann", "Slovenia", "Engelsk"),
    "jacqueline harpman": ("Kvinne", "Belgia", "Fransk"),
    "karen russell": ("Kvinne", "USA", "Engelsk"),
    "joy williams": ("Kvinne", "USA", "Engelsk"),
    "ingrid storholmen": ("Kvinne", "Norge", "Norsk"),
    "eli fossdal vaage": ("Kvinne", "Norge", "Norsk"),
    "louisa hall": ("Kvinne", "USA", "Engelsk"),
    "bruce pascoe": ("Mann", "Australia", "Engelsk"),
    "shoichi aoki": ("Mann", "Japan", "Japansk"),
    "karen homer": ("Kvinne", "Storbritannia", "Engelsk"),
    "emmanuelle dirix": ("Kvinne", "Belgia", "Engelsk"),
    "thomas marco blatt": ("Mann", "Norge", "Norsk"),
    "terje holtet larsen": ("Mann", "Norge", "Norsk"),
    "erling sandmo": ("Mann", "Norge", "Norsk"),
    "øystein ustvedt": ("Mann", "Norge", "Norsk"),
    "per dybvig": ("Mann", "Norge", "Norsk"),
    "robin scott wilson": ("Mann", "USA", "Engelsk"),
    "chris kraus": ("Kvinne", "USA", "Engelsk"),
    "hafiz": ("Mann", "Iran", "Persisk"),
    "kazuo ishiguro": ("Mann", "Storbritannia", "Engelsk"),
    "roald dahl": ("Mann", "Storbritannia", "Engelsk"),
    "julio cortázar": ("Mann", "Argentina", "Spansk"),
    "sigmund freud": ("Mann", "Østerrike", "Tysk"),
    "thomas mann": ("Mann", "Tyskland", "Tysk"),
    "stanisław lem": ("Mann", "Polen", "Polsk"),
    "tomasz jedrowski": ("Mann", "Storbritannia", "Engelsk"),
    "angelo tijssens": ("Mann", "Belgia", "Nederlandsk"),
    "alejandro jodorowsky": ("Mann", "Chile", "Spansk"),
    "mircea eliade": ("Mann", "Romania", "Fransk"),
    "marguerite yourcenar": ("Kvinne", "Frankrike", "Fransk"),
}

# Known non-Latin -> Edition title fallback for key catalog books
KNOWN_EDITION_TITLES = {
    "пикник на обочине": ("Roadside Picnic", "Russisk"),
    "ההיסטוריה של המחר": ("Homo Deus", "Hebraisk"),
    "prowadź swój pług przez kości umarłych": ("La plogen din pløye over de dødes knokler", "Polsk"),
    "hen na tatemono": ("Strange Buildings", "Japansk"),
    "hen na ie": ("Strange Houses", "Japansk"),
    "hen na e": ("Strange Pictures", "Japansk"),
    "伊藤潤二自選傑作集 (shiver)": ("Shiver", "Japansk"),
    "血の轍 (chi no wadachi) 2": ("Blood on the Tracks 2", "Japansk"),
    "شازده احتجاب (shazdeh ehtejab)": ("Prince Ehtejab", "Persisk"),
    "északról hegy, délről tó, nyugatról utak, keletről folyó": ("A Mountain to the North, a Lake to the South, Paths to the West, a River to the East", "Ungarsk"),
}

ANTHOLOGY_RE = re.compile(
    r"(\[redaksjon|antologi|diverse\b|lonely planet|\bm\.fl\.|flere forfattere|various\b)",
    re.IGNORECASE,
)

cache_lock = threading.Lock()


def load_cache(path: str) -> dict[str, Any]:
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as fp:
            return json.load(fp)
    return {"authors": {}, "books": {}, "covers": {}, "wd_labels": {}}


def save_cache(path: str, cache: dict[str, Any]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fp:
        json.dump(cache, fp, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def http_get_json(url: str, timeout: int = 12, retries: int = 2) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                return json.loads(resp.read().decode("utf-8", errors="replace"))
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(0.8 * (attempt + 1))
                continue
            return None
        except Exception:
            if attempt < retries:
                time.sleep(0.5 * (attempt + 1))
                continue
            return None
    return None


def verify_cover_url(url: str, cache: dict[str, Any]) -> str:
    if not url:
        return ""
    url = url.strip()
    if url.startswith("http://"):
        url = "https://" + url[len("http://"):]
    if not url.startswith("https://"):
        return ""
    if "covers.openlibrary.org" in url and "default=false" not in url:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}default=false"
    with cache_lock:
        if url in cache["covers"]:
            return cache["covers"][url]

    ok_url = ""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=8, context=SSL_CTX) as resp:
            status = getattr(resp, "status", 200)
            ctype = (resp.headers.get("Content-Type") or "").lower()
            data = resp.read(256 * 1024)
            if status == 200 and ctype.startswith("image/") and len(data) >= 3000:
                digest = hashlib.md5(data).hexdigest()
                if digest not in BAD_COVER_MD5:
                    ok_url = url
    except Exception:
        ok_url = ""

    with cache_lock:
        cache["covers"][url] = ok_url
    return ok_url


def clean_author_for_search(author: str, author_sorted: str) -> str:
    s = (author or author_sorted or "").strip()
    # Keep only before semicolon (often editors/translators after ;)
    s = s.split(";")[0].strip()
    # Strip parenthetical translator/editor notes
    s = re.sub(r"\([^)]*(overs\.|red\.|ed\.|trans\.|ill\.|komm\.|intro\.)[^)]*\)", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\((red|ed)\)", "", s, flags=re.IGNORECASE)
    # Strip trailing m.fl. / et al.
    s = re.sub(r"\b(m\.fl\.|et al\.|m\. fl\.)\b.*$", "", s, flags=re.IGNORECASE)
    # If comma-joined co-authors inside author (not "Last, First"), take first if clearly multiple
    if " & " in s:
        s = s.split(" & ")[0].strip()
    if " og " in s and len(s.split()) >= 4:
        s = s.split(" og ")[0].strip()
    # Handle "Last, First" if we fell back to author_sorted
    if not author and "," in s:
        parts = [p.strip() for p in s.split(",", 1)]
        if len(parts) == 2 and parts[1]:
            s = f"{parts[1]} {parts[0]}"
    # Strip residual parenthetical aliases
    s_clean = re.sub(r"\s*\([^)]*\)\s*", " ", s).strip()
    return s_clean or s


def is_anthology(author: str, author_sorted: str) -> bool:
    combined = f"{author} {author_sorted}".strip()
    if ANTHOLOGY_RE.search(combined):
        return True
    # Multiple authors separated by comma (excluding single "Last, First")
    first_part = (author or "").split(";")[0].strip()
    if first_part.count(",") >= 2:
        return True
    return False


def is_unknown_author(author: str, author_sorted: str) -> bool:
    low_a = (author or "").strip().lower()
    low_s = (author_sorted or "").strip().lower()
    return (
        not low_a and not low_s
        or low_a in ("ukjent", "[ukjent]", "[ukjent – sjekk hylle]")
        or low_s in ("ukjent", "[ukjent]", "[ukjent – sjekk hylle]")
    )


def detect_script_language(title: str) -> str | None:
    if not title:
        return None
    if re.search(r"[\u0400-\u04FF]", title):
        return "Russisk"
    if re.search(r"[\u0590-\u05FF]", title):
        return "Hebraisk"
    if re.search(r"[\u3040-\u30FF\u4E00-\u9FFF]", title):
        return "Japansk"
    if re.search(r"[\uAC00-\uD7AF]", title):
        return "Koreansk"
    if re.search(r"[\u0600-\u06FF]", title):
        return "Persisk"
    if re.search(r"[\u0370-\u03FF]", title):
        return "Gresk"
    return None


def detect_latin_language_hint(title: str) -> str | None:
    if not title:
        return None
    low = f" {title.lower()} "
    # Note: exclude 'ó' (also Spanish/Icelandic) and bare 'ä/ö' (also German) to prevent false positives
    if re.search(r"[łńśźżąćę]", title.lower()):
        return "Polsk"
    if re.search(r"[őű]", title.lower()):
        return "Ungarsk"
    if re.search(r"[ðþ]", title.lower()):
        return "Islandsk"
    if re.search(r"[æø]", title.lower()):
        return "Norsk"
    if any(w in low for w in (" il ", " lo ", " gli ", " della ", " dello ", " dei ", " nel ", " nella ", " degli ", " dall'", " dell'", " sull'")):
        return "Italiensk"
    if any(w in low for w in (" der ", " die ", " das ", " und ", " ein ", " eine ", " vom ", " zur ", " über ")):
        return "Tysk"
    if any(w in low for w in (" les ", " une ", " dans ", " pour ", " avec ", " sur ")):
        return "Fransk"
    if any(w in low for w in (" el ", " los ", " las ", " del ", " una ", " por ")):
        return "Spansk"
    return None


def fetch_wd_labels(qids: list[str], cache: dict[str, Any]) -> dict[str, str]:
    missing = [q for q in set(qids) if q and q not in cache["wd_labels"]]
    for i in range(0, len(missing), 50):
        chunk = missing[i:i + 50]
        url = (
            "https://www.wikidata.org/w/api.php?action=wbgetentities"
            f"&ids={'|'.join(chunk)}&props=labels&languages=en|nb&format=json"
        )
        data = http_get_json(url)
        if not data or "entities" not in data:
            continue
        with cache_lock:
            for qid, ent in data["entities"].items():
                labels = ent.get("labels", {})
                lbl = labels.get("en", {}).get("value") or labels.get("nb", {}).get("value") or ""
                cache["wd_labels"][qid] = lbl
    return cache["wd_labels"]


def lookup_author_qid(search_name: str) -> str | None:
    if not search_name or len(search_name) < 2:
        return None
    q = urllib.parse.quote(search_name)
    url = f"https://www.wikidata.org/w/api.php?action=wbsearchentities&search={q}&language=en&limit=5&type=item&format=json"
    data = http_get_json(url)
    if not data or not data.get("search"):
        return None
    # Prefer entities whose description hints at human/writer/author/artist/philosopher/poet/etc.
    good_words = (
        "author", "writer", "novelist", "poet", "philosopher", "artist", "painter",
        "historian", "journalist", "psychologist", "essayist", "playwright",
        "dramatist", "cartoonist", "illustrator", "critic", "scientist", "professor",
        "photographer", "director", "filmmaker", "architect", "economist", "scholar",
        "anthropologist", "sociologist", "archaeologist", "monk", "activist", "translator",
        "comics", "manga", "musician", "physicist", "biologist", "neuroscientist",
        "forfatter", "dikter", "kunstner", "maler", "filosof", "tegneserie",
    )
    bad_words = ("novel", "book", "film", "album", "song", "town", "city", "street", "magazine", "journal", "publisher", "company", "museum")
    best = None
    for item in data["search"]:
        desc = (item.get("description") or "").lower()
        if any(bw in desc for bw in bad_words) and not any(gw in desc for gw in good_words):
            continue
        if any(gw in desc for gw in good_words):
            return item["id"]
        if best is None:
            best = item["id"]
    return best


def lookup_authors_sparql_batch(items: list[tuple[str, str]]) -> dict[str, dict[str, str]]:
    """Query Wikidata SPARQL in batches of 35 exact English/Norwegian labels.
    Much faster and avoids wbsearchentities HTTP 429 rate limits.
    """
    out: dict[str, dict[str, str]] = {}
    name_to_keys: dict[str, list[str]] = {}
    for k, name in items:
        nm = name.strip()
        if not nm:
            continue
        name_to_keys.setdefault(nm, []).append(k)

    all_names = list(name_to_keys.keys())
    for i in range(0, len(all_names), 35):
        chunk = all_names[i:i + 35]
        vals = " ".join(f'{json.dumps(n, ensure_ascii=False)}@en {json.dumps(n, ensure_ascii=False)}@nb' for n in chunk)
        query = f"""SELECT ?label ?gender ?countryLabel ?langLabel ?occLabel WHERE {{
  VALUES ?label {{ {vals} }}
  ?item rdfs:label ?label ;
        wdt:P31 wd:Q5 .
  OPTIONAL {{ ?item wdt:P21 ?gender . }}
  OPTIONAL {{ ?item wdt:P27 ?country . }}
  OPTIONAL {{ ?item wdt:P103 ?lang . }}
  OPTIONAL {{ ?item wdt:P106 ?occ . }}
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
}}"""
        url = "https://query.wikidata.org/sparql?format=json&query=" + urllib.parse.quote(query)
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/sparql-results+json"})
        data = None
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=25, context=SSL_CTX) as resp:
                    data = json.loads(resp.read().decode("utf-8", errors="replace"))
                    break
            except Exception:
                time.sleep(1.5 * (attempt + 1))
        if not data:
            continue

        # Score candidate bindings per label, preferring writers/authors/artists/philosophers
        best_by_name: dict[str, tuple[int, dict[str, str]]] = {}
        writer_words = ("writer", "author", "novelist", "poet", "philosopher", "essayist", "playwright", "artist", "painter", "comics", "cartoonist", "historian", "psychologist", "journalist", "scientist", "critic", "translator", "dramatist", "forfatter", "filosof", "professor", "director", "photographer", "architect", "economist", "anthropologist")
        for b in data.get("results", {}).get("bindings", []):
            lbl = b.get("label", {}).get("value", "")
            g_uri = b.get("gender", {}).get("value", "")
            g_qid = g_uri.rsplit("/", 1)[-1] if g_uri else ""
            gender = GENDER_QIDS.get(g_qid, "Ukjent")
            c_en = b.get("countryLabel", {}).get("value", "")
            country = COUNTRY_MAP_NO.get(c_en, c_en) if c_en and not c_en.startswith("Q") else "Ukjent"
            l_en = b.get("langLabel", {}).get("value", "")
            lang = LANG_MAP_NO.get(l_en, "") if l_en and not l_en.startswith("Q") else ""
            if not lang and country in COUNTRY_DEFAULT_LANG:
                lang = COUNTRY_DEFAULT_LANG[country]
            occ = b.get("occLabel", {}).get("value", "").lower()

            score = 0
            if any(w in occ for w in writer_words):
                score += 10
            if gender != "Ukjent":
                score += 3
            if country != "Ukjent":
                score += 2
            if lang:
                score += 1

            prev = best_by_name.get(lbl)
            if prev is None or score > prev[0]:
                best_by_name[lbl] = (score, {"gender": gender, "country": country, "lang": lang})

        for lbl, (score, info) in best_by_name.items():
            if info["gender"] != "Ukjent" or info["country"] != "Ukjent":
                for k in name_to_keys.get(lbl, []):
                    out[k] = info
        time.sleep(0.5)
    return out


def enrich_authors(rows: list[dict[str, Any]], cache: dict[str, Any]) -> None:
    unique_keys: list[tuple[str, str, str]] = []
    seen = set()
    for r in rows:
        a = r["Forfatter / Redaktør"]
        s = r["Forfatter (Etternavn, Fornavn)"]
        key = (s or a).strip()
        if key not in seen:
            seen.add(key)
            unique_keys.append((key, a, s))

    print(f"[Authors] {len(unique_keys)} unique author keys to inspect")
    to_search: list[tuple[str, str]] = []

    for key, a, s in unique_keys:
        if key in cache["authors"]:
            continue
        if is_unknown_author(a, s):
            cache["authors"][key] = {"gender": "Ukjent", "country": "Ukjent", "lang": ""}
            continue
        if is_anthology(a, s):
            cache["authors"][key] = {"gender": "Flere / Antologi", "country": "", "lang": ""}
            continue
        cleaned = clean_author_for_search(a, s)
        low_clean = cleaned.lower()
        if low_clean in AUTHOR_OVERRIDES:
            g, c, l = AUTHOR_OVERRIDES[low_clean]
            cache["authors"][key] = {"gender": g, "country": c, "lang": l}
            continue
        low_raw = (a or "").lower()
        matched_ov = None
        for ov_k, ov_v in AUTHOR_OVERRIDES.items():
            if ov_k in low_raw:
                matched_ov = ov_v
                break
        if matched_ov:
            g, c, l = matched_ov
            cache["authors"][key] = {"gender": g, "country": c, "lang": l}
            continue
        to_search.append((key, cleaned))

    print(f"[Authors] Querying Wikidata SPARQL for {len(to_search)} authors...")
    sparql_hits = lookup_authors_sparql_batch(to_search)
    for k, info in sparql_hits.items():
        cache["authors"][k] = info
    remaining = [(k, name) for (k, name) in to_search if k not in sparql_hits]
    print(f"[Authors] SPARQL resolved {len(sparql_hits)}/{len(to_search)}; gentle API search for {len(remaining)} remaining...")

    qid_map: dict[str, str] = {}
    for idx, (k, name) in enumerate(remaining):
        qid = lookup_author_qid(name)
        if qid:
            qid_map[k] = qid
        else:
            cache["authors"][k] = {"gender": "Ukjent", "country": "Ukjent", "lang": ""}
        time.sleep(0.22)

    # Batch wbgetentities (50 QIDs per call)
    qids = list(set(qid_map.values()))
    entities: dict[str, Any] = {}
    for i in range(0, len(qids), 50):
        chunk = qids[i:i + 50]
        url = (
            "https://www.wikidata.org/w/api.php?action=wbgetentities"
            f"&ids={'|'.join(chunk)}&props=claims&format=json"
        )
        data = http_get_json(url)
        if data and "entities" in data:
            entities.update(data["entities"])

    # Collect referenced country/language QIDs
    ref_qids: list[str] = []
    for ent in entities.values():
        claims = ent.get("claims", {})
        for prop in ("P27", "P19", "P1412", "P103"):
            for st in claims.get(prop, [])[:2]:
                val = st.get("mainsnak", {}).get("datavalue", {}).get("value", {})
                if isinstance(val, dict) and "id" in val:
                    ref_qids.append(val["id"])

    labels = fetch_wd_labels(ref_qids, cache)

    def _first_claim_qid(claims: dict[str, Any], prop: str) -> str | None:
        arr = claims.get(prop, [])
        if not arr:
            return None
        # Prefer preferred rank or first non-deprecated
        for st in arr:
            if st.get("rank") == "preferred":
                v = st.get("mainsnak", {}).get("datavalue", {}).get("value", {})
                if isinstance(v, dict) and "id" in v:
                    return v["id"]
        for st in arr:
            if st.get("rank") != "deprecated":
                v = st.get("mainsnak", {}).get("datavalue", {}).get("value", {})
                if isinstance(v, dict) and "id" in v:
                    return v["id"]
        return None

    def _all_claim_qids(claims: dict[str, Any], prop: str) -> list[str]:
        out = []
        for st in claims.get(prop, []):
            if st.get("rank") == "deprecated":
                continue
            v = st.get("mainsnak", {}).get("datavalue", {}).get("value", {})
            if isinstance(v, dict) and "id" in v:
                out.append(v["id"])
        return out

    # Resolve P19 birthplaces -> country (P17) if P27 missing
    place_qids = []
    for k, qid in qid_map.items():
        ent = entities.get(qid, {})
        claims = ent.get("claims", {})
        if not _first_claim_qid(claims, "P27"):
            p19 = _first_claim_qid(claims, "P19")
            if p19:
                place_qids.append(p19)
    place_to_country: dict[str, str] = {}
    if place_qids:
        uniq_places = list(set(place_qids))
        for i in range(0, len(uniq_places), 50):
            chunk = uniq_places[i:i + 50]
            url = f"https://www.wikidata.org/w/api.php?action=wbgetentities&ids={'|'.join(chunk)}&props=claims&format=json"
            data = http_get_json(url)
            if data and "entities" in data:
                c_qids = []
                for pq, pe in data["entities"].items():
                    cq = _first_claim_qid(pe.get("claims", {}), "P17")
                    if cq:
                        place_to_country[pq] = cq
                        c_qids.append(cq)
                labels = fetch_wd_labels(c_qids, cache)

    for k, qid in qid_map.items():
        ent = entities.get(qid, {})
        claims = ent.get("claims", {})
        g_qid = _first_claim_qid(claims, "P21")
        gender = GENDER_QIDS.get(g_qid or "", "Ukjent")

        c_qid = _first_claim_qid(claims, "P27")
        if not c_qid:
            p19 = _first_claim_qid(claims, "P19")
            c_qid = place_to_country.get(p19 or "")
        c_en = labels.get(c_qid or "", "") if c_qid else ""
        country = COUNTRY_MAP_NO.get(c_en, c_en) if c_en else "Ukjent"

        # Prefer P6886 (languages of expression) -> P103 (native) -> P1412
        l_qids = _all_claim_qids(claims, "P103") or _all_claim_qids(claims, "P1412")
        lang = ""
        for lq in l_qids:
            len_name = labels.get(lq, "")
            if len_name in LANG_MAP_NO:
                lang = LANG_MAP_NO[len_name]
                break
        if not lang and country in COUNTRY_DEFAULT_LANG:
            lang = COUNTRY_DEFAULT_LANG[country]

        # If Wikidata matched a non-human (no P21 AND no P27), check if we can't trust it
        if gender == "Ukjent" and country == "Ukjent":
            cache["authors"][k] = {"gender": "Ukjent", "country": "Ukjent", "lang": ""}
        else:
            cache["authors"][k] = {"gender": gender, "country": country, "lang": lang}

    # Check NB.no fallback for remaining unknown Norwegian-looking authors
    def _nb_author_fallback(item: tuple[str, str, str]) -> tuple[str, dict[str, str] | None]:
        k, a, s = item
        if cache["authors"].get(k, {}).get("country") not in ("Ukjent", ""):
            return k, None
        if cache["authors"].get(k, {}).get("gender") == "Flere / Antologi":
            return k, None
        name = clean_author_for_search(a, s)
        if not name or "ukjent" in name.lower():
            return k, None
        # Only infer Norway from NB.no when the author name itself contains æ/ø/å (avoids tagging translated foreign authors as Norwegian)
        if not re.search(r"[æøåÆØÅ]", name):
            return k, None
        q = urllib.parse.quote(name)
        data = http_get_json(f"https://api.nb.no/catalog/v1/items?q={q}&filter=mediatype:b%C3%B8ker&size=2")
        if data and data.get("_embedded", {}).get("items"):
            it = data["_embedded"]["items"][0]
            creators = " ".join(str(c) for c in (it.get("metadata", {}).get("creators") or []))
            if name.split()[-1].lower() in creators.lower():
                langs = [
                    (l.get("code") or l.get("language") or "" if isinstance(l, dict) else str(l)).lower()
                    for l in (it.get("metadata", {}).get("languages") or [])
                ]
                if "nob" in langs or "nno" in langs:
                    return k, {"gender": cache["authors"].get(k, {}).get("gender", "Ukjent"), "country": "Norge", "lang": "Norsk"}
        return k, None

    still_unknown = [(k, a, s) for (k, a, s) in unique_keys if cache["authors"].get(k, {}).get("country") == "Ukjent"]
    # Also save partial cache right after Wikidata author resolution before NB fallback
    if still_unknown:
        print(f"[Authors] NB fallback for {min(len(still_unknown), 60)} remaining authors...")
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
            for k, upd in ex.map(_nb_author_fallback, still_unknown[:60]):
                if upd:
                    cache["authors"][k] = upd

    g_ok = sum(1 for v in cache["authors"].values() if v.get("gender") not in ("", "Ukjent"))
    c_ok = sum(1 for v in cache["authors"].values() if v.get("country") not in ("", "Ukjent"))
    print(f"[Authors] Resolved: gender={g_ok}/{len(unique_keys)}, country={c_ok}/{len(unique_keys)}")


def clean_isbn(val: Any) -> str:
    if val is None:
        return ""
    s = re.sub(r"[^0-9Xx]", "", str(val)).upper()
    if len(s) in (10, 13):
        return s
    return ""


def normalize_book_title_for_compare(t: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", "", (t or "").lower())).strip()


def lookup_book_metadata(row: dict[str, Any], author_info: dict[str, str], cache: dict[str, Any]) -> dict[str, Any]:
    nr = str(row["Nr."])
    orig_title = str(row["Originaltittel"] or "").strip()
    author_raw = str(row["Forfatter / Redaktør"] or "").strip()
    author_sorted = str(row["Forfatter (Etternavn, Fornavn)"] or "").strip()
    edition_lang = str(row["Språk (utgave)"] or "").strip()
    isbn = clean_isbn(row.get("ISBN"))

    cache_key = f"{nr}|{isbn}|{orig_title}|{edition_lang}"
    with cache_lock:
        if cache_key in cache["books"]:
            return cache["books"][cache_key]

    result = {
        "editionTitle": orig_title,
        "originalLanguage": "",
        "pages": None,
        "coverUrl": "",
    }

    # Skip placeholders
    if not orig_title or orig_title.lower() == "ukjent" or orig_title.startswith("["):
        with cache_lock:
            cache["books"][cache_key] = result
        return result

    # 1. Known explicit mappings for tricky non-Latin titles
    low_t = orig_title.lower()
    if low_t in KNOWN_EDITION_TITLES:
        ed_t, ol_lang = KNOWN_EDITION_TITLES[low_t]
        result["editionTitle"] = ed_t
        result["originalLanguage"] = ol_lang

    # 2. Original language baseline: prefer non-Latin script, then known author language, then strict title hint
    if not result["originalLanguage"]:
        scr = detect_script_language(orig_title)
        lat = detect_latin_language_hint(orig_title)
        a_lang = author_info.get("lang", "")
        if scr and "/" not in orig_title:
            result["originalLanguage"] = scr
        elif a_lang:
            result["originalLanguage"] = a_lang
        elif lat:
            result["originalLanguage"] = lat
        elif edition_lang and "/" not in edition_lang and edition_lang.lower() != "ukjent":
            result["originalLanguage"] = edition_lang

    search_author = clean_author_for_search(author_raw, author_sorted)
    if is_anthology(author_raw, author_sorted) or is_unknown_author(author_raw, author_sorted):
        search_author = ""

    # Reject mismatched English ISBNs (9780/9781 or leading 0/1 ISBN-10) on non-English editions
    if isbn and edition_lang and "engelsk" not in edition_lang.lower():
        if isbn.startswith(("9780", "9781")) or (len(isbn) == 10 and isbn[0] in ("0", "1")):
            isbn = ""

    def _titles_overlap(t1: str, t2: str) -> bool:
        w1 = {w for w in normalize_book_title_for_compare(t1).split() if len(w) >= 3 and w not in ("mfl", "utvalg")}
        w2 = {w for w in normalize_book_title_for_compare(t2).split() if len(w) >= 3 and w not in ("mfl", "utvalg")}
        if not w1 or not w2:
            return normalize_book_title_for_compare(t1) == normalize_book_title_for_compare(t2)
        return len(w1 & w2) >= max(1, min(len(w1), len(w2)))

    candidate_covers: list[str] = []
    pages_found: int | None = None
    edition_title_found: str | None = None

    # 3. Direct ISBN lookup (Open Library + Google Books + NB.no)
    if isbn:
        ol_url = f"https://openlibrary.org/api/books?bibkeys=ISBN:{isbn}&format=json&jscmd=data"
        ol_data = http_get_json(ol_url)
        if isinstance(ol_data, dict) and f"ISBN:{isbn}" in ol_data:
            b = ol_data[f"ISBN:{isbn}"]
            if b.get("number_of_pages"):
                pages_found = int(b["number_of_pages"])
            if b.get("title") and low_t not in KNOWN_EDITION_TITLES:
                # Only replace editionTitle when original is non-Latin or different language
                if detect_script_language(orig_title) or (
                    result["originalLanguage"] and edition_lang and result["originalLanguage"].lower() != edition_lang.lower()
                ):
                    edition_title_found = b["title"]
            cov = b.get("cover", {})
            if cov.get("large"):
                candidate_covers.append(cov["large"])
            elif cov.get("medium"):
                candidate_covers.append(cov["medium"])
        candidate_covers.append(f"https://covers.openlibrary.org/b/isbn/{isbn}-L.jpg?default=false")
        candidate_covers.append(f"https://covers.openlibrary.org/b/isbn/{isbn}-M.jpg?default=false")

        if not pages_found or not candidate_covers:
            gb = http_get_json(f"https://www.googleapis.com/books/v1/volumes?q=isbn:{isbn}&maxResults=2")
            if gb and gb.get("items"):
                vi = gb["items"][0].get("volumeInfo", {})
                if not pages_found and vi.get("pageCount"):
                    pages_found = int(vi["pageCount"])
                if not edition_title_found and vi.get("title") and detect_script_language(orig_title):
                    edition_title_found = vi["title"]
                img = vi.get("imageLinks", {})
                if img.get("thumbnail"):
                    candidate_covers.append(img["thumbnail"])

    # 4. Nasjonalbiblioteket (NB.no) ONLY for Norwegian editions (never pollute non-Norwegian editions!)
    nb_needed = "norsk" in edition_lang.lower()
    if nb_needed and search_author and not detect_script_language(orig_title):
        nb_q = urllib.parse.quote(f"{orig_title} {search_author}".strip())
        if isbn:
            nb_q = urllib.parse.quote(isbn)
        nb = http_get_json(f"https://api.nb.no/catalog/v1/items?q={nb_q}&filter=mediatype:b%C3%B8ker&size=3")
        if nb and nb.get("_embedded", {}).get("items"):
            for it in nb["_embedded"]["items"]:
                meta = it.get("metadata", {})
                creators = " ".join(str(c) for c in (meta.get("creators") or [])).lower()
                if search_author and search_author.split()[-1].lower() not in creators and not isbn:
                    continue
                langs = [
                    (l.get("code") or l.get("language") or "" if isinstance(l, dict) else str(l)).lower()
                    for l in (meta.get("languages") or [])
                ]
                if not ("nob" in langs or "nno" in langs):
                    continue
                nb_title = (meta.get("title") or "").split(" : ")[0].strip()
                # Require title match when original is already Norwegian (prevents matching offprints/other works)
                if result["originalLanguage"].lower() == "norsk" and nb_title and not _titles_overlap(orig_title, nb_title):
                    continue
                if not pages_found and meta.get("pageCount"):
                    try:
                        p = int(meta["pageCount"])
                        if 45 <= p <= 3000:
                            pages_found = p
                    except Exception:
                        pass
                if not pages_found:
                    continue
                if not edition_title_found and low_t not in KNOWN_EDITION_TITLES and result["originalLanguage"].lower() != "norsk":
                    if nb_title and len(nb_title) <= 100:
                        edition_title_found = nb_title
                thumb = it.get("_links", {}).get("thumbnail_custom", {}).get("href")
                if thumb:
                    thumb = thumb.replace("{width}", "320").replace("{height}", "480")
                    candidate_covers.append(thumb)
                break

    # 5. Open Library Search fallback for pages, cover, and translated edition title (with explicit fields & title match)
    if not pages_found or not candidate_covers:
        q_title = result["editionTitle"] if low_t in KNOWN_EDITION_TITLES else orig_title
        if detect_script_language(q_title):
            q_title = ""
        if q_title and search_author:
            qs = urllib.parse.urlencode({
                "title": q_title,
                "author": search_author,
                "limit": 4,
                "fields": "title,author_name,number_of_pages_median,cover_i,isbn",
            })
            ol_s = http_get_json(f"https://openlibrary.org/search.json?{qs}")
            if ol_s and ol_s.get("docs"):
                for doc in ol_s["docs"]:
                    if not _titles_overlap(q_title, doc.get("title") or ""):
                        continue
                    if not pages_found and doc.get("number_of_pages_median"):
                        try:
                            p = int(doc["number_of_pages_median"])
                            if 40 <= p <= 3000:
                                pages_found = p
                        except Exception:
                            pass
                    if doc.get("cover_i"):
                        candidate_covers.append(f"https://covers.openlibrary.org/b/id/{doc['cover_i']}-M.jpg?default=false")
                    if doc.get("isbn"):
                        for doc_isbn in doc["isbn"][:2]:
                            clean_d = clean_isbn(doc_isbn)
                            if clean_d:
                                candidate_covers.append(f"https://covers.openlibrary.org/b/isbn/{clean_d}-M.jpg?default=false")
                    break

    # 6. Google Books title+author fallback only if still missing pages or cover
    if (not pages_found or not candidate_covers) and not detect_script_language(result["editionTitle"]):
        qt = result["editionTitle"]
        qa = search_author
        q_str = f"intitle:{qt}" + (f"+inauthor:{qa.split()[-1]}" if qa else "")
        gb = http_get_json(f"https://www.googleapis.com/books/v1/volumes?q={urllib.parse.quote(q_str)}&maxResults=2")
        if gb and gb.get("items"):
            for it in gb["items"]:
                vi = it.get("volumeInfo", {})
                if not pages_found and vi.get("pageCount"):
                    try:
                        p = int(vi["pageCount"])
                        if 8 <= p <= 3000:
                            pages_found = p
                    except Exception:
                        pass
                img = vi.get("imageLinks", {})
                if img.get("thumbnail"):
                    candidate_covers.append(img["thumbnail"])
                if pages_found and img.get("thumbnail"):
                    break

    # Verify first working cover URL (deduplicated)
    seen_c = set()
    verified_cover = ""
    for c_url in candidate_covers:
        if not c_url or c_url in seen_c:
            continue
        seen_c.add(c_url)
        v = verify_cover_url(c_url, cache)
        if v:
            verified_cover = v
            break

    if edition_title_found and low_t not in KNOWN_EDITION_TITLES:
        result["editionTitle"] = edition_title_found
    if pages_found and 8 <= pages_found <= 3000:
        result["pages"] = pages_found
    result["coverUrl"] = verified_cover

    with cache_lock:
        cache["books"][cache_key] = result
    return result


def read_sheet_rows(xlsx_path: str) -> tuple[list[str], list[dict[str, Any]]]:
    wb = openpyxl.load_workbook(xlsx_path, data_only=True)
    ws = wb["Bokkatalog"]
    headers = [str(ws.cell(1, c).value or "").strip() for c in range(1, max(31, ws.max_column + 1))]
    rows: list[dict[str, Any]] = []
    for r in range(2, ws.max_row + 1):
        nr_val = ws.cell(r, 1).value
        title_val = ws.cell(r, 4).value
        if nr_val in (None, "") and title_val in (None, ""):
            continue
        obj: dict[str, Any] = {}
        for c, h in enumerate(headers, start=1):
            v = ws.cell(r, c).value
            if isinstance(v, datetime.datetime):
                obj[h] = v.strftime("%Y-%m-%d")
            elif isinstance(v, datetime.date):
                obj[h] = v.strftime("%Y-%m-%d")
            elif isinstance(v, float) and v.is_integer() and h in ("Nr.", "Utgivelsesår", "Antall ganger lest", "Sidetall"):
                obj[h] = int(v)
            elif v is None:
                obj[h] = ""
            else:
                obj[h] = v
        obj["_sheet_row"] = r
        rows.append(obj)
    return headers, rows


def main() -> None:
    parser = argparse.ArgumentParser(description="Enrich Bokkatalog spreadsheet rows.")
    parser.add_argument("--input", required=True, help="Path to bokkatalog_clean.xlsx")
    parser.add_argument("--cache", required=True, help="Path to persistent JSON cache")
    parser.add_argument("--batch-out", required=True, help="Path to write gsheets mutate batch JSON")
    parser.add_argument("--preview-out", required=True, help="Path to write local-preview.json")
    parser.add_argument("--live-csv", default="", help="Mandatory live exported CSV to verify/align row order by Nr. before generating batch writes")
    parser.add_argument("--limit", type=int, default=0, help="Optional row limit for quick test runs")
    args = parser.parse_args()

    cache = load_cache(args.cache)
    headers, rows = read_sheet_rows(args.input)
    if (headers[22].strip() if len(headers) > 22 else "") != "Utgavetittel":
        raise SystemExit(
            "ABORT: Kolonne W (indeks 22) i --input er ikke 'Utgavetittel'. "
            "Etter 1B er D og W byttet om; enrich_catalog.py ville overskrevet Originaltittel i kolonne W."
        )
    if args.live_csv:
        import csv as _csv
        with open(args.live_csv, "r", encoding="utf-8-sig") as lfp:
            _pre_live = list(_csv.reader(lfp))
        if not _pre_live:
            raise SystemExit(f"ABORT: --live-csv ({args.live_csv}) er tom.")
        _live_headers = [h.strip() for h in _pre_live[0]]
        if (_live_headers[22] if len(_live_headers) > 22 else "") != "Utgavetittel":
            raise SystemExit(
                "ABORT: Kolonne W (indeks 22) i --live-csv er ikke 'Utgavetittel'. "
                "Etter 1B er D og W byttet om."
            )
    if args.limit > 0:
        rows = rows[:args.limit]
    print(f"[Load] Read {len(rows)} rows from {args.input}")

    enrich_authors(rows, cache)
    save_cache(args.cache, cache)

    print(f"[Books] Enriching {len(rows)} books (concurrent)...")
    t0 = time.time()
    book_results: dict[int, dict[str, Any]] = {}

    def _enrich_one(row: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        akey = (str(row["Forfatter (Etternavn, Fornavn)"] or row["Forfatter / Redaktør"])).strip()
        ainfo = cache["authors"].get(akey, {"gender": "Ukjent", "country": "Ukjent", "lang": ""})
        binfo = lookup_book_metadata(row, ainfo, cache)
        return row["_sheet_row"], {
            "editionTitle": binfo["editionTitle"],
            "originalLanguage": binfo["originalLanguage"] or (row["Språk (utgave)"] if "/" not in str(row["Språk (utgave)"]) else ""),
            "gender": ainfo.get("gender") or "Ukjent",
            "country": ainfo.get("country") or "Ukjent",
            "pages": binfo["pages"] if binfo["pages"] else "",
            "coverUrl": binfo["coverUrl"] or "",
        }

    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        for sheet_row, res in ex.map(_enrich_one, rows):
            book_results[sheet_row] = res
            done += 1
            if done % 100 == 0:
                print(f"  ... {done}/{len(rows)} books ({time.time() - t0:.1f}s)")
                save_cache(args.cache, cache)

    save_cache(args.cache, cache)

    # Build batch payload W2:AB{last_row} and preview RawRow[]
    batch_data = []
    preview_books = []
    for row in rows:
        sr = row["_sheet_row"]
        res = book_results[sr]
        batch_data.append([
            res["editionTitle"],
            res["originalLanguage"],
            res["gender"],
            res["country"],
            res["pages"],
            res["coverUrl"],
        ])
        clean_row = {k: v for k, v in row.items() if k != "_sheet_row"}
        clean_row["Utgavetittel"] = res["editionTitle"]
        clean_row["Originalspråk"] = res["originalLanguage"]
        clean_row["Forfatterkjønn"] = res["gender"]
        clean_row["Opprinnelsesland"] = res["country"]
        clean_row["Sidetall"] = res["pages"]
        clean_row["Omslag-URL"] = res["coverUrl"]
        preview_books.append(clean_row)

    last_row = rows[-1]["_sheet_row"]
    if args.live_csv:
        import csv as _csv
        with open(args.live_csv, "r", encoding="utf-8-sig") as lfp:
            live_reader = list(_csv.reader(lfp))
        nr_idx = [h.strip() for h in live_reader[0]].index("Nr.")
        res_by_nr = {str(r["Nr."]).strip(): book_results[r["_sheet_row"]] for r in rows}
        aligned_batch = []
        for l_idx, l_row in enumerate(live_reader[1:], start=2):
            if not any(x.strip() for x in l_row):
                continue
            l_nr = l_row[nr_idx].strip()
            if l_nr not in res_by_nr:
                raise RuntimeError(f"Row alignment safety abort: live row {l_idx} has Nr.={l_nr} not found in input!")
            r_res = res_by_nr[l_nr]
            aligned_batch.append([
                r_res["editionTitle"], r_res["originalLanguage"], r_res["gender"],
                r_res["country"], r_res["pages"], r_res["coverUrl"],
            ])
        batch_data = aligned_batch
        last_row = len(batch_data) + 1
    os.makedirs(os.path.dirname(os.path.abspath(args.batch_out)), exist_ok=True)
    with open(args.batch_out, "w", encoding="utf-8") as fp:
        json.dump(
            [{"op": "write", "range": f"Bokkatalog!W2:AB{last_row}", "data": batch_data}],
            fp,
            ensure_ascii=False,
        )

    os.makedirs(os.path.dirname(os.path.abspath(args.preview_out)), exist_ok=True)
    server_time = datetime.datetime.now(datetime.timezone.utc).isoformat()
    with open(args.preview_out, "w", encoding="utf-8") as fp:
        json.dump({"books": preview_books, "serverTime": server_time}, fp, ensure_ascii=False)

    # Coverage report (excluding explicit Ukjent/placeholder rows for title/author denominator)
    valid_books = [
        b for b in preview_books
        if str(b.get("Originaltittel", "")).strip().lower() not in ("", "ukjent")
        and not str(b.get("Originaltittel", "")).startswith("[")
    ]
    denom = max(len(valid_books), 1)
    c_title = sum(1 for b in valid_books if b["Utgavetittel"])
    c_lang = sum(1 for b in valid_books if b["Originalspråk"] and b["Originalspråk"] != "Ukjent")
    c_gender = sum(1 for b in valid_books if b["Forfatterkjønn"] and b["Forfatterkjønn"] != "Ukjent")
    c_country = sum(1 for b in valid_books if b["Opprinnelsesland"] and b["Opprinnelsesland"] not in ("Ukjent", ""))
    c_pages = sum(1 for b in valid_books if b["Sidetall"] != "")
    c_cover = sum(1 for b in valid_books if b["Omslag-URL"] != "")

    print("\n=== ENRICHMENT COVERAGE (excl. explicit 'Ukjent' titles) ===")
    print(f"Denominator: {denom} / {len(preview_books)} rows")
    print(f"Utgavetittel:     {c_title}/{denom} ({c_title*100/denom:.1f}%)")
    print(f"Originalspråk:    {c_lang}/{denom} ({c_lang*100/denom:.1f}%)")
    print(f"Forfatterkjønn:   {c_gender}/{denom} ({c_gender*100/denom:.1f}%)")
    print(f"Opprinnelsesland: {c_country}/{denom} ({c_country*100/denom:.1f}%)")
    print(f"Sidetall:         {c_pages}/{denom} ({c_pages*100/denom:.1f}%)")
    print(f"Omslag-URL:       {c_cover}/{denom} ({c_cover*100/denom:.1f}%)")
    print(f"Elapsed: {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
