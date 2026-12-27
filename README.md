# Bokilla — Boksalong & Lesekompass

En rask, installerbar web-app (PWA) for PC og mobil som er dynamisk koblet toveis til Google-regnearket **Bokkatalog**, uten at du mister muligheten til å redigere regnearket manuelt når som helst.

## Funksjoner (v3)
- **To leserprofiler på felles bokhylle (`Moumi` & `Boubi`):** Bytt sømløst mellom **Moumi – Thomas** og **Boubi – Emanuele**. Bokfakta, hylle, `Tags / Stemning` og utlån deles på samme rad i `Bokkatalog` (`A:AM`), mens lesestatus, datoer, stjernevurdering, lesenotat, lesebord og årsmål er personlige.
- **Salongen:** *Leser nå*, *Lesebordet*, **Ute på lån** (viser hvem som lånte boka og hvor lenge), **Oppdagelser** (inkl. *Anbefalt hjemmefra*), *«Hva frister i kveld?»*, *Leseliste etter årstid, humør & tempo*, og **Lykkehjul**.
- **Innsikt & Ekspedisjon:** Interaktive **Chart.js**-grafer, redaksjonelt landskart, **Oversettelsesbroen**, **Stemning × Tempo**-matrise, hyllekart, årsmål, **3×3 Hylle-bingo**, og **Samlet**-visning for hele husstanden (også speilet i fanen `Oversikt` i Google Sheets).
- **Biblioteket:** Omslagsgalleri, hyllevisning og tabell med søk i både **Utgavetittel** og **Originaltittel**, partner-badges og faner for *Utlånt*, *Gitt bort*, *Lånt / Digitalt* og *Ønskeliste*.
- **Livssyklus (*Gitt bort* vs. *Slett*):** Skiller tydelig mellom **Gitt bort** (ute av bokhylla, men beholder all lesehistorikk i statistikken) og **Slett permanent** (med historikkvarsel og Angre-knapp).
- **Registrer & Oppryddingskø:** Mobil kamera-strekkodeskanner + oppslag i **Nasjonalbiblioteket (`api.nb.no`)**, **Open Library**, **Google Books** og **Wikidata**, duplikatvarsling og oppryddingskø.
- **Tåler manuell redigering i Google Sheets:** Feltnivå-delta (`patchBook`) oppslått via `Nr.` under `LockService`, med optimistisk offline-kø og versjonssjekk mot `Code.gs`.

## Kom i gang
1. **Lokal forhåndsvisning på PC:**
   ```powershell
   python -m http.server 8765
   ```
   Åpne `http://localhost:8765`.
2. **Koble til Google Sheets (toveis synkronisering):**
   Følg guiden i [`google-apps-script/OPPSETT.md`](google-apps-script/OPPSETT.md).
3. **Installer som app på mobil (Android Chrome):**
   Åpne `https://homocuneensis-afk.github.io/bokilla/` i en **vanlig Chrome-fane** (ikke Inkognito og ikke inne i QR-skannerens forhåndsvisningsvindu) og trykk **📲 Installer app** oppe i appen eller under **Innstillinger (⚙)**.

## Kjør automatiske tester
```powershell
node scripts/test_bokilla.mjs
```
