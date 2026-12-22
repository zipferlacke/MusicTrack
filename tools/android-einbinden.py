#!/usr/bin/env python3
"""Setzt die MusicTrack-Teile in das von Tauri erzeugte Android-Projekt ein.

`native/src-tauri/gen/android` ist Wegwerfware: Tauri erzeugt es neu, und es
steht nicht im Repository. Was MusicTrack darüber hinaus braucht, kommt hier
hinein – aufgerufen von `tauri-android MusicTrack` vor jedem Bauen:

  native/src-tauri/icons/android/ → app/src/main/res/ (App-Symbol; entsteht
                             mit `cargo tauri icon`, solange gen/ fehlt)
  minSdk                   → app/build.gradle.kts aus tauri.conf.json
                             (bundle.android.minSdkVersion; ein früher
                             erzeugtes Projekt hat 24)
  Name der Debug-Fassung   → app/src/debug/res/values/strings.xml:
                             „MusicTrack-Debug“, so ist sie neben der App aus
                             dem Play Store zu erkennen
  Upload-Signatur          → app/build.gradle.kts, wenn es die Schlüssel-
                             datei gibt (für `tauri-android MusicTrack release`)

Mikrofon, Kamera, Teilen und das Annehmen von Noten bringt das Plugin
(native/plugin/android) über sein eigenes Manifest mit – dafür ist hier nichts
nötig.

Mehrfach aufrufbar: alles wird nur einmal eingetragen.

Signatur: der Pfad in $ANDROID_SIGNING (setzt `tauri-android release`), sonst
die .properties in `.secrets/` oder `.secrets/android/`. `.secrets/` steht in
.gitignore – kommt also nicht ins Repository:

  storeFile=/home/…/wuefl_products/MusicTrack/.secrets/android/mtrack-upload.jks
  storePassword=…
  keyAlias=…
  keyPassword=…

Gibt es sie, signiert Gradle den Release-Build (AAB und APKs) selbst – ohne
jarsigner. Debug-Builds bleiben davon unberührt.
"""

import json
import os
import re
import shutil
import sys
from pathlib import Path

PROJEKT = Path(__file__).resolve().parent.parent
TAURI = PROJEKT / "native/src-tauri"
APP = TAURI / "gen/android/app"
ANFANG, ENDE = "// musictrack:signatur-anfang", "// musictrack:signatur-ende"
DEBUG_NAME = "MusicTrack-Debug"


def schluesseldatei() -> Path | None:
    """$ANDROID_SIGNING, sonst die (einzige) .properties in .secrets/ oder .secrets/android/."""
    if os.environ.get("ANDROID_SIGNING"):
        return Path(os.environ["ANDROID_SIGNING"])
    geheim = PROJEKT / ".secrets"
    kandidaten = sorted(geheim.glob("*.properties")) + sorted(geheim.glob("android/*.properties"))
    return kandidaten[0] if len(kandidaten) == 1 else None


def signatur(datei_props: Path | None) -> None:
    """Release-Signatur in app/build.gradle.kts eintragen (bzw. erneuern)."""
    datei = APP / "build.gradle.kts"
    text = datei.read_text(encoding="utf-8")
    # Alte Einträge weg – so bleibt das Skript beliebig oft aufrufbar
    text = re.sub(r"[ \t]*" + re.escape(ANFANG) + r".*?" + re.escape(ENDE) + r"\n?", "", text, flags=re.S)
    if not datei_props or not datei_props.is_file():
        datei.write_text(text, encoding="utf-8")
        return
    laden = (f"{ANFANG}\nval musictrackSigning = Properties().apply {{\n"
             f"    val f = file(\"{datei_props}\")\n    if (f.exists()) f.inputStream().use {{ load(it) }}\n}}\n{ENDE}\n")
    konfig = (f"    {ANFANG}\n    signingConfigs {{\n"
              "        if (musictrackSigning.getProperty(\"storeFile\") != null) create(\"upload\") {\n"
              "            storeFile = file(musictrackSigning.getProperty(\"storeFile\"))\n"
              "            storePassword = musictrackSigning.getProperty(\"storePassword\")\n"
              "            keyAlias = musictrackSigning.getProperty(\"keyAlias\")\n"
              "            keyPassword = musictrackSigning.getProperty(\"keyPassword\")\n"
              "        }\n    }\n"
              f"    {ENDE}\n")
    nutzen = (f"            {ANFANG}\n"
              "            signingConfigs.findByName(\"upload\")?.let { signingConfig = it }\n"
              f"            {ENDE}\n")
    if "android {\n" not in text or 'getByName("release") {\n' not in text:
        print("build.gradle.kts sieht anders aus als erwartet – Signatur nicht eingetragen.", file=sys.stderr)
        return
    # Properties braucht den Import (Tauri bringt ihn meist schon mit)
    if "import java.util.Properties" not in text:
        laden = "import java.util.Properties\n" + laden
    text = text.replace("android {\n", laden + "android {\n" + konfig, 1)
    text = text.replace('getByName("release") {\n', 'getByName("release") {\n' + nutzen, 1)
    datei.write_text(text, encoding="utf-8")


def debug_name() -> None:
    """Die Debug-Fassung heißt anders – Ressourcen unter src/debug gelten nur für sie."""
    ziel = APP / "src/debug/res/values"
    ziel.mkdir(parents=True, exist_ok=True)
    (ziel / "strings.xml").write_text(
        "<resources>\n"
        f'    <string name="app_name">"{DEBUG_NAME}"</string>\n'
        f'    <string name="main_activity_title">"{DEBUG_NAME}"</string>\n'
        "</resources>\n", encoding="utf-8")


def min_sdk() -> None:
    conf = json.loads((TAURI / "tauri.conf.json").read_text(encoding="utf-8"))
    wert = conf.get("bundle", {}).get("android", {}).get("minSdkVersion")
    if not wert:
        return
    datei = APP / "build.gradle.kts"
    text = datei.read_text(encoding="utf-8")
    neu = re.sub(r"minSdk = \d+", f"minSdk = {wert}", text, count=1)
    if neu != text:
        datei.write_text(neu, encoding="utf-8")


def main() -> int:
    if not APP.is_dir():
        print(f"{APP} fehlt – erst `cargo tauri android init`.", file=sys.stderr)
        return 1
    symbole = TAURI / "icons/android"
    if symbole.is_dir():
        shutil.copytree(symbole, APP / "src/main/res", dirs_exist_ok=True)
    debug_name()
    min_sdk()
    props = schluesseldatei()
    signatur(props)
    signiert = bool(props and props.is_file())
    print("==> MusicTrack-Teile eingesetzt (Symbol, minSdk, Debug-Name"
          + (f", Upload-Signatur aus {props.relative_to(PROJEKT) if props.is_relative_to(PROJEKT) else props})" if signiert else ")"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
