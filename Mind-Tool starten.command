#!/bin/bash
# Doppelklick startet Mind-Tool (macOS). Fenster offen lassen, solange du arbeitest.
cd "$(dirname "$0")"
PY=""
if .venv/bin/python -c "import flask, markdown" 2>/dev/null; then
  PY=".venv/bin/python"
else
  # Gerätelokale Umgebung – wird nicht über Synology Drive synchronisiert
  VENV="$HOME/.mindtool/venv"
  if ! "$VENV/bin/python" -c "import flask, markdown" 2>/dev/null; then
    echo "Richte Python-Umgebung ein (einmalig) …"
    python3 -m venv "$VENV" && "$VENV/bin/pip" install -q -r requirements.txt || { echo "Fehler bei der Einrichtung"; read; exit 1; }
  fi
  PY="$VENV/bin/python"
fi
exec "$PY" mindtool.py "$@"
