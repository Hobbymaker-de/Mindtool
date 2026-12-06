#!/bin/bash
# Baut Mind-Tool.app und ein Disk-Image (dist/Mind-Tool-<version>-macOS.dmg).
#
# Optional (empfohlen für die Weitergabe, sonst warnt macOS beim ersten Öffnen):
#   MAC_SIGN_IDENTITY="Developer ID Application: Name (TEAMID)"   Signieren mit Apple-Zertifikat
#   MAC_NOTARY_PROFILE="mindtool"   Notarisieren; Profil vorher einmalig anlegen mit
#       xcrun notarytool store-credentials mindtool --apple-id … --team-id … --password <App-Passwort>
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
VERSION=$(sed -n 's/^__version__ = "\(.*\)"/\1/p' mindtool.py)
PY="${PYTHON:-python3}"
VENV="$ROOT/build/venv-mac"

echo "▶ Build-Umgebung"
[ -x "$VENV/bin/python" ] || "$PY" -m venv "$VENV"
"$VENV/bin/pip" install -q --upgrade pip
"$VENV/bin/pip" install -q -r requirements.txt -r packaging/requirements-build.txt

echo "▶ PyInstaller"
rm -rf build/mindtool dist/Mind-Tool dist/Mind-Tool.app
"$VENV/bin/pyinstaller" --noconfirm --clean --distpath dist --workpath build/mindtool packaging/mindtool.spec
rm -rf dist/Mind-Tool   # Zwischenstand, das Ergebnis ist Mind-Tool.app
APP="dist/Mind-Tool.app"

echo "▶ Signieren"
if [ -n "${MAC_SIGN_IDENTITY:-}" ]; then
  codesign --force --deep --timestamp --options runtime \
    --entitlements packaging/entitlements.plist --sign "$MAC_SIGN_IDENTITY" "$APP"
else
  echo "  (kein MAC_SIGN_IDENTITY – nur lokale Ad-hoc-Signatur)"
  codesign --force --deep --sign - "$APP"
fi
codesign --verify --deep --strict "$APP"

DMG="dist/Mind-Tool-$VERSION-macOS.dmg"
echo "▶ Disk-Image"
rm -rf build/dmg "$DMG" && mkdir -p build/dmg
cp -R "$APP" build/dmg/ && ln -s /Applications build/dmg/Programme
hdiutil create -quiet -volname "Mind-Tool $VERSION" -srcfolder build/dmg -fs HFS+ -format UDZO "$DMG"
if [ -n "${MAC_SIGN_IDENTITY:-}" ]; then codesign --timestamp --sign "$MAC_SIGN_IDENTITY" "$DMG"; fi

if [ -n "${MAC_NOTARY_PROFILE:-}" ]; then
  echo "▶ Notarisieren (dauert einige Minuten)"
  xcrun notarytool submit "$DMG" --keychain-profile "$MAC_NOTARY_PROFILE" \
    ${MAC_NOTARY_KEYCHAIN:+--keychain "$MAC_NOTARY_KEYCHAIN"} --wait
  xcrun stapler staple "$DMG"
fi

echo "✔ Fertig: $ROOT/$DMG"
