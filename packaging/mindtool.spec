# PyInstaller-Bauplan für Mind-Tool (Windows und macOS).
#
# Bewusst gewählt, um Fehlalarme von Virenscannern zu vermeiden:
#  * „onedir“ statt „onefile“: kein Selbstentpacken in temporäre Ordner beim Start
#  * kein UPX: gepackte/komprimierte Programme stufen Scanner oft als verdächtig ein
#  * vollständige Versionsangaben (Hersteller, Produkt, Beschreibung) im Windows-Programm
#  * nur das Nötigste wird eingebunden
# Aufruf über packaging/build_mac.sh bzw. packaging/build_windows.ps1
import re
import sys
from pathlib import Path

ROOT = Path(SPECPATH).parent
VERSION = re.search(r'__version__ = "([^"]+)"', (ROOT / "mindtool.py").read_text(encoding="utf-8")).group(1)
NAME = "Mind-Tool"
BUNDLE_ID = "de.hobbymaker.mindtool"
IS_WIN, IS_MAC = sys.platform == "win32", sys.platform == "darwin"

EXCLUDES = ["tkinter", "_tkinter", "unittest", "pydoc_data", "test", "lib2to3", "pip", "setuptools",
            "IPython", "numpy", "PIL"]

version_info = None
if IS_WIN:
    from PyInstaller.utils.win32.versioninfo import (FixedFileInfo, StringFileInfo, StringStruct,
                                                     StringTable, VarFileInfo, VarStruct, VSVersionInfo)
    nums = tuple(int(x) for x in (VERSION.split(".") + ["0"] * 4)[:4])
    version_info = VSVersionInfo(
        ffi=FixedFileInfo(filevers=nums, prodvers=nums, mask=0x3F, flags=0x0, OS=0x40004,
                          fileType=0x1, subtype=0x0, date=(0, 0)),
        kids=[
            StringFileInfo([StringTable("040704B0", [
                StringStruct("CompanyName", "Hobbymaker-de"),
                StringStruct("FileDescription", "Mind-Tool – Ideen und Notizen in Markdown"),
                StringStruct("FileVersion", VERSION),
                StringStruct("InternalName", NAME),
                StringStruct("LegalCopyright", "Hobbymaker-de"),
                StringStruct("OriginalFilename", NAME + ".exe"),
                StringStruct("ProductName", NAME),
                StringStruct("ProductVersion", VERSION),
            ])]),
            VarFileInfo([VarStruct("Translation", [0x0407, 1200])]),
        ],
    )

a = Analysis(
    [str(ROOT / "mindtool.py")],
    pathex=[str(ROOT)],
    datas=[(str(ROOT / "static"), "static")],
    hiddenimports=["markdown.extensions.extra", "markdown.extensions.sane_lists", "markdown.extensions.nl2br",
                   "markdown.extensions.toc", "markdown.extensions.codehilite"],
    excludes=EXCLUDES,
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name=NAME,
    console=False,
    upx=False,
    strip=False,
    debug=False,
    icon=str(Path(SPECPATH) / ("icon.ico" if IS_WIN else "icon.icns")),
    version=version_info,
    codesign_identity=None,  # signiert wird danach im Build-Skript
    entitlements_file=None,
)

coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name=NAME)

if IS_MAC:
    app = BUNDLE(
        coll,
        name=NAME + ".app",
        icon=str(Path(SPECPATH) / "icon.icns"),
        bundle_identifier=BUNDLE_ID,
        version=VERSION,
        info_plist={
            "CFBundleName": NAME,
            "CFBundleDisplayName": NAME,
            "CFBundleShortVersionString": VERSION,
            "CFBundleVersion": VERSION,
            "LSMinimumSystemVersion": "11.0",
            "NSHighResolutionCapable": True,
            "LSApplicationCategoryType": "public.app-category.productivity",
            "NSHumanReadableCopyright": "Hobbymaker-de",
        },
    )
