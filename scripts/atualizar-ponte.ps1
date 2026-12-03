# Windows: atualiza a ponte instalada com o código deste repositório (só os arquivos versionados de src/ e
# separacao/). Equivalente ao atualizar-ponte.sh do Mac.
# Backup datado antes; reinicia a ponte (o supervisor sobe de novo); confere /saude. Não subiu em 30 s:
# restaura o backup. Log com data e hora em <instalação>\logs\atualizar-ponte.log. Rodar de novo é seguro.
# Uso: powershell -ExecutionPolicy Bypass -File scripts\atualizar-ponte.ps1
$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $PSScriptRoot
$Inst = Join-Path $env:LOCALAPPDATA 'EtiquetaTermica'
$Registro = Join-Path $Inst 'logs\atualizar-ponte.log'
New-Item -ItemType Directory -Force -Path (Join-Path $Inst 'logs') | Out-Null
function Passo([string]$msg) { $l = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg; Add-Content -Path $Registro -Value $l -Encoding UTF8; Write-Host $l }
function Saude {
  for ($i = 0; $i -lt 30; $i++) {
    try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri 'http://127.0.0.1:9100/saude').StatusCode -eq 200) { return $true } } catch { }
    Start-Sleep -Seconds 1
  }
  return $false
}
function ReiniciarPonte {
  # o supervisor sobe a ponte de novo sozinho (10 s); só encerra o node desta instalação
  $raiz = [IO.Path]::GetFullPath($Inst).TrimEnd('\') + '\'
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($raiz, [StringComparison]::OrdinalIgnoreCase) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
}

if (-not (Test-Path (Join-Path $Inst 'src'))) { Passo "ERRO: ponte não instalada em $Inst"; exit 1 }
Set-Location $Repo
$arquivos = git -c core.quotePath=false ls-files src separacao
$diferentes = $arquivos | Where-Object { $d = Join-Path $Inst $_; -not (Test-Path $d) -or (Get-FileHash $_).Hash -ne (Get-FileHash $d).Hash }
if (-not $diferentes) { Passo 'já está atualizada; nada a fazer'; exit 0 }
$B = Join-Path $Inst ('backup-src-{0}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
try {
  New-Item -ItemType Directory -Force -Path $B | Out-Null
  Copy-Item -Recurse (Join-Path $Inst 'src') (Join-Path $B 'src')
  if (Test-Path (Join-Path $Inst 'separacao')) { Copy-Item -Recurse (Join-Path $Inst 'separacao') (Join-Path $B 'separacao') }
} catch { Passo "ERRO: backup falhou; nada mudou ($($_.Exception.Message))"; exit 1 }
Passo "backup em $B"
# o build do app troca o nome dos arquivos a cada versão: limpa o antigo (o backup guarda a cópia)
Remove-Item -Recurse -Force (Join-Path $Inst 'src\web')
foreach ($f in $arquivos) { $d = Join-Path $Inst $f; New-Item -ItemType Directory -Force -Path (Split-Path $d) | Out-Null; Copy-Item -Force $f $d }
Passo ("código copiado ({0}); reiniciando" -f (git rev-parse --short HEAD))
ReiniciarPonte
Start-Sleep -Seconds 11
if (Saude) { Passo 'ponte no ar com o código novo'; exit 0 }
Passo 'ERRO: a ponte não respondeu em 30 s; restaurando o backup'
Remove-Item -Recurse -Force (Join-Path $Inst 'src'); Copy-Item -Recurse (Join-Path $B 'src') (Join-Path $Inst 'src')
if (Test-Path (Join-Path $B 'separacao')) { Remove-Item -Recurse -Force (Join-Path $Inst 'separacao'); Copy-Item -Recurse (Join-Path $B 'separacao') (Join-Path $Inst 'separacao') }
ReiniciarPonte
Start-Sleep -Seconds 11
if (Saude) { Passo 'restaurada a versão anterior' } else { Passo 'ERRO: nem a versão anterior subiu; veja logs\servico.log' }
exit 1
