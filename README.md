# Mind-Tool

Eine schlanke Notiz- und Ideen-App mit Verknüpfungen, Tags und Volltextsuche. Alle Notizen sind **normale Markdown-Dateien** im Ordner `vault/`. Du kannst sie also jederzeit auch mit jedem anderen Markdown-Editor oder einem einfachen Texteditor öffnen.

## Starten

- **macOS:** Doppelklick auf `Mind-Tool starten.command` (beim ersten Mal: Rechtsklick → Öffnen)
- **Windows:** Doppelklick auf `Mind-Tool starten.bat`
- **Manuell:** `python mindtool.py`

Der Browser öffnet sich mit `http://localhost:5055`. Das Terminalfenster bleibt offen, solange du arbeitest. Mit Strg+C beendest du die App.

Optionen:

```
python mindtool.py --vault ~/Pfad/zu/Notizen   # anderer Notiz-Ordner (z. B. eine bestehende Markdown-Sammlung)
python mindtool.py --port 6000                  # anderer Port
python mindtool.py --host 0.0.0.0               # im Heimnetz erreichbar machen (z. B. Tablet)
```

## Funktionen

| Funktion | So geht's |
|---|---|
| Neue Notiz | `⌘/Strg+N` oder ＋ in der linken Leiste |
| Notiz schnell öffnen/anlegen | `⌘/Strg+O` |
| Lesen ↔ Bearbeiten | `⌘/Strg+E` |
| Suche | `⌘/Strg+Shift+F`: Wörter, `"genaue Phrase"`, `#tag`, `path:ordner` frei kombinierbar |
| Tags | `#idee`, verschachtelt `#projekt/website`, oder im YAML-Kopf `tags: [a, b]`. Die Tag-Übersicht steht im Reiter **Tags** |
| Verknüpfungen | `[[Notizname]]` oder `[[Notizname\|Anzeigetext]]`. Ein Klick auf einen noch nicht existierenden Link legt die Notiz an |
| Rückverweise | rechte Leiste: welche Notizen auf die aktuelle verlinken |
| Aufgaben | `- [ ] offen` / `- [x] erledigt`, in der Leseansicht anklickbar |
| Tagesnotiz | Kalender-Symbol links: legt `Tagesnotizen/JJJJ-MM-TT.md` an |
| Umbenennen | Titel oben direkt ändern. Links in anderen Notizen werden automatisch angepasst |
| Verschieben | Notiz per Drag & Drop auf einen Ordner ziehen |
| Löschen | Rechtsklick → Löschen. Die Notiz landet in `vault/.trash/` und ist nicht endgültig weg |
| Formatieren | `⌘/Strg+B` fett, `⌘/Strg+I` kursiv, `⌘/Strg+K` Link. Listen werden mit Enter fortgesetzt |

Gespeichert wird automatisch nach jeder Änderung.

## Mehrere Geräte

Der Ordner liegt in Synology Drive und wird deshalb auf alle Geräte synchronisiert. Mind-Tool sorgt dafür, dass nicht auf zwei Geräten gleichzeitig geschrieben wird:

- Solange die App geöffnet ist, liegt im Vault die Sperrdatei `.mindtool/lock.json` mit dem Gerätenamen.
- Öffnest du Mind-Tool auf einem zweiten Gerät, erscheint ein Hinweis. Du kannst die Notizen dort **nur lesen** oder den Vault **übernehmen**. Das erste Gerät wechselt dann automatisch in den Nur-Lesen-Modus.
- Schließt du den Browser-Tab, wird die Sperre freigegeben. Nach einem Absturz gilt sie nach spätestens 5 Minuten als verwaist.
- Ändert sich eine Notiz von außen (Sync, anderes Programm), lädt Mind-Tool sie automatisch neu. Bei echten Überschneidungen fragt die App nach, welche Version gelten soll.

Tipp: Lass Synology Drive kurz fertig synchronisieren, bevor du auf einem anderen Gerät weiterarbeitest.

## Dateien

```
mindtool.py          Server (Python/Flask)
static/              Oberfläche (HTML/CSS/JS, ohne Internet-Abhängigkeiten)
vault/               deine Notizen (.md)
vault/.mindtool/     Sperrdatei
vault/.trash/        Papierkorb
```
