; Inno-Setup-Skript für Mind-Tool (wird von build_windows.ps1 aufgerufen)
; Installation nur für den angemeldeten Benutzer – keine Administratorrechte nötig.
#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif

[Setup]
AppId={{6C1E9B52-3F0A-4D7B-9A55-2E7C1D8B4F10}
AppName=Mind-Tool
AppVersion={#AppVersion}
AppVerName=Mind-Tool {#AppVersion}
AppPublisher=Hobbymaker-de
AppPublisherURL=https://github.com/Hobbymaker-de/Mindtool
DefaultDirName={localappdata}\Programs\Mind-Tool
DefaultGroupName=Mind-Tool
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=Mind-Tool-{#AppVersion}-Setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Mind-Tool.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "de"; MessagesFile: "compiler:Languages\German.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\dist\Mind-Tool\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Mind-Tool"; Filename: "{app}\Mind-Tool.exe"
Name: "{autodesktop}\Mind-Tool"; Filename: "{app}\Mind-Tool.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Mind-Tool.exe"; Description: "{cm:LaunchProgram,Mind-Tool}"; Flags: nowait postinstall skipifsilent
