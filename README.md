# Mind-Tool

Eine schlanke Notiz- und Ideen-App mit Verknüpfungen, Tags und Volltextsuche. Alle Notizen sind **normale Markdown-Dateien** in einem frei wählbaren Ordner (standardmäßig `vault/`). Du kannst sie also jederzeit auch mit jedem anderen Markdown-Editor oder einem einfachen Texteditor öffnen.

## Starten

**Als App:** `Mind-Tool.app` (macOS) bzw. `Mind-Tool.exe` (Windows) öffnet die Notizen in einem eigenen Fenster, ganz ohne Python. Wie die App gebaut wird, steht unter [App bauen](#app-bauen-windows-und-macos). Ohne weitere Einstellung liegen die Notizen dann im Ordner `Dokumente/Mind-Tool`. Beim Schließen des Fensters werden offene Änderungen gespeichert und Sperren freigegeben.

**Aus dem Quellcode:**

- **macOS:** Doppelklick auf `Mind-Tool starten.command` (beim ersten Mal: Rechtsklick → Öffnen)
- **Windows:** Doppelklick auf `Mind-Tool starten.bat`
- **Manuell:** `python mindtool.py`

Der Browser öffnet sich mit `http://localhost:5055`. Das Terminalfenster bleibt offen, solange du arbeitest. Mit Strg+C beendest du die App.

Optionen:

```
python mindtool.py --vault ~/Pfad/zu/Notizen   # Ablageort fest vorgeben (überschreibt die Einstellungen)
python mindtool.py --port 6000                  # anderer Port
python mindtool.py --host 0.0.0.0               # im Heimnetz erreichbar machen (z. B. Tablet)
python mindtool.py --window                     # eigenes Fenster statt Browser (braucht: pip install pywebview)
```

## Funktionen

| Funktion | So geht's |
|---|---|
| Neue Notiz | `⌘/Strg+N` oder ＋ in der linken Leiste |
| Notiz schnell öffnen/anlegen | `⌘/Strg+O` |
| Lesen ↔ Bearbeiten | `⌘/Strg+E` oder Knopf „✎ Bearbeiten“ / „✓ Fertig“ oben rechts |
| Suche | `⌘/Strg+Shift+F`: Wörter, `"genaue Phrase"`, `#tag`, `path:ordner` frei kombinierbar |
| Tags | `#idee`, verschachtelt `#projekt/website`, oder im YAML-Kopf `tags: [a, b]`. Die Tag-Übersicht steht im Reiter **Tags** |
| Verknüpfungen | `[[Notizname]]` oder `[[Notizname\|Anzeigetext]]`. Ein Klick auf einen noch nicht existierenden Link legt die Notiz an |
| Rückverweise | rechte Leiste: welche Notizen auf die aktuelle verlinken |
| Aufgaben | `- [ ] offen` / `- [x] erledigt`, in der Leseansicht anklickbar |
| Tagesnotiz | Kalender-Symbol links: legt `Tagesnotizen/JJJJ-MM-TT.md` an |
| Umbenennen | Titel oben direkt ändern. Links in anderen Notizen werden automatisch angepasst |
| Verschieben | Notiz per Drag & Drop auf einen Ordner ziehen |
| Löschen | Rechtsklick → Löschen. Die Notiz landet im Papierkorb `.trash/` im Ablageort und ist nicht endgültig weg |
| Formatieren | Werkzeugleiste über der Notiz, außerdem `⌘/Strg+B` fett, `⌘/Strg+I` kursiv, `⌘/Strg+K` Notiz verlinken. Listen werden mit Enter fortgesetzt |

Gespeichert wird automatisch nach jeder Änderung.

## Werkzeugleiste

Über jeder Notiz steht eine Leiste mit diesen Werkzeugen (von links nach rechts):

| Gruppe | Werkzeuge |
|---|---|
| Text | Überschrift (mehrfach klicken: H1 → H2 → H3 → normal), **fett**, *kursiv*, ~~durchgestrichen~~ |
| Absätze | Aufzählung, nummerierte Liste, Aufgabenliste, Zitat. Erneutes Klicken nimmt die Formatierung wieder weg |
| Code & Struktur | Code im Text, **Codeblock** (mit Auswahl der Programmiersprache für farbige Hervorhebung), Tabelle, Trennlinie |
| Verknüpfen | Notiz verlinken `[[…]]`, Web-Link, **Datei verlinken** |
| Bilder | Bild aus Datei einfügen, **Screenshot aus der Zwischenablage** einfügen |

Ist die Notiz gerade im Lesemodus, wechselt ein Klick auf ein Werkzeug automatisch zum Bearbeiten. Alles, was die Leiste einfügt, lässt sich mit `⌘/Strg+Z` rückgängig machen.

### Screenshots und Bilder

- Screenshot in die Zwischenablage machen (macOS: `⌘ + ⇧ + ⌃ + 4`, Windows: `Windows + ⇧ + S`), dann in der Notiz `⌘/Strg+V` drücken oder auf das Screenshot-Symbol klicken.
- Bilder und andere Dateien lassen sich auch einfach aus dem Finder/Explorer in den Text ziehen.
- Alles landet im Ordner `Anhänge/` im Ablageort und wird mit einem normalen Markdown-Bildlink eingebunden, zum Beispiel `![Screenshot …](<Anhänge/Screenshot 2026-12-06 15-30-12.png>)`. So sehen auch andere Markdown-Programme die Bilder.
- Wird eine Notiz in einen anderen Ordner verschoben, passt Mind-Tool die Bildlinks automatisch an.

### Codeblöcke

Codeblock-Symbol anklicken, Sprache wählen, Code eingeben. In der Leseansicht wird der Code farbig hervorgehoben und hat oben rechts einen Knopf zum Kopieren. Hashtags im Code zählen nicht als Tags.

### Links zu Dateien

Das Büroklammer-Symbol öffnet „Datei verlinken“ mit drei Möglichkeiten:

1. **Datei hochladen:** Die Datei wird nach `Anhänge/` im Ablageort kopiert und ist so für das ganze Team erreichbar. Das ist die beste Wahl für Teams.
2. **Datei aus dem Ablageort:** vorhandene Dateien oder Notizen auswählen.
3. **Pfad oder Internetadresse:** zum Beispiel `https://…`, `/Volumes/Team/Angebot.pdf` oder `\\NAS\Team\Angebot.pdf`. Solche Links auf Dateien außerhalb des Ablageorts funktionieren nur an Rechnern, an denen derselbe Pfad existiert.

Ein Klick in der Leseansicht öffnet Bilder und PDFs im Browser. Andere Dateien (Word, Excel …) öffnen sich mit dem passenden Programm, sofern du am Rechner sitzt, auf dem Mind-Tool läuft. Programme und Skripte werden aus Sicherheitsgründen nie direkt gestartet, sondern nur im Finder/Explorer angezeigt.

## Einstellungen (⚙)

Das Zahnrad unten in der linken Leiste (oder ein Klick auf die Pfadangabe darunter) öffnet die Einstellungen:

- **Dein Name:** Diesen Namen sehen die anderen, während du eine Notiz bearbeitest. Ohne Angabe erscheint der Rechnername.
- **Automatisch freigeben:** Nach so vielen Minuten ohne Eingabe wird die Bearbeitung beendet und die Notiz für andere freigegeben (Standard: 10).
- **Ablageort:** der Ordner mit den Notizen, zum Beispiel ein Netzwerkordner wie `/Volumes/Team/Notizen` (macOS) oder `\\NAS\Team\Notizen` (Windows). Du kannst den Pfad eintippen, über „Durchsuchen …“ auswählen oder bei Bedarf neu anlegen lassen. Mind-Tool prüft vorher, ob du dort schreiben darfst.

Name und Freigabezeit gelten pro Browser. Den Ablageort speichert jeder Rechner für sich in `~/.mindtool/config.json`, weil Netzlaufwerke auf jedem Rechner anders eingebunden sein können. Ändern lässt er sich nur direkt am Rechner, auf dem Mind-Tool läuft, nicht über das Netzwerk.

Welcher Ablageort gilt, wird beim Start in dieser Reihenfolge bestimmt: Startparameter `--vault` → Umgebungsvariable `MINDTOOL_VAULT` → Einstellungen → Standardordner `vault/`. Ist der Ordner nicht erreichbar (zum Beispiel, weil das Netzlaufwerk nicht verbunden ist), zeigt die App einen Hinweis und öffnet die Einstellungen.

## Mehrere Geräte und Arbeit im Team

Alle Rechner, die denselben Ablageort nutzen, sehen dieselben Notizen. Mind-Tool sperrt dabei nie den ganzen Ordner, sondern immer nur **die eine Notiz, die gerade bearbeitet wird**:

- **Lesen** geht immer, für alle gleichzeitig. Ändert jemand die Notiz, erscheint die neue Fassung nach wenigen Sekunden von selbst.
- **Bearbeiten** („✎ Bearbeiten“) sperrt nur diese Datei. Die anderen sehen einen Hinweis mit Name und Uhrzeit, im Dateibaum steht ein ✎ neben der Notiz. Alle anderen Notizen bleiben frei.
- **„✓ Fertig“**, der Wechsel zu einer anderen Notiz oder das Schließen des Tabs geben die Sperre wieder frei. Ebenso eine längere Pause ohne Eingabe (siehe Einstellungen).
- **Übernehmen:** Ist jemand nicht mehr am Platz, kann ein anderer die Bearbeitung übernehmen. Ungespeicherte Änderungen der ersten Person gehen dabei nicht verloren: Sie landen als `Notiz (Konflikt Name Datum).md` neben dem Original.
- Stürzt ein Rechner ab, gilt seine Sperre nach 3 Minuten ohne Lebenszeichen als verwaist und wird ignoriert.

Die Sperren liegen als kleine Dateien in `.mindtool/locks/` im Ablageort, damit jeder Rechner sie sieht.

Für ein Team ist ein **gemeinsamer Netzwerkordner** (SMB-Freigabe auf der NAS) am zuverlässigsten, weil Sperren dort sofort für alle sichtbar sind. Bei einem über Synology Drive *synchronisierten* Ordner kommen Sperren erst mit der Sync-Verzögerung an. Für dich allein auf mehreren Geräten ist das kein Problem, im Team kann es in seltenen Fällen zu Überschneidungen kommen. Auch dann geht nichts verloren, weil Mind-Tool bei Konflikten nachfragt.

## App bauen (Windows und macOS)

Die Apps werden mit PyInstaller gebaut. Alles dafür liegt im Ordner `packaging/`.

| System | Befehl | Ergebnis in `dist/` |
|---|---|---|
| macOS | `./packaging/build_mac.sh` | `Mind-Tool.app` und `Mind-Tool-<Version>-macOS.dmg` |
| Windows | `powershell -ExecutionPolicy Bypass -File packaging\build_windows.ps1 -OwnBootloader` | Ordner `Mind-Tool\`, ZIP und – mit [Inno Setup](https://jrsoftware.org/isinfo.php) – `Mind-Tool-<Version>-Setup.exe` |

Gebaut wird immer für das System, auf dem das Skript läuft. Ohne eigenen Windows-Rechner baut GitHub beide Versionen: unter **Actions → Apps bauen → Run workflow**, oder automatisch bei einem Versions-Tag (`git tag v1.0.0 && git push --tags`), dann zusätzlich als Release. Die Mac-Version entsteht dort einmal für Apple Silicon und einmal für Intel.

### Fehlalarme von Virenscannern vermeiden

Mit Python gebaute Programme werden von Virenscannern gelegentlich fälschlich gemeldet, weil Schadsoftware dieselben Werkzeuge verwendet. Der Bau ist deshalb so eingestellt:

- **Ordner statt Einzeldatei** (`onedir`): Die App entpackt sich beim Start nicht in einen temporären Ordner. Genau dieses Verhalten stufen Scanner oft als verdächtig ein.
- **Kein UPX-Packer:** Komprimierte Programme gelten als auffällig.
- **Eigener Startteil** (`-OwnBootloader`, Windows): Der Startteil von PyInstaller wird selbst übersetzt, statt den vorgefertigten zu nutzen, der bit-gleich auch in Schadsoftware steckt. Lokal braucht das die „Visual Studio Build Tools“ mit C++; auf GitHub ist alles vorhanden.
- **Vollständige Versionsangaben** (Hersteller, Produktname, Version) und ein eigenes Symbol.

**Ganz verhindern lässt sich ein Fehlalarm nur durch eine Signatur:**

- **Windows:** Code-Signing-Zertifikat (z. B. „Azure Trusted Signing“ oder ein OV-Zertifikat einer Zertifizierungsstelle). Lokal über `WIN_CERT_THUMBPRINT` bzw. `WIN_CERT_PFX` + `WIN_CERT_PASSWORD`, auf GitHub über die Secrets `WIN_CERT_PFX_BASE64` und `WIN_CERT_PASSWORD`. Ohne Signatur zeigt Windows SmartScreen beim ersten Start „Der Computer wurde durch Windows geschützt“ → **Weitere Informationen → Trotzdem ausführen**.
- **macOS:** „Developer ID“-Zertifikat aus dem Apple Developer Program, dazu Notarisierung (`MAC_SIGN_IDENTITY`, `MAC_NOTARY_PROFILE`; auf GitHub die Secrets, die oben in `.github/workflows/build.yml` stehen). Ohne Signatur beim ersten Öffnen: **Rechtsklick → Öffnen** bzw. unter macOS 15 **Systemeinstellungen → Datenschutz & Sicherheit → Dennoch öffnen**.
- Meldet ein Scanner die App trotzdem, kann sie beim Hersteller als Fehlalarm eingereicht werden (Microsoft: <https://www.microsoft.com/wdsi/filesubmission>).

Das Symbol wird mit `packaging/make_icon.py` erzeugt (braucht Pillow), die Versionsnummer steht in `mindtool.py` (`__version__`).

## Dateien

```
mindtool.py               Server (Python/Flask)
static/                   Oberfläche (HTML/CSS/JS, ohne Internet-Abhängigkeiten)
packaging/                Bau der Apps für Windows und macOS (PyInstaller)
vault/                    Standard-Ablageort deiner Notizen (.md)
<Ablageort>/.mindtool/    Sperrdateien
<Ablageort>/Anhänge/      Bilder, Screenshots und hochgeladene Dateien
<Ablageort>/.trash/       Papierkorb
~/.mindtool/config.json   Einstellungen dieses Rechners (Ablageort)
~/.mindtool/webview/      Daten des App-Fensters (z. B. Ansichtseinstellungen)
```
