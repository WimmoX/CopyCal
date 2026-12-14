# CopyCal in de Chrome Web Store

Alles om CopyCal als **niet-vermeld** item (alleen via de link) te publiceren. Je vult de velden zelf in het
[Developer Dashboard](https://chrome.google.com/webstore/devconsole) in; de teksten hieronder kun je zo kopiëren.

## Bestanden

| Wat | Bestand | Eis van de store |
|---|---|---|
| Pakket | `dist/copycal-<versie>.zip` (maak met `./store/package.sh`) | zip met `manifest.json` in de root |
| Store-icoon | `store/images/store-icon-128.png` | 128×128 |
| Screenshots | `store/images/screenshot-1-bezig.png`, `-2-klaar.png`, `-3-instellingen.png` | 1280×800, 1–5 stuks |
| Kleine promotegel | `store/images/promo-klein-440x280.png` | 440×280, verplicht |
| Privacybeleid | `store/privacy.html`, online op https://wimmox.github.io/CopyCal/store/privacy.html | openbare URL |

Beelden opnieuw maken: `./store/src/render.sh` (headless Chrome, verzonnen afspraken, geen echte agenda-data).

## Vooraf (eenmalig)

1. Ontwikkelaarsaccount registreren in het dashboard: eenmalig **$5**, met een Google-account naar keuze.
2. Contact-e-mailadres verifiëren (verplicht voor publiceren).
3. Handelaarsverklaring (EU): **geen handelaar** (gratis, niet commercieel).
4. Privacybeleid staat via GitHub Pages online (zie hierboven).

## Tabblad Pakket

Upload de nieuwste `dist/copycal-<versie>.zip`.

## Tabblad Winkelvermelding (Store listing)

**Taal:** Nederlands

**Titel:** komt uit het manifest: `CopyCal`

**Samenvatting:** komt uit het manifest:
> Kopieert events in de huidige Google Calendar-weergave naar een andere agenda, via de gewone Calendar-interface.

**Categorie:** Productiviteit › Workflow en planning

**Beschrijving:**

```
CopyCal kopieert je werkafspraken naar een andere Google Agenda, bijvoorbeeld een eigen agenda die je met je gezin deelt of op je telefoon wilt zien, zonder dat je organisatie de agenda hoeft te delen.

Het werkt via de gewone Google Calendar-pagina in je browser: CopyCal klikt voor je door "Kopiëren naar", net als jij zou doen. Geen API-koppeling, geen inlog bij een derde partij.

Wat er meegaat
• Titel, tijd (of hele dag), locatie en beschrijving
• Herhalende afspraken als losse afspraken
• Taken, afwezigheid, focustijd en werklocaties (elk aan of uit te zetten)

Wat er nooit meegaat
• Deelnemers: er worden geen uitnodigingen verstuurd
• Vergaderlinks

Slim bijhouden
• Al gekopieerde afspraken worden herkend en overgeslagen
• Verplaatste of gewijzigde afspraken: de kopie wordt bijgewerkt, ook als het origineel buiten de huidige weergave is beland
• Verwijderde afspraken: de kopie krijgt "(verwijderd)" voor de titel, er wordt niets gewist
• Meerdere weken vooruit in één run, met voortgang en een tijdsinschatting in beeld
• Proefdraai om eerst te zien wat er zou gebeuren
• Esc stopt een run direct

Privacy
Alles gebeurt in je eigen browser. CopyCal stuurt niets naar de ontwikkelaar of andere servers, gebruikt geen analytics en laadt geen code van buitenaf.

Hoe te gebruiken
1. Open Google Calendar in de week- of dagweergave.
2. Klik op het CopyCal-icoon, kies bron- en doelagenda.
3. Start eerst een proefdraai, daarna de echte run.

Getest met de Nederlandstalige Google Calendar-interface.
```

**Afbeeldingen:** store-icoon, de drie screenshots (in volgorde 1, 2, 3) en de kleine promotegel. Grote promotegel (marquee) is optioneel: overslaan.

**Extra velden:**
- Homepage-URL: `https://github.com/WimmoX/CopyCal`
- Support-URL: `https://github.com/WimmoX/CopyCal/issues`
- Officiële URL: leeg laten

**Content voor volwassenen:** nee.

## Tabblad Privacypraktijken (Privacy practices)

**Eén doel (single purpose):**
```
Afspraken uit een Google Agenda kopiëren naar een andere Google Agenda van dezelfde gebruiker, via de Google Calendar-webinterface.
```

**Rechtvaardiging `storage`:**
```
Bewaart de instellingen van de gebruiker (bron- en doelagenda, uitsluitingen, opties), het log van de laatste run en een lokale index van gekopieerde afspraken om dubbele kopieën te voorkomen.
```

**Rechtvaardiging `scripting`:**
```
De pop-up zorgt dat het eigen content script (content.js, uit het pakket) geladen is in het actieve Google Calendar-tabblad, ook als dat tabblad al open stond voordat de extensie werd geïnstalleerd of bijgewerkt. Er wordt geen code van buitenaf uitgevoerd.
```

**Rechtvaardiging hostrechten (`https://calendar.google.com/*`):**
```
De extensie werkt uitsluitend op Google Calendar: ze leest de afspraken in beeld en bedient de gewone "Kopiëren naar"-functie om ze naar de doelagenda van de gebruiker te kopiëren.
```

**Code op afstand (remote code):** Nee, ik gebruik geen code op afstand.

**Gegevensgebruik, aanvinken:**
- ☑ Persoonlijk identificeerbare informatie (de bronagenda-ID is meestal een e-mailadres en wordt via Chrome-synchronisatie bewaard)
- ☑ Website-inhoud (afspraken op calendar.google.com)

**De drie verklaringen:** alle drie aanvinken (geen verkoop aan derden, geen gebruik buiten het doel, geen kredietbeoordeling).

**Privacybeleid-URL:** `https://wimmox.github.io/CopyCal/store/privacy.html`

## Tabblad Distributie

- **Betaling:** gratis
- **Zichtbaarheid:** **Niet vermeld** (Unlisted): alleen vindbaar via de directe link
- **Regio's:** alle regio's (of alleen Nederland)

Daarna **Indienen voor beoordeling**. Na goedkeuring staat de link als
`https://chromewebstore.google.com/detail/copycal/<id>` in het dashboard.

## Updates later

1. Versie in `manifest.json` ophogen (moet hoger zijn dan de gepubliceerde).
2. `./store/package.sh`
3. Dashboard › Pakket › nieuw pakket uploaden › opnieuw indienen.
