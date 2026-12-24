# Koble Bokilla til Google-regnearket (2 minutter)

Alt du trenger for toveis synkronisering mellom **Bokilla** og Google-regnearket **Bokkatalog** er denne éngangsoppsettet:

### Steg 1: Lim inn skriptet
1. Åpne `Bokkatalog` i Google Sheets.
2. Gå til **Utvidelser → Apps Script**.
3. Slett eventuelt innhold i `Code.gs`, lim inn hele innholdet fra [`Code.gs`](Code.gs), og trykk **Lagre** (`Ctrl+S`).

### Steg 2: Lag din private nøkkel
1. Last inn `Bokkatalog`-fanen på nytt i nettleseren (`F5`).
2. Du ser nå en ny meny øverst: **Bokilla → Vis / Generer nøkkel**.
3. Klikk på den (første gang må du godkjenne at skriptet får lese/skrive i *ditt eget* regneark: *Avansert → Gå til Bokilla*).
4. Kopier nøkkelen som vises.

### Steg 3: Publiser som Nettapp (Web App)
1. Tilbake i Apps Script: klikk **Rull ut → Ny utrulling** (øverst til høyre).
2. Klikk tannhjulet ved *Velg type* → **Nettapp**.
3. Sett:
   - **Kjør som:** *Meg*
   - **Hvem har tilgang:** *Alle* *(trygt — ingen får tilgang uten din private 40-tegns nøkkel)*
4. Klikk **Rull ut** og kopier **Nettapp-URL-en** (slutter på `/exec`).

### Steg 4: Koble til Bokilla på PC og mobil
1. Åpne **Bokilla** → **Innstillinger (⚙)**.
2. Lim inn **Nettapp-URL** og **Bokilla-nøkkel**, og klikk **Lagre og test**.
3. For å koble til mobilen på 2 sekunder: åpne QR-koden under *Koble til mobil* i Innstillinger og skann den med mobilkameraet!

> **Tips:** Hvis du noen gang vil bytte nøkkel, velger du **Bokilla → Roter nøkkel** i Google Sheets. Du kan også redigere celler, krysse av `Lest (avkryss)`, sortere og legge til nye rader direkte i Google Sheets akkurat som før — Bokilla synkroniserer og bevarer alle endringer automatisk.
