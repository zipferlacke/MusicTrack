# <img src="appdata/mTrack-512.png" height="28" vertical-align="middle"> MusicTrack


Eine Notenanzeige mit Live Bewertung für Musiker.\
**Lokal** und **sicher!** 

## Features
- **Noten-Anzeige:** Darstellung von Musikstücken (verovio).
- **Live-Bewertung:** Analyse und Bewertung der Mikrophonespur.
- **Interaktive Anpassung:**
  - Instrumente flexibel ein- und ausblenden.
  - Interne Noten-Transformation (z. B. Transponieren).
  - Text-Annotationen direkt über den Noten.
- **Optimiert für Tablets:** ausgelegt für Tablets

## Installation / Nutzung
Einfach [https://app.wuefl.de/musicTrack](https://app.wuefl.de/musicTrack) im Browser öffnen oder als WebApp (PWA) instalieren.
\
Oder die Android App [MusicTrack](https://play.google.com/store/apps/details?id=de.wuefl.app.musicTrack&pcampaignid=web_share)
<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 5px;">
    <img src="appdata/screenshot-wide-1.png" alt="MusicTrack Screenshot 1">
    <img src="appdata/screenshot-wide-2.png" alt="MusicTrack Screenshot 2">
    <img src="appdata/screenshot-wide-3.png" alt="MusicTrack Screenshot 3">
    <img src="appdata/screenshot-wide-4.png" alt="MusicTrack Screenshot 4">
</div>

## Native App (PC und Android)
Unter `native/` liegt eine Hülle mit Tauri. Sie lädt immer die Webseite, ein Update der Webseite ist also auch ein
Update der App. Dazu kommen direkter Cloud-Zugriff und das Teilen-Menü. Mehr in [native/README.md](native/README.md).

## Takte und Seiten
Gezählt wird in Takten und Papierseiten, geblättert nach Bildschirm (`js/page_view.js`). Eine Seite kann also anderthalb
Tablet-Ansichten lang sein, liegt aber auf jedem Gerät an denselben Takten. Die Seiten kommen aus den Umbrüchen in der
Notendatei. Fehlen sie, teilt `js/paper_pages.js` die ganze Partitur auf A4 auf.

Der Zeiger steht immer auf einem ganzen Takt (`position` und `seek` in `js/music_engine.js`). Nach einer Pause geht es am
Anfang dieses Takts weiter, Stopp springt zum Anfang der Auswahl. In einer Session hält der Raum den Zeiger für alle.

## Gemeinsame Probe
Einer eröffnet, die anderen geben den Code ein oder scannen den QR-Code. Das geht in jedem aktuellen Browser, auch auf
iPhone und iPad. Im selben WLAN sprechen die Geräte über WebRTC direkt miteinander, sonst über `api/jam.php`.

Ganz ohne Internet reicht ein gemeinsames WLAN oder ein Hotspot. Die App merkt das beim Eröffnen selbst. Dann wird jedes Gerät einzeln gekoppelt: Einladung
scannen, Antwort zurückscannen. MusicTrack muss dafür vorher einmal mit Internet geöffnet worden sein.

Klappt die direkte Verbindung nicht, liegt es meist an der fehlenden Mikrofon-Freigabe (ohne sie verrät der Browser seine
Adresse im WLAN nicht), an der iOS-Einstellung „Lokales Netzwerk“ oder an einem Gäste-WLAN, das Geräte voneinander trennt.

Die Session läuft in der Notenansicht. Die Übersicht liegt währenddessen als Rahmen darüber (`js/jam/session.js`), sonst
würde der Seitenwechsel die Verbindung trennen. Eine Session endet nach einer Stunde ohne Aktion, ein Gerät ohne Verbindung
verlässt sie nach gut einer Minute.

## Server
`api/webdav.php` (Cloud lesen) und `api/jam.php` (Vermittlung für die gemeinsame Probe) brauchen PHP ab 8.1 mit `curl`.
Ohne PHP läuft alles andere weiter.

## wuefl-libs
Sie liegen unter `libs/wuefl-libs`, wie bei WMap als Verweis auf das Nachbarprojekt und nicht im Repository. Einmal
anlegen, lokal und auf dem Server, im Ordner von MusicTrack:

```sh
mkdir -p libs && ln -s ../../wuefl-libs libs/wuefl-libs
```

Alle Pfade darauf sind relativ.

## Sprachen
Alle Texte stehen in `appdata/lang/<sprache>.json`, im Code `t("home.recent")`, im HTML `data-i18n` (`js/i18n.js`). Fehlt
etwas, gilt Deutsch. Neue Sprache: `de_DE.json` kopieren, übersetzen, in `languages.json` und `sw.js` eintragen.
`node tools/check-lang.mjs` findet fehlende Texte und Platzhalter.

## Technische Basis
Dieses Projekt basiert auf folgenden leistungsstarken Bibliotheken:
- [Verovio](https://www.verovio.org/): Für das High-End-Rendering der Musiknotation (MEI, MusicXML).
- [soundfont-player](https://github.com/danigb/soundfont-player/): Für die authentische Sound-Wiedergabe der Instrumente.
- [IndexedDB (idb)](https://github.com/jakearchibald/idb): Für die effiziente lokale Speicherung von Noten und Fortschritten direkt im Browser.
- [@progress/jszip-esm](https://github.com/telerik/jszip-esm/): Für das entpacken von .mxl Datein



## Entwicklung
- `main`: Aktuelle Entwicklung.
- `release`: Stabile Versionen.

---
Perfektioniere dein Spiel mit MusicTrack.