#!/bin/bash
# Doppelklick startet Mind-Tool (macOS). Fenster offen lassen, solange du arbeitest.
cd "$(dirname "$0")"
CHECK="import flask, markdown, pygments"
if [ -x .venv/bin/python ] && .venv/bin/python -c "import flask, markdown" 2>/dev/null; then
  PY=".venv/bin/python"
  "$PY" -c "$CHECK" 2>/dev/null || .venv/bin/pip install -q -r requirements.txt
else
  # Gerätelokale Umgebung – wird nicht über Synology Drive synchronisiert
  VENV="$HOME/.mindtool/venv"
  if [ ! -x "$VENV/bin/python" ]; then
    echo "Richte Python-Umgebung ein (einmalig) …"
    python3 -m venv "$VENV" || { echo "Python 3 nicht gefunden"; read; exit 1; }
  fi
  if ! "$VENV/bin/python" -c "$CHECK" 2>/dev/null; then
    "$VENV/bin/pip" install -q -r requirements.txt || { echo "Fehler bei der Einrichtung"; read; exit 1; }
  fi
  PY="$VENV/bin/python"
fi
exec "$PY" mindtool.py "$@"
