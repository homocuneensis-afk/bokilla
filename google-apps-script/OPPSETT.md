# Koble Bokilla til Google-regnearket (2 minutter)

Alt du trenger for toveis synkronisering mellom **Bokilla** og Google-regnearket **Bokkatalog** er dette éngangsoppsettet:

### Steg 1: Lim inn skriptet
1. Åpne `Bokkatalog` i Google Sheets.
2. Gå til **Extensions → Apps Script** (*Utvidelser → Apps Script*).
3. Erstatt innholdet i `Code.gs` med hele innholdet fra [`Code.gs`](Code.gs), og trykk **Save** (`Ctrl+S`).

### Steg 2: Lag din private nøkkel (første gang)
1. Last inn `Bokkatalog`-fanen på nytt (`F5`).
2. Du ser en ny meny øverst: **Bokilla → Vis / Generer nøkkel**.
3. Klikk på den (første gang må du godkjenne at skriptet får lese/skrive i *ditt eget* regneark: *Advanced → Go to Bokilla*).
4. Kopier nøkkelen som vises.

### Steg 3: Publiser som Nettapp (Web App)
1. Tilbake i Apps Script: klikk **Deploy → New deployment**.
2. Velg type: **Web app**.
3. Sett:
   - **Execute as:** *Me*
   - **Who has access:** *Anyone* *(trygt — ingen får tilgang uten din private 40-tegns nøkkel)*
4. Klikk **Deploy** og kopier **Web app URL-en** (slutter på `/exec`).

### Når `Code.gs` oppdateres senere (viktig!)
Ikke lag en ny utrulling (det gir ny URL og bryter eksisterende mobilkoblinger). Gjør i stedet:
1. Lim inn ny `Code.gs` og trykk **Save** (`Ctrl+S`).
2. Klikk **Deploy → Manage deployments**.
3. Klikk blyantikonet (**Edit**), velg **New version** under *Version*, og klikk **Deploy**.

### Steg 4: Koble til Bokilla på PC og mobil
1. Åpne **Bokilla** → **Innstillinger (⚙)**.
2. Lim inn **Nettapp-URL** og **Bokilla-nøkkel**, velg aktiv profil (**Moumi – Thomas** eller **Boubi – Emanuele**) og klikk **Lagre og synkroniser**.
3. For å koble til mobilen på 2 sekunder: åpne QR-koden under *Koble til mobil* i Innstillinger og skann den med mobilkameraet.
   - **Tips for installasjon på Android:** Pass på å åpne siden i en **vanlig Chrome-fane** (ikke Inkognito, og ikke inne i QR-skannerens forhåndsvisningsvindu) — Chrome blokkerer app-installasjon i Inkognito.

> **Tips:** Hvis du noen gang vil bytte nøkkel, velger du **Bokilla → Roter nøkkel** i Google Sheets. Du kan også redigere celler, krysse av `Lest (avkryss)` / `Lest (Boubi)`, sortere og legge til nye rader direkte i Google Sheets akkurat som før — Bokilla synkroniserer og bevarer alle endringer automatisk.
