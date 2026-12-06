# Baut Mind-Tool für Windows: dist\Mind-Tool\ (Programmordner), ein ZIP und – falls Inno Setup
# installiert ist – ein Installationsprogramm dist\Mind-Tool-<version>-Setup.exe.
#
#   powershell -ExecutionPolicy Bypass -File packaging\build_windows.ps1 [-OwnBootloader]
#
# -OwnBootloader  übersetzt den Startteil von PyInstaller selbst (braucht „Visual Studio Build Tools“
#                 mit C++). Das vermeidet die meisten Fehlalarme, weil dieser Startteil sonst
#                 bit-gleich in vielen fremden Programmen steckt – auch in Schadsoftware.
#
# Signieren (optional, aber das wirksamste Mittel gegen Warnungen):
#   $env:WIN_CERT_THUMBPRINT = "<Fingerabdruck>"   Zertifikat aus dem Windows-Zertifikatspeicher
#   oder $env:WIN_CERT_PFX = "C:\pfad\zert.pfx"; $env:WIN_CERT_PASSWORD = "…"
param([switch]$OwnBootloader)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
$Root = (Get-Location).Path
$Version = (Select-String -Path mindtool.py -Pattern '^__version__ = "(.*)"').Matches[0].Groups[1].Value
$Venv = Join-Path $Root "build\venv-win"
$Py = Join-Path $Venv "Scripts\python.exe"

Write-Host "> Build-Umgebung"
if (-not (Test-Path $Py)) {
  if ($env:PYTHON) { & $env:PYTHON -m venv $Venv }
  elseif (Get-Command py -ErrorAction SilentlyContinue) { py -3 -m venv $Venv }
  else { python -m venv $Venv }
  if ($LASTEXITCODE -or -not (Test-Path $Py)) { throw "Python 3 nicht gefunden – bitte von python.org installieren" }
}
& $Py -m pip install -q --upgrade pip
$pyiVersion = (Select-String -Path packaging\requirements-build.txt -Pattern '^pyinstaller==(.*)').Matches[0].Groups[1].Value
if ($OwnBootloader) {
  Write-Host "  PyInstaller mit selbst übersetztem Startteil"
  $env:PYINSTALLER_COMPILE_BOOTLOADER = "1"
  & $Py -m pip install -q --force-reinstall --no-binary pyinstaller "pyinstaller==$pyiVersion"
  if ($LASTEXITCODE) { throw "Startteil konnte nicht übersetzt werden (Visual Studio Build Tools mit C++ installiert?)" }
}
& $Py -m pip install -q -r requirements.txt -r packaging\requirements-build.txt
if ($LASTEXITCODE) { throw "Installation der Pakete fehlgeschlagen" }

Write-Host "> PyInstaller"
Remove-Item -Recurse -Force build\mindtool, dist\Mind-Tool -ErrorAction SilentlyContinue
& $Py -m PyInstaller --noconfirm --clean --distpath dist --workpath build\mindtool packaging\mindtool.spec
if ($LASTEXITCODE) { throw "PyInstaller fehlgeschlagen" }
$Exe = "dist\Mind-Tool\Mind-Tool.exe"

function Sign-File($file) {
  $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
              Sort-Object FullName -Descending | Select-Object -First 1
  if (-not $signtool) { throw "signtool.exe nicht gefunden (Windows SDK installieren)" }
  $ts = "http://timestamp.digicert.com"
  if ($env:WIN_CERT_THUMBPRINT) {
    & $signtool.FullName sign /sha1 $env:WIN_CERT_THUMBPRINT /fd SHA256 /tr $ts /td SHA256 /d "Mind-Tool" $file
  } else {
    & $signtool.FullName sign /f $env:WIN_CERT_PFX /p $env:WIN_CERT_PASSWORD /fd SHA256 /tr $ts /td SHA256 /d "Mind-Tool" $file
  }
  if ($LASTEXITCODE) { throw "Signieren fehlgeschlagen: $file" }
}
$Signing = [bool]($env:WIN_CERT_THUMBPRINT -or $env:WIN_CERT_PFX)
if ($Signing) { Write-Host "> Signieren"; Sign-File $Exe } else { Write-Host "  (kein Zertifikat angegeben – nicht signiert)" }

Write-Host "> ZIP"
$Zip = "dist\Mind-Tool-$Version-Windows.zip"
Remove-Item $Zip -ErrorAction SilentlyContinue
Compress-Archive -Path dist\Mind-Tool -DestinationPath $Zip

$Iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
          "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($Iscc) {
  Write-Host "> Installationsprogramm"
  & $Iscc /Q "/DAppVersion=$Version" packaging\installer.iss
  if ($LASTEXITCODE) { throw "Inno Setup fehlgeschlagen" }
  if ($Signing) { Sign-File "dist\Mind-Tool-$Version-Setup.exe" }
} else { Write-Host "  (Inno Setup nicht gefunden – nur ZIP erstellt)" }

Write-Host "Fertig: $Root\dist"
