# MusicTrack als native App

Eine dünne Hülle mit [Tauri](https://tauri.app). Sie zeigt immer `https://app.wuefl.de/musicTrack/`:

- **Updates:** Neue Webseite = neue App. Der Service Worker holt sie im Hintergrund, installiert werden muss nichts.
- **Offline:** Nach dem ersten Start mit Internet läuft alles aus dem Cache.
- Neu gebaut wird nur, wenn sich hier unter `native/` etwas ändert.

## Was die App mehr kann als der Browser
| Funktion | Windows / macOS / Linux | Android |
|---|---|---|
| Cloud direkt lesen, ohne `api/webdav.php` | ja | ja |
| Stück teilen | speichert in Downloads | Teilen-Menü mit Quick Share |
| Geteilte Noten annehmen | – | ja |

Die gemeinsame Probe läuft in der App wie im Browser. Ausnahme ist Linux: WebKitGTK ist dort meist ohne WebRTC gebaut,
dann geht die Probe nur über das Internet. Für die direkte Verbindung im WLAN dort Chrome oder Firefox nehmen.

## macOS
Die `.dmg` läuft auf Apple-Chips und Intel, ab macOS 12 mit aktuellem Safari. Sie ist ohne Apple-Entwicklerkonto nur einfach
signiert. Beim ersten Öffnen blockiert macOS sie deshalb. Freigeben unter *Systemeinstellungen → Datenschutz & Sicherheit →
Dennoch öffnen*. Wer das nicht möchte, nimmt Safari: *Ablage → Zum Dock hinzufügen* (ab macOS 14).

## Aufbau
- `start/` Startseite, leitet auf die Webseite weiter
- `src-tauri/` Fenster und Freigabe von Mikrofon und Kamera
- `plugin/` Cloud und Teilen: Rust für den PC, Kotlin unter `plugin/android` für Android

Nur die eigene Webseite darf das Plugin benutzen, siehe `src-tauri/capabilities/website.json`.

## Bauen
Am einfachsten über GitHub: *Actions → Native App → Run workflow*. Lokal unter Fedora:

```bash
sudo dnf install webkit2gtk4.1-devel librsvg2-devel dbus-devel
cd native
npm install
npm run tauri -- dev                       # ausprobieren
npm run tauri -- build --bundles rpm       # Paket bauen
```

Android braucht Android Studio mit NDK (`ANDROID_HOME`, `NDK_HOME`):

```bash
npm run tauri -- android init
npm run tauri -- icon src-tauri/icons/icon.png
npm run tauri -- android dev
```
