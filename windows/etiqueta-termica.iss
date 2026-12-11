; Etiqueta Térmica 10x15 — instalador do Windows (Inno Setup 6).
;
; Gerado pelo GitHub Actions (.github/workflows/release-windows.yml):
;   iscc /DVersao=X.Y.Z etiqueta-termica.iss
; A pasta ..\build\windows\app já vem montada pelo workflow (programa, Node, Python com ReportLab,
; SumatraPDF, etiqueta-nativo.exe e a extensão do Chrome).
;
; Instala só para o usuário atual, sem pedir administrador (igual ao Mac):
;   1. copia a versão nova para %LOCALAPPDATA%\EtiquetaTermica\app-nova;
;   2. roda windows\instalar.ps1: backup da versão anterior, troca, tarefa "ao entrar no Windows",
;      conferência de /saude e volta sozinho para a versão anterior se a nova não responder;
;   3. no fim, abre o Chrome em chrome://extensions e a pasta da extensão (carregar sem compactação).
; Arquivo em UTF-8 com BOM (acentos nas mensagens).

#ifndef Versao
  #define Versao "0.0.0"
#endif

[Setup]
AppId={{6E1B7C52-3F0A-4C1E-9B2D-7A10C0E4F815}
AppName=Etiqueta Térmica 10x15
AppVersion={#Versao}
AppVerName=Etiqueta Térmica 10x15 {#Versao}
AppPublisher=stephensonsn
AppPublisherURL=https://github.com/stephensonsn/etiqueta-termica-10x15
VersionInfoVersion={#Versao}
VersionInfoDescription=Etiqueta Térmica 10x15 - impressão das etiquetas do Mercado Livre e do TikTok Shop
DefaultDirName={localappdata}\EtiquetaTermica
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
MinVersion=10.0.17763
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=saida
OutputBaseFilename=EtiquetaTermica-Setup-{#Versao}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=Etiqueta Térmica 10x15
UninstallDisplayIcon={app}\nativo\etiqueta-nativo.exe
SetupLogging=yes
CloseApplications=no
LicenseFile=..\LICENSE

[Languages]
Name: "pt"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Messages]
pt.FinishedLabel=A ponte de etiquetas está no ar (http://127.0.0.1:9100/painel).%n%nFalta um passo no Chrome, que vai abrir agora:%n1. Ligue o "Modo do desenvolvedor" (canto superior direito).%n2. Clique em "Carregar sem compactação".%n3. Escolha a pasta extensao-chrome, que abriu junto.%n4. Em Detalhes da extensão > Acesso ao site, escolha "Em todos os sites".%n%nNas próximas atualizações a extensão se recarrega sozinha.

[Tasks]
; 11/12/2026: opcionais marcados por padrão; quem não quer, desmarca. Em instalação silenciosa ficam de fora.
Name: "driver"; Description: "Instalar o driver da impressora, se ainda não tiver (para imprimir de outros programas)"; GroupDescription: "Opcionais:"
Name: "bancada"; Description: "Instalar a bancada de vídeo da embalagem (câmera; baixa cerca de 300 MB)"; GroupDescription: "Opcionais:"

[Files]
Source: "..\build\windows\app\*"; DestDir: "{app}\app-nova"; Flags: ignoreversion recursesubdirs createallsubdirs

[Run]
Filename: "{win}\explorer.exe"; Parameters: """{app}\extensao-chrome"""; Description: "Abrir a pasta da extensão"; Flags: postinstall nowait skipifsilent
Filename: "{code:CaminhoChrome}"; Parameters: "chrome://extensions"; Description: "Abrir o Chrome em chrome://extensions"; Flags: postinstall nowait skipifsilent; Check: TemChrome

[Code]
var
  ChromeExe: String;
  ApagarDados: Boolean;

function AcharChrome(): String;
var
  p: String;
begin
  Result := '';
  if RegQueryStringValue(HKLM, 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe', '', p) and FileExists(p) then begin Result := p; exit; end;
  if RegQueryStringValue(HKCU, 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe', '', p) and FileExists(p) then begin Result := p; exit; end;
  p := ExpandConstant('{commonpf64}\Google\Chrome\Application\chrome.exe');
  if FileExists(p) then begin Result := p; exit; end;
  p := ExpandConstant('{commonpf32}\Google\Chrome\Application\chrome.exe');
  if FileExists(p) then begin Result := p; exit; end;
  p := ExpandConstant('{localappdata}\Google\Chrome\Application\chrome.exe');
  if FileExists(p) then begin Result := p; exit; end;
end;

function CaminhoChrome(Param: String): String;
begin
  Result := ChromeExe;
end;

function TemChrome(): Boolean;
begin
  Result := ChromeExe <> '';
end;

function InitializeSetup(): Boolean;
begin
  ChromeExe := AcharChrome();
  Result := True;
  if (ChromeExe = '') and not WizardSilent() then
    Result := MsgBox('O Google Chrome não foi encontrado neste computador.' + #13#10 + #13#10 +
      'As etiquetas imprimem sem ele, mas a automação do TikTok Shop e do Mercado Livre usa a extensão do Chrome.' + #13#10 + #13#10 +
      'Continuar a instalação mesmo assim?', mbConfirmation, MB_YESNO) = IDYES;
end;

// Depois de copiar: liga a ponte (backup, tarefa, saúde e volta sozinho se falhar)
procedure CurStepChanged(CurStep: TSetupStep);
var
  Codigo: Integer;
  Params: String;
begin
  if CurStep <> ssPostInstall then exit;
  WizardForm.StatusLabel.Caption := 'Ligando a ponte de etiquetas e conferindo se ela responde (até 1 minuto)...';
  Params := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\app-nova\windows\instalar.ps1') +
    '" -Destino "' + ExpandConstant('{app}') + '"';
  if WizardSilent() then Params := Params + ' -SemAbrirPainel';
  if not Exec('powershell.exe', Params, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Codigo) or (Codigo <> 0) then
  begin
    if not WizardSilent() then
      MsgBox('A ponte não ligou (código ' + IntToStr(Codigo) + ').' + #13#10 + #13#10 +
        'Se havia uma versão anterior, ela foi restaurada. O que aconteceu está em:' + #13#10 +
        ExpandConstant('{app}\logs\instalar.log'), mbError, MB_OK);
    Abort();
  end;
  // opcionais (11/12/2026): falha aqui não desfaz a instalação; a ponte já está no ar
  if WizardSilent() then exit;
  if WizardIsTaskSelected('bancada') then
  begin
    WizardForm.StatusLabel.Caption := 'Instalando a bancada de vídeo (câmera). Pode levar alguns minutos...';
    Params := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\scripts\instalar-bancada.ps1') +
      '" -Raiz "' + ExpandConstant('{app}') + '"';
    if not Exec('powershell.exe', Params, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Codigo) or (Codigo <> 0) then
      MsgBox('A bancada de vídeo não terminou de instalar (código ' + IntToStr(Codigo) + ').' + #13#10 + #13#10 +
        'A impressão das etiquetas não é afetada. Para tentar de novo, rode bancada-video\instalar.bat. O que aconteceu está em:' + #13#10 +
        ExpandConstant('{app}\logs\instalar-bancada.log'), mbInformation, MB_OK);
  end;
  if WizardIsTaskSelected('driver') then
  begin
    WizardForm.StatusLabel.Caption := 'Baixando o driver da impressora...';
    Params := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\windows\driver-fabricante.ps1') +
      '" -Raiz "' + ExpandConstant('{app}') + '" -SemEsperar';
    if not Exec('powershell.exe', Params, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Codigo) or (Codigo <> 0) then
      MsgBox('O driver da impressora não foi baixado (código ' + IntToStr(Codigo) + ').' + #13#10 + #13#10 +
        'As etiquetas imprimem sem ele. Para tentar de novo: painel > Impressora > Driver do fabricante. O que aconteceu está em:' + #13#10 +
        ExpandConstant('{app}\logs\driver-fabricante.log'), mbInformation, MB_OK);
  end;
end;

// Desinstalar: pergunta se apaga também configuração e histórico; para tudo e tira a partida automática
function InitializeUninstall(): Boolean;
begin
  ApagarDados := False;
  if not UninstallSilent() then
    ApagarDados := MsgBox('Apagar também a configuração (impressora, contas) e o histórico de etiquetas?' + #13#10 + #13#10 +
      'Escolha "Não" para manter: reinstalar aproveita tudo.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Codigo: Integer;
  Params, Script, Copia: String;
begin
  if CurUninstallStep <> usUninstall then exit;
  Script := ExpandConstant('{app}\windows\desinstalar.ps1');
  Copia := AddBackslash(GetTempDir()) + 'desinstalar-etiqueta.ps1';
  if not FileExists(Script) then exit;
  FileCopy(Script, Copia, False);
  Params := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + Copia + '" -Destino "' + ExpandConstant('{app}') + '"';
  if ApagarDados then Params := Params + ' -ApagarDados';
  Exec('powershell.exe', Params, '', SW_HIDE, ewWaitUntilTerminated, Codigo);
end;
