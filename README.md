# Bokilla — Boksalong & Lesekompass

En rask, installerbar web-app (PWA) for PC og mobil som er dynamisk koblet toveis til Google-regnearket **Bokkatalog**, uten at du mister muligheten til å redigere regnearket manuelt når som helst.

## Funksjoner (v3.4)
- **To leserprofiler på felles bokhylle (`Moumi` & `Boubi`):** Bytt sømløst mellom **Moumi – Thomas** og **Boubi – Emanuele**. Bokfakta, hylle, `Tags / Stemning` og utlån deles på samme rad i `Bokkatalog` (`A:AM`), mens lesestatus, datoer, stjernevurdering, lesenotat, lesebord og årsmål er personlige.
- **Hjem:** *Leser nå*, *Lesebordet*, **Ute på lån**, **Oppdagelser** (inkl. *Anbefalt hjemmefra* og rullerende 365-dagers leselager), *«Hva frister i kveld?»*, *Leseliste etter årstid, humør & tempo*, og **Lykkehjul**.
- **Statistikk:** Interaktive **Chart.js**-grafer (inkl. alle gjenlesinger via `readEvents` og riktig nyttårshåndtering), redaksjonelt landskart, **Oversettelser**, **Stemning og tempo**-matrise, hyllekart, årsmål, **3×3 Hylle-bingo** (med fallback til minst utforskede hylle), sammenleggbar **Leselogg per år**, og **Samlet**-visning for hele husstanden.
- **Bokhylla:** Omslagsgalleri, hyllevisning og tabell med søk i både **Utgavetittel** (kolonne `D`, hovedtittel etter 1B) og valgfri **Originaltittel** (kolonne `W`). Viser utgavespråk-merke når flere utgaver av samme verk finnes i hylla. Inneholder status-/partnerfiltre (*Leser nå / På pause*, *DNF*, *Lest av samboer*, *4–5 ★ fra samboer*, *Lest av begge*), sortering på samboerens vurdering, samt faner for *Utlånt*, *Gitt bort*, *Lånt / Digitalt* og *Ønskeliste*.
- **Gjenlesing & livssyklus:** Støtter gjenlesing både med og uten dato (teller riktig opp *Antall ganger lest*), og skiller tydelig mellom **Gitt bort** (beholder lesehistorikken) og **Slett permanent** (med historikkvarsel og Angre-knapp).
- **Legg til & rydd:** Mobil kamera-strekkodeskanner + oppslag i **Nasjonalbiblioteket (`api.nb.no`)**, **Open Library**, **Google Books** og **Wikidata**, duplikatvarsling og oppryddingskø.
- **TV-modus / Google Cast:** Storskjermvisning for visning på TV eller deling fra Chrome.
- **Tåler manuell redigering i Google Sheets:** Feltnivå-delta (`patchBook`) oppslått via `Nr.` under `LockService`, råverdi-basert konfliktsjekk, optimistisk offline-kø (inkl. *Ferdiglest* og *Angre*, maks 100 oppføringer), og versjonsjekk mot `Code.gs`.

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

## Tester
```powershell
npm test
npm run smoke
```
(Tilsvarende `node scripts/test_bokilla.mjs` og `node scripts/smoke_cdp.mjs`; støtter også `node scripts/smoke_cdp.mjs --offline`.)
