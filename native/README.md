# MusicTrack als native App

Eine dünne Hülle mit [Tauri](https://tauri.app). Sie zeigt immer `https://app.wuefl.de/musicTrack/`:

- **Updates:** Neue Webseite = neue App. Der Service Worker holt sie im Hintergrund, installiert werden muss nichts.
- **Offline:** Nach dem ersten Start mit Internet läuft alles aus dem Cache.
- Neu gebaut wird nur, wenn sich hier unter `native/` etwas ändert.

## Was die App mehr kann als der Browser
| Funktion | Windows / Linux | Android |
|---|---|---|
| Probe über Bluetooth eröffnen | ja | ja |
| Probe über Bluetooth beitreten | ja | ja |
| Cloud direkt lesen, ohne `api/webdav.php` | ja | ja |
| Stück teilen | speichert in Downloads | Teilen-Menü mit Quick Share |
| Geteilte Noten annehmen | – | ja |

Der Browser kann einer Bluetooth-Probe nur beitreten, und das nur mit Chrome oder Edge. Auf iPhone und iPad geht
Bluetooth im Browser nicht, dort hilft die Probe über das Internet.

## Aufbau
- `start/` Startseite, leitet auf die Webseite weiter
- `src-tauri/` Fenster und Mikrofon-Freigabe
- `plugin/` Bluetooth, Cloud und Teilen: Rust für den PC, Kotlin unter `plugin/android` für Android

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
