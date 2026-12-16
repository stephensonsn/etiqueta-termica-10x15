# Instala os pré-requisitos da bancada de vídeo (câmera) no Windows (11/12/2026). Mesmo papel do instalar-bancada.sh.
# Usa o Python que vem no instalador (runtime\python); sem ele, o "py -3.12" do sistema.
#
# Uso: powershell -ExecutionPolicy Bypass -File scripts\instalar-bancada.ps1 [-Raiz <pasta da instalação>]
#
# - Log com data e hora em <Raiz>\logs\instalar-bancada.log.
# - Instala num .venv.novo e só troca pelo .venv no fim: se falhar, o .venv anterior fica como estava.
# - Idempotente: pacotes que já abrem e modelo com a soma certa não são baixados de novo.
# - pip e download: até 3 tentativas com espera crescente; tempo máximo pelo número de pacotes.
param([string]$Raiz = '')
$ErrorActionPreference = 'Stop'
if (-not $Raiz) { $Raiz = Split-Path -Parent $PSScriptRoot }
$Raiz = (Resolve-Path $Raiz).Path
$BV = Join-Path $Raiz 'bancada-video'
New-Item -ItemType Directory -Force -Path (Join-Path $Raiz 'logs'), (Join-Path $BV 'modelos') | Out-Null
$Log = Join-Path $Raiz 'logs\instalar-bancada.log'
$Novo = Join-Path $BV '.venv.novo'
function Passo([string]$m) { $l = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m; Add-Content -Path $Log -Value $l -Encoding UTF8; Write-Host $l }
function Falhar([string]$m) { Passo "ERRO: $m"; if (Test-Path $Novo) { Remove-Item -Recurse -Force $Novo -ErrorAction SilentlyContinue }; exit 1 }

$ModeloUrl = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'
$ModeloSha = 'FBC2A30080C3C557093B5DDFC334698132EB341044CCEE322CCF8BCF3607CDE1'
$Teste = 'import cv2, numpy, mediapipe, zxingcpp, PIL, imageio_ffmpeg, qrcode'

# roda um programa com tempo máximo; saída no log
function ComTempo([int]$seg, [string]$exe, [string[]]$argumentos) {
  $out = [IO.Path]::GetTempFileName(); $err = [IO.Path]::GetTempFileName()
  $p = Start-Process -FilePath $exe -ArgumentList $argumentos -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  $null = $p.Handle  # sem isso o PowerShell devolve ExitCode vazio depois de WaitForExit (deu "falhou" com o pip certo)
  if (-not $p.WaitForExit($seg * 1000)) { try { $p.Kill() } catch {}; Passo "passou de $seg s: interrompido" ; $code = 124 } else { $p.WaitForExit(); $code = $p.ExitCode }
  if ($null -eq $code) { $code = 1 }
  Passo "código de saída: $code"
  Get-Content $out, $err -ErrorAction SilentlyContinue | Add-Content -Path $Log -Encoding UTF8
  Remove-Item $out, $err -ErrorAction SilentlyContinue
  return $code
}
function Tenta([int]$seg, [string]$exe, [string[]]$argumentos) {
  for ($n = 1; $n -le 3; $n++) {
    if ((ComTempo $seg $exe $argumentos) -eq 0) { return $true }
    if ($n -lt 3) { Passo "falhou (tentativa $n), nova tentativa em $($n * 15) s"; Start-Sleep -Seconds ($n * 15) }
  }
  return $false
}
# programas externos: vale só o código de saída. Aviso na saída de erro (ex.: "Matplotlib is building the font cache")
# não pode derrubar o script, e com ErrorActionPreference=Stop o PowerShell 5.1 derruba.
function Nativo([scriptblock]$b) { $antes = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; try { & $b } finally { $ErrorActionPreference = $antes } }
function Abre([string]$py) { if (-not (Test-Path $py)) { return $false }; Nativo { & $py -c $Teste 2>&1 | Add-Content -Path $Log -Encoding UTF8 }; return ($LASTEXITCODE -eq 0) }

$req = Join-Path $BV 'requirements.txt'
if (-not (Test-Path $req)) { Falhar "não achei $req" }
Passo "bancada de vídeo em $BV"

# 1. pacotes
$pacotes = @(Get-Content $req | Where-Object { $_ -notmatch '^\s*(#|$)' -and $_ -notmatch '^pytest' } | ForEach-Object { $_.Trim() })
$tempo = [Math]::Min(3600, 600 + $pacotes.Count * 120)
$venvPy = Join-Path $BV '.venv\Scripts\python.exe'
if (Abre $venvPy) {
  Passo 'pacotes já instalados: nada a baixar'
} else {
  $py = Join-Path $Raiz 'runtime\python\python.exe'
  $pyArgs = @()
  if (-not (Test-Path $py)) {
    $py = (Get-Command py -ErrorAction SilentlyContinue).Source; $pyArgs = @('-3.12')
    if (-not $py) { Falhar 'sem Python 3.12 (o instalador traz um em runtime\python)' }
  }
  Passo "Python: $py; $($pacotes.Count) pacotes, tempo máximo $tempo s"
  if (Test-Path $Novo) { Remove-Item -Recurse -Force $Novo }
  # o Python embutido vem sem ensurepip: o venv usa o pip dele (--system-site-packages)
  Nativo { & $py @pyArgs -m venv --without-pip --system-site-packages $Novo 2>&1 | Add-Content -Path $Log -Encoding UTF8 }
  if ($LASTEXITCODE -ne 0) { Falhar 'não criei o ambiente da bancada' }
  $novoPy = Join-Path $Novo 'Scripts\python.exe'
  $argsPip = @('-m', 'pip', 'install', '--disable-pip-version-check', '--only-binary=:all:') + ($pacotes | ForEach-Object { '"' + $_ + '"' })
  if (-not (Tenta $tempo $novoPy $argsPip)) { Falhar 'pip não instalou os pacotes (veja o log; confira a internet e rode de novo)' }
  if (-not (Abre $novoPy)) { Falhar 'pacotes instalados, mas não abrem neste computador' }
  $velho = Join-Path $BV '.venv'; $antigo = Join-Path $BV '.venv.antigo'
  if (Test-Path $antigo) { Remove-Item -Recurse -Force $antigo }
  # 17/12/2026: a bancada roda o tempo todo e prende o .venv; pede para fechar (salva o vídeo) antes de trocar
  $bvRaiz = [IO.Path]::GetFullPath($BV).TrimEnd('\') + '\'
  $rodando = { @(Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($bvRaiz, [StringComparison]::OrdinalIgnoreCase) -ge 0 }) }
  if ((& $rodando).Count) {
    Passo 'fechando a bancada aberta para trocar os pacotes'
    Set-Content -Path (Join-Path $BV 'parar.sinal') -Value (Get-Date -Format o)
    for ($i = 0; $i -lt 30 -and (& $rodando).Count; $i++) { Start-Sleep -Seconds 1 }
    foreach ($q in (& $rodando)) { Stop-Process -Id $q.ProcessId -Force -ErrorAction SilentlyContinue }
    Remove-Item (Join-Path $BV 'parar.sinal') -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
  }
  if (Test-Path $velho) { Rename-Item $velho '.venv.antigo' }
  Rename-Item $Novo '.venv'
  if (Test-Path $antigo) { Remove-Item -Recurse -Force $antigo -ErrorAction SilentlyContinue }
  Passo 'pacotes instalados e conferidos'
}

# 2. modelo das mãos (MediaPipe), versão fixa conferida pela soma
$mod = Join-Path $BV 'modelos\hand_landmarker.task'
if ((Test-Path $mod) -and ((Get-FileHash $mod -Algorithm SHA256).Hash -eq $ModeloSha)) {
  Passo 'modelo das mãos já baixado'
} else {
  $ok = $false
  for ($n = 1; $n -le 3 -and -not $ok; $n++) {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $ModeloUrl -OutFile "$mod.tmp" -TimeoutSec 300
      if ((Get-FileHash "$mod.tmp" -Algorithm SHA256).Hash -ne $ModeloSha) { Remove-Item "$mod.tmp"; Falhar 'a soma do modelo das mãos não confere' }
      Move-Item -Force "$mod.tmp" $mod; $ok = $true
    } catch { Passo "falha ao baixar o modelo (tentativa $n): $($_.Exception.Message)"; Start-Sleep -Seconds ($n * 15) }
  }
  if (-not $ok) { Falhar 'não baixei o modelo das mãos' }
  Passo 'modelo das mãos baixado e conferido'
}

# 3. configuração inicial (nunca sobrescreve a existente)
$cfg = Join-Path $BV 'config.json'
if (-not (Test-Path $cfg)) { Copy-Item (Join-Path $BV 'config.exemplo.json') $cfg; Passo 'config.json criado a partir do exemplo' }
# 4. (17/12/2026) atalho na área de trabalho e na pasta Inicialização: a bancada liga junto com o Windows
$abrir = Join-Path $Raiz 'scripts\abrir-bancada.ps1'
Nativo { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $abrir -CriarAtalhos -Raiz $Raiz 2>&1 | Add-Content -Path $Log -Encoding UTF8 }
# liga agora, sem esperar o próximo login (em segundo plano; abrir-bancada.ps1 não abre duas)
Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -SemNavegador -Raiz "{1}"' -f $abrir, $Raiz)
Passo "bancada pronta e ligando em segundo plano: http://127.0.0.1:8765 (atalho Bancada de video na área de trabalho)"
exit 0
