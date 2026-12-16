# Abre a bancada de vídeo no Windows (17/12/2026): liga o programa escondido, se ainda não estiver no ar, e abre a página.
# Usado pelo atalho "Bancada de vídeo" da área de trabalho, pela pasta Inicialização (liga junto com o Windows) e pelo
# instalar.ps1 depois de uma atualização.
#
# Uso: powershell -ExecutionPolicy Bypass -File scripts\abrir-bancada.ps1 [-SemNavegador] [-CriarAtalhos] [-Raiz <pasta da instalação>]
#   -CriarAtalhos: só cria (ou refaz) os atalhos "Bancada de video" na área de trabalho e na Inicialização.
#
# - Log com data e hora em <Raiz>\logs\abrir-bancada.log; a bancada grava o resto em bancada-video\logs\bancada.log.
# - Já no ar: só abre a página (rodar de novo nunca abre duas bancadas).
# - Espera até 120 s a página responder; se o programa sair antes, tenta mais uma vez, depois de 10 s.
param([switch]$SemNavegador, [switch]$CriarAtalhos, [string]$Raiz = '')
$ErrorActionPreference = 'Stop'
if (-not $Raiz) { $Raiz = Split-Path -Parent $PSScriptRoot }
$Raiz = (Resolve-Path $Raiz).Path
$BV = Join-Path $Raiz 'bancada-video'
New-Item -ItemType Directory -Force -Path (Join-Path $Raiz 'logs') | Out-Null
$Log = Join-Path $Raiz 'logs\abrir-bancada.log'
function Passo([string]$m) { $l = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m; Add-Content -Path $Log -Value $l -Encoding UTF8; Write-Host $l }

if ($CriarAtalhos) {
  try {
    $Inicio = [Environment]::GetFolderPath('Startup')
    if (-not $Inicio) { $Inicio = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup' }
    $sh = New-Object -ComObject WScript.Shell
    foreach ($onde in @([Environment]::GetFolderPath('Desktop'), $Inicio)) {
      if (-not $onde) { continue }
      New-Item -ItemType Directory -Force -Path $onde | Out-Null
      $l = $sh.CreateShortcut((Join-Path $onde 'Bancada de video.lnk'))
      $l.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
      $l.Arguments = ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $PSCommandPath)
      $l.WorkingDirectory = $Raiz; $l.WindowStyle = 7
      $l.IconLocation = (Join-Path $env:SystemRoot 'System32\imageres.dll') + ',18'
      $l.Description = 'Bancada de vídeo da embalagem'
      $l.Save()
    }
    Passo 'atalhos "Bancada de video" criados (área de trabalho e Inicialização)'; exit 0
  } catch { Passo ('[aviso] atalhos não criados: {0}' -f $_.Exception.Message); exit 1 }
}

$porta = 8765
try { $c = Get-Content (Join-Path $BV 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json; if ($c.pagina_porta) { $porta = [int]$c.pagina_porta } } catch { }
$pagina = "http://127.0.0.1:$porta"
function NoAr { try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "$pagina/api/estado"; return $true } catch { return $false } }
function Rodando {
  $raizBV = [IO.Path]::GetFullPath($BV).TrimEnd('\') + '\'
  @(Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($raizBV + 'bancada.py', [StringComparison]::OrdinalIgnoreCase) -ge 0 })
}
function Abrir { if (-not $SemNavegador) { Start-Process $pagina } }

if (NoAr) { Passo "bancada já no ar em $pagina"; Abrir; exit 0 }
$py = Join-Path $BV '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { Passo "ERRO: a bancada não está instalada ($py). Rode bancada-video\instalar.bat"; exit 2 }

for ($vez = 1; $vez -le 2; $vez++) {
  if (-not (Rodando).Count) {
    Passo "ligando a bancada (tentativa $vez)"
    Start-Process -FilePath $py -ArgumentList ('"{0}" --sem-janela' -f (Join-Path $BV 'bancada.py')) -WorkingDirectory $BV -WindowStyle Hidden
  } else { Passo 'a bancada está abrindo; esperando a página' }
  for ($s = 0; $s -lt 120; $s += 2) {
    Start-Sleep -Seconds 2
    if (NoAr) { Passo "bancada no ar em $pagina"; Abrir; exit 0 }
    if (-not (Rodando).Count) { Passo 'a bancada fechou antes de abrir a página; veja bancada-video\logs\bancada.log'; break }
  }
  if ($vez -lt 2) { Start-Sleep -Seconds 10 }
}
Passo 'ERRO: a bancada não abriu em 2 tentativas; veja bancada-video\logs\bancada.log'
exit 1
