# Bokilla — Boksalong & Lesekompass

En rask, installerbar web-app (PWA) for PC og mobil som er dynamisk koblet toveis til Google-regnearket **Bokkatalog**, uten at du mister muligheten til å redigere regnearket manuelt når som helst.

## Funksjoner
- **Salongen:** *Leser nå* (minimalistisk ett-klikks `Start lesing` → `Ferdiglest`), *Lesebordet*, **Oppdagelser** (innsiktskort koblet direkte til uleste bøker i hyllene dine), og interaktiv *«Hva frister i kveld?»*-trekker.
- **Innsikt & Ekspedisjon:** Interaktive **Chart.js**-grafer (lesetakt per år/måned, forfatterkjønn eiet vs. lest og per årstid, utgivelsestiår, boklengde vs. lesetid), redaksjonelt landskart, **Oversettelsesbroen**, **Stemning × Tempo**-matrise, interaktivt **17-hyllers utforskningskart**, årsmål og **3×3 Hylle-bingo**.
- **Biblioteket:** Omslagsgalleri (med skreddersydde typografiske stoffbind-omslag som fallback), hyllevisning og tabell. Øyeblikkelig søk i både **Utgavetittel** og **Originaltittel**, pluss egne faner for *Utlånt*, *Lånt / Digitalt* og *Ønskeliste*.
- **Registrer & Oppryddingskø:** Mobil kamera-strekkodeskanner + parallelt oppslag i **Nasjonalbiblioteket (`api.nb.no`)**, **Open Library**, **Google Books** og **Wikidata**, duplikatvarsling, og oppryddingskø for bibliotekeksemplarer og manglende detaljer.
- **Tåler manuell redigering i Google Sheets:** Alle oppdateringer sendes som feltnivå-delta (`patchBook`) oppslått via `Nr.` under `LockService`. Manuelle endringer, sortering, avkryssing og nye rader uten `Nr.` håndteres trygt uten at data overskrives.

## Kom i gang
1. **Lokal forhåndsvisning på PC:**
   ```powershell
   python -m http.server 8765
   ```
   Åpne `http://localhost:8765`.
2. **Koble til Google Sheets (toveis synkronisering):**
   Følg 2-minuttersguiden i [`google-apps-script/OPPSETT.md`](google-apps-script/OPPSETT.md).
3. **Publiser gratis på mobil (GitHub Pages):**
   Push mappen til et GitHub-repo og aktiver GitHub Pages (`main` branch). `data/local-preview.json` er beskyttet i `.gitignore`, så **ingen private bokdata eller nøkler legges i Git**. Skann QR-koden fra Innstillinger på PC for å koble opp mobilen.

## Kjør automatiske tester
```powershell
node scripts/test_bokilla.mjs
```
