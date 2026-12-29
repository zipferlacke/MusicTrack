# MusicTrack 2.2.0

Das Mischpult kann mehr, das Feedback zeigt jeden Takt, und die Klänge sind deutlich lauter.

## Neuerungen

### Zwei Stimmen in einer Zeile verwalten

Stehen zwei Stimmen in einer Notenzeile, übst, zeigst und hörst du jede für sich. Ist unklar, ob es zwei sind, fragt MusicTrack jetzt auch beim ersten Öffnen eines Stücks.

Ändern kannst du das im Mischpult unter „Stimmen in einer Zeile verwalten“. Dort siehst du die obere Stimme in Rot-Orange und die untere in Blau.

![Zwei Stimmen in einer Zeile verwalten](stimmen.webp)

### Noten aus Freigabe-Links holen

Hat dir jemand den Link zu einem Ordner geschickt, holst du die Noten direkt daraus. Das geht mit Nextcloud, Google Drive, HiDrive (Strato, IONOS) und OneDrive, ohne Konto.

Wähl unter „Cloud“ den Anbieter „Freigabe-Link“ und füg den Link ein. Ist die Freigabe bei Nextcloud oder HiDrive mit einem Passwort geschützt, trägst du es darunter ein.

![Noten aus Freigabe-Links holen](freigabe.webp)

### Ordner aus der Cloud immer dabei

Halte einzelne Ordner oder die ganze Cloud immer auf deinem Gerät. Neue Noten kommen von selbst dazu, und du kannst sie auch ohne Netz spielen.

Die Cloud zeigt dafür jetzt alle Ordner auf einen Blick. „online“ heißt, dass ein Stück noch nicht auf dem Gerät ist. Ändert jemand ein Stück, das du schon hast, holt MusicTrack die neue Fassung. Wird es in der Cloud gelöscht, bleibt es bei dir.

![Ordner aus der Cloud immer dabei](ordner.webp)

### Mischpult: üben, zeigen, hervorheben

Im Mischpult wählst du jetzt für jede Stimme auch, ob du sie übst und ob sie in den Noten steht.

„Übestimme hervorheben“ stellt deine Stimme auf 75 % und die anderen auf 35 %. Beide Werte änderst du in den Einstellungen auf der Hauptseite.

![Mischpult: üben, zeigen, hervorheben](mischpult.webp)

### Modus direkt neben Start

Tippe unten auf „Alles“ und wähl, wie du spielst: „Im Rhythmus“, „Eigenes Tempo“, „Anhören“ oder „Auftritt“.

Bei „Anhören“ und „Auftritt“ wird nichts bewertet.

![Modus direkt neben Start](modus.webp)

### Feedback Takt für Takt

Nach dem Spielen zeigt der Balken unten für jeden Takt, wie gut er war. Tippe auf eine Stelle, um dorthin zu springen.

Mit „Nochmal“ startest du dasselbe gleich wieder.

![Feedback Takt für Takt](feedback.webp)

### In der Pause blättern

Drückst du auf Pause, kannst du blättern und mit einem Tipp auf eine Note wählen, wo es weitergeht.

Ein Doppeltipp blendet die Leiste oben ein oder aus.

### Ansicht direkt über den Noten wechseln

Über den Noten wechselst du mit einem Knopf zwischen „Automatisch“, „Papierseite“ und „Einzeilig“.

Bisher ging das nur in den Einstellungen des Stücks.

### Noten mit zwei Fingern vergrößern

Zieh zwei Finger auseinander, um die Noten zu vergrößern, jetzt auch auf der Papierseite.

Beim Spielen siehst du dort immer die ganze Seite. Größe und Tempo kannst du außerdem als Zahl eintippen.

![Noten mit zwei Fingern vergrößern](papier.webp)

## Behobene Fehler

- **Fix 1:** Die Klänge waren auch bei voller Lautstärke leise und je Ton verschieden laut. Jetzt sind sie deutlich lauter und gleichmäßiger.
- **Fix 2:** Auf der Papierseite waren die Noten bei manchen Stücken nur ein schmaler Streifen in der Mitte.
- **Fix 3:** In der dunklen Darstellung war der aktuelle Takt kaum zu erkennen.
- **Fix 4:** Liedtext lief ineinander.
- **Fix 5:** Gesangsstimmen wie Sopran und Alt klangen nach Klavier. Jetzt klingen sie nach Gesang.
- **Fix 6:** In der installierten App war der Knopf für das Vollbild zu sehen, obwohl er dort nichts nützt. Jetzt gibt es ihn nur noch im Browser.
- **Fix 7:** Auf iPhone und iPad war der oberste Rand der App verschwommen. Jetzt ist oben mehr Abstand.
- **Fix 8:** Am Rechner blätterten zwei Finger auf dem Trackpad oft nicht um. Jetzt geht es in jeder Ansicht, hoch und runter wie zur Seite.
- **Fix 9:** Ein Tipp auf „BPM“ oder „%“ öffnet jetzt auch die Vorschläge. Am Handy kommt die Tastatur erst, wenn du selbst etwas eintippen willst.
- **Fix 10:** Akkorde beim Bass wurden für zwei Stimmen gehalten. Von selbst geteilt wird jetzt nur noch, was klar zwei Stimmen sind. Einstellen kannst du es weiterhin.
- **Fix 11:** Das Menü bei „Alles“ schließt sich jetzt auch, wenn du daneben tippst.
- **Fix 12:** „Noten hinzufügen“ öffnet gleich die Dateiauswahl. Danach siehst du übersichtlich, was dazukommt, und kannst weitere Dateien auswählen.
