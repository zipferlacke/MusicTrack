# <img src="web/appdata/mTrack-512.png" height="28" vertical-align="middle"> MusicTrack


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
    <img src="web/appdata/screenshot-wide-1.png" alt="MusicTrack Screenshot 1">
    <img src="web/appdata/screenshot-wide-2.png" alt="MusicTrack Screenshot 2">
    <img src="web/appdata/screenshot-wide-3.png" alt="MusicTrack Screenshot 3">
    <img src="web/appdata/screenshot-wide-4.png" alt="MusicTrack Screenshot 4">
</div>

## Aufbau
- `web/`: die eigentliche App. `/musicTrack/` auf dem Server zeigt auf diesen Ordner.
- `native/`: nur die Hülle für PC und Android, sie lädt die Webseite.
- `tools/`: Prüfskripte und Vorlagen für die Werbebilder.

## Native App (PC und Android)
Unter `native/` liegt eine Hülle mit Tauri. Sie lädt immer die Webseite, ein Update der Webseite ist also auch ein
Update der App. Dazu kommen direkter Cloud-Zugriff und das Teilen-Menü. Mehr in [native/README.md](native/README.md).

## Takte und Seiten
Gezählt wird in Takten und Papierseiten, geblättert nach Bildschirm (`web/js/page_view.js`). Eine Seite kann also anderthalb
Tablet-Ansichten lang sein, liegt aber auf jedem Gerät an denselben Takten. Die Seiten kommen aus den Umbrüchen in der
Notendatei. Fehlen sie, teilt `web/js/paper_pages.js` die ganze Partitur auf A4 auf.

Der Zeiger steht immer auf einem ganzen Takt (`position` und `seek` in `web/js/music_engine.js`). Nach einer Pause geht es am
Anfang dieses Takts weiter, Stopp springt zum Anfang der Auswahl. In einer Session hält der Raum den Zeiger für alle.

## Gemeinsame Probe
Einer eröffnet, die anderen geben den Code ein oder scannen den QR-Code. Das geht in jedem aktuellen Browser, auch auf
iPhone und iPad. Im selben WLAN sprechen die Geräte über WebRTC direkt miteinander, sonst über `web/api/jam.php`.

Ganz ohne Internet reicht ein gemeinsames WLAN oder ein Hotspot. Die App merkt das beim Eröffnen selbst. Dann wird jedes Gerät einzeln gekoppelt: Einladung
scannen, Antwort zurückscannen. MusicTrack muss dafür vorher einmal mit Internet geöffnet worden sein.

Klappt die direkte Verbindung nicht, liegt es meist an der fehlenden Mikrofon-Freigabe (ohne sie verrät der Browser seine
Adresse im WLAN nicht), an der iOS-Einstellung „Lokales Netzwerk“ oder an einem Gäste-WLAN, das Geräte voneinander trennt.

Die Session läuft in der Notenansicht. Die Übersicht liegt währenddessen als Rahmen darüber (`web/js/jam/session.js`), sonst
würde der Seitenwechsel die Verbindung trennen. Eine Session endet nach einer Stunde ohne Aktion, ein Gerät ohne Verbindung
verlässt sie nach gut einer Minute.

## Server
`web/api/webdav.php` (Cloud lesen) und `web/api/jam.php` (Vermittlung für die gemeinsame Probe) brauchen PHP ab 8.1 mit `curl`.
Ohne PHP läuft alles andere weiter.

## wuefl-libs
Sie liegen unter `web/libs/wuefl-libs`, wie bei WMap als Verweis auf das Nachbarprojekt und nicht im Repository. Einmal
im Ordner von MusicTrack anlegen:

```sh
mkdir -p web/libs && ln -s ../../../wuefl-libs web/libs/wuefl-libs
```

Alle Pfade darauf sind relativ. Liegt auf dem Server nur der Inhalt von `web/`, ist es dort
`mkdir -p libs && ln -s ../../wuefl-libs libs/wuefl-libs`.

## Sprachen
Alle Texte stehen in `web/appdata/lang/<sprache>.json`, im Code `t("home.recent")`, im HTML `data-i18n` (`web/js/i18n.js`). Fehlt
etwas, gilt Deutsch. Neue Sprache: `de_DE.json` kopieren, übersetzen, in `languages.json` und `sw.js` eintragen.
`node tools/check-lang.mjs` findet fehlende Texte und Platzhalter.

## Neue Version

1. `web/news/<Version>/de.md` schreiben und in alle Sprachen übersetzen, Bilder in denselben Ordner. Erst die Neuerungen, das Wichtigste zuerst, dann die Fixes. Der erste Absatz unter jeder Überschrift steht auch in der App.
2. Nummer oben in `web/appdata/messages.json` eintragen, mit `"news":true`.
3. `node tools/version.mjs` trägt sie überall ein, erzeugt `short.json` und schreibt je Datei einen Prüfwert nach `web/appdata/sw-files.json`. Der Hashwert über alle steht auch in `web/sw.js` und bei der Version in `messages.json`. Vor jedem Hochladen ausführen, auch ohne neue Nummer. Geräte übernehmen eine Version nur, wenn alle Dateien dazu passen, sonst bleibt die bisherige. `git-release` prüft vorher, ob alles eingetragen ist.
4. `git-release` legt das Release auf GitHub sofort an, mit den App-Dateien des letzten. Hat sich `native/` geändert: `git-release --app` baut die Apps, das Release erscheint erst, wenn alle fertig sind.
5. Beim Hochladen müssen auch die `.md`-Dateien in `web/news/` mit auf den Server.
6. `node tools/check-live.mjs` vergleicht danach alle Dateien mit dem Server und nennt, was fehlt oder abgeschnitten ist.

## Konzert-Dateien (.mtrack)
Eine Textdatei mit Name, Reihenfolge und Kennung der Stücke, ohne die Noten selbst (`web/js/concert_file.js`). Die Kennung
wird aus den Tönen gebildet (`web/js/piece.js`): gleiche Noten, gleiche Kennung, egal wie das Stück heißt.

## Backup (.mtrackbackup)
In den Einstellungen lässt sich alles in eine Datei sichern und auf einem anderen Gerät einspielen (`web/js/backup.js`): Noten,
Ordner, Konzerte, Notizen, Punkte, Einstellungen und Cloud-Zugänge ohne Passwort. Die Datei ist JSON, mit gzip gepackt.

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