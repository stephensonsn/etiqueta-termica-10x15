# Baixa e abre o instalador do driver do fabricante da OIA-8370-B no Windows (11/12/2026).
# Mesmo papel do driver-mac/baixar-driver-fabricante.sh. A etiqueta da ponte imprime pelo cabo sem driver;
# o driver serve para imprimir de outros programas (Bloco de Notas, PDF, Bartender etc.).
#
# Uso: powershell -ExecutionPolicy Bypass -File windows\driver-fabricante.ps1 [-Raiz <pasta>] [-SoBaixar] [-SemEsperar]
#
# - Driver já instalado: não faz nada.
# - Arquivo já baixado com a soma certa: não baixa de novo. Até 3 tentativas com espera crescente.
# - A instalação em si é o instalador do fabricante: o próprio Windows pede a permissão de administrador
#   na tela. Este script nunca pede nem guarda senha.
# - Log com data e hora em <Raiz>\logs\driver-fabricante.log.
param([string]$Raiz = '', [switch]$SoBaixar, [switch]$SemEsperar)
$ErrorActionPreference = 'Stop'
if (-not $Raiz) { $Raiz = Split-Path -Parent $PSScriptRoot }
$Url = 'https://www.cnfujun.com/en/init.php/index/down?id=72'
# soma do instalador "Label Printer Driver software for Windows-72.exe" conferida em 11/12/2026
$Sha = 'AE1CDE696B17CD69EF21D1EA26434D168C86A7607EE52A25060C2C23BDF4171B'
$Logs = Join-Path $Raiz 'logs'; $Cache = Join-Path $Raiz 'cache'
New-Item -ItemType Directory -Force -Path $Logs, $Cache | Out-Null
$Log = Join-Path $Logs 'driver-fabricante.log'
$Exe = Join-Path $Cache 'driver-etiqueta-windows.exe'
function Passo([string]$m) { $l = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m; Add-Content -Path $Log -Value $l -Encoding UTF8; Write-Host $l }
function Falhar([string]$m) { Passo "ERRO: $m"; exit 1 }

function DriverInstalado() {
  try { return [bool](Get-PrinterDriver -ErrorAction Stop | Where-Object { $_.Name -match 'label|tspl|8370' -and $_.Manufacturer -notmatch '^Microsoft' }) }
  catch { return $false }
}

if (-not $SoBaixar -and (DriverInstalado)) { Passo 'driver do fabricante já instalado: nada a fazer'; exit 0 }

if ((Test-Path $Exe) -and ((Get-FileHash $Exe -Algorithm SHA256).Hash -eq $Sha)) {
  Passo 'instalador do driver já baixado e conferido'
} else {
  $ok = $false
  for ($n = 1; $n -le 3 -and -not $ok; $n++) {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile "$Exe.parcial" -TimeoutSec 600
      $obtido = (Get-FileHash "$Exe.parcial" -Algorithm SHA256).Hash
      if ($obtido -ne $Sha) {
        # o fabricante pode trocar o arquivo: só aceita se tiver assinatura digital válida
        $ass = Get-AuthenticodeSignature "$Exe.parcial"
        if ($ass.Status -ne 'Valid') { Remove-Item "$Exe.parcial"; Falhar "a soma não confere ($obtido) e o arquivo não tem assinatura válida" }
        Passo "soma diferente da conferida, mas assinado por: $($ass.SignerCertificate.Subject)"
      }
      Move-Item -Force "$Exe.parcial" $Exe; $ok = $true
      Passo 'instalador do driver baixado e conferido'
    } catch {
      Passo "falha ao baixar (tentativa $n): $($_.Exception.Message)"
      if ($n -lt 3) { Start-Sleep -Seconds ($n * 15) }
    }
  }
  if (-not $ok) { Falhar 'não consegui baixar o driver; confira a internet e rode de novo' }
}
if ($SoBaixar) { exit 0 }

Passo 'abrindo o instalador do fabricante (o Windows pede a permissão de administrador)'
try { $p = Start-Process -FilePath $Exe -PassThru; $null = $p.Handle } catch { Falhar "o instalador não abriu: $($_.Exception.Message)" }
if ($SemEsperar) { exit 0 }
# espera até 15 min a pessoa terminar o assistente do fabricante; depois só registra
if (-not $p.WaitForExit(15 * 60 * 1000)) { Passo 'o instalador do fabricante continua aberto; termine por ele'; exit 0 }
if (DriverInstalado) { Passo 'driver do fabricante instalado'; exit 0 }
Passo "o instalador terminou (código $($p.ExitCode)) e o driver não apareceu na lista do Windows"
exit 2
