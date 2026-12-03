# Monta a pasta do instalador do Windows (build\windows\app) que o Inno Setup empacota.
# Roda no GitHub Actions (windows-latest) ou num Windows com Node, npm, Go e git.
#
# Leva tudo junto, para instalar sem baixar nada na hora:
#   - o programa (arquivos versionados, sem o que é só do Mac) e as dependências de produção (npm ci)
#   - Node.js oficial (runtime\node.exe)
#   - Python independente (python-build-standalone) com ReportLab e tzdata (runtime\python) para a separação
#   - SumatraPDF portátil (runtime\sumatra) para imprimir a folha A4 sem abrir janela
#   - etiqueta-nativo.exe (nativo\), compilado de windows\nativo
# Cada download: soma SHA-256 conferida, até 4 tentativas com espera crescente e tempo máximo por tentativa.
# Log com data e hora em build\windows\empacotar.log. Idempotente: reaproveita o que já está em build\cache.
param([string]$Versao = '')
$ErrorActionPreference = 'Stop'
$Raiz = Split-Path -Parent $PSScriptRoot
$NodeV = 'v22.21.1'; $NodeSha = '3c624e9fbe07e3217552ec52a0f84e2bdc2e6ffa7348f3fdfb9fbf8f42e23fcf'
$PyV = '3.12.16'; $PyTag = '20261110'; $PySha = 'e23fe5b16926de1d81661b1a97352e89fb167549c55a6825796ccd0f32ec7f1b'
$ReportlabV = '4.4.9'; $TzdataV = '2026.6'
$SumatraV = '3.6.1'; $SumatraSha = '98b33a518d42986856d225064b0cd2d3643ecf78cbf84ab873d26cc51877a544'

$Build = Join-Path $Raiz 'build\windows'
$Cache = Join-Path $Raiz 'build\cache'
$Palco = Join-Path $Build 'app'
New-Item -ItemType Directory -Force -Path $Build, $Cache | Out-Null
$Registro = Join-Path $Build 'empacotar.log'
Set-Content -Path $Registro -Value '' -Encoding UTF8
function Passo([string]$msg) { $l = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg; Add-Content -Path $Registro -Value $l -Encoding UTF8; Write-Host $l }
function Falhar([string]$msg) { Passo "ERRO: $msg"; exit 1 }

function Baixar([string]$url, [string]$destino, [string]$sha) {
  if ((Test-Path $destino) -and ((Get-FileHash $destino -Algorithm SHA256).Hash -eq $sha.ToUpper())) { Passo "já no cache: $(Split-Path -Leaf $destino)"; return }
  for ($t = 1; $t -le 4; $t++) {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile "$destino.parcial" -TimeoutSec 300
      $obtido = (Get-FileHash "$destino.parcial" -Algorithm SHA256).Hash
      if ($obtido -ne $sha.ToUpper()) { Remove-Item "$destino.parcial"; Falhar "soma SHA-256 não confere para $url (veio $obtido)" }
      Move-Item -Force "$destino.parcial" $destino
      Passo "baixado e conferido: $(Split-Path -Leaf $destino)"
      return
    } catch {
      Passo "falha ao baixar $url (tentativa $t): $($_.Exception.Message)"
      Start-Sleep -Seconds ($t * 5)
    }
  }
  Falhar "não consegui baixar $url"
}

if (-not $Versao) { $Versao = (Get-Content (Join-Path $Raiz 'package.json') -Raw | ConvertFrom-Json).version }
Passo "montando a versão $Versao"
if (Test-Path $Palco) { Remove-Item -Recurse -Force $Palco }
New-Item -ItemType Directory -Force -Path $Palco | Out-Null

# 1. programa: arquivos versionados, menos o que é só do Mac, de teste ou de desenvolvimento
Passo 'copiando o programa'
Push-Location $Raiz
$fora = '^(empacotar|docs|teste|web|conector-usb|conector-bluetooth|leitor-texto|driver-mac|windows/nativo|separacao/tests|\.github|exemplos|pesquisa|ferramentas)/|^(empacotar-mac\.sh|instalar\.sh|baixar-node\.sh|\.gitignore|scripts/.*\.sh)$|\.command$'
$arquivos = git -c core.quotePath=false ls-files | Where-Object { $_ -notmatch $fora }
foreach ($f in $arquivos) {
  $d = Join-Path $Palco $f
  New-Item -ItemType Directory -Force -Path (Split-Path $d) | Out-Null
  Copy-Item -Force $f $d
}
Pop-Location
Passo ("{0} arquivos do programa" -f $arquivos.Count)
Push-Location $Palco
npm ci --omit=dev --no-audit --no-fund 2>&1 | Add-Content -Path $Registro
if ($LASTEXITCODE -ne 0) { Falhar 'npm ci falhou' }
Pop-Location

# 2. Node.js oficial
$zipNode = Join-Path $Cache "node-$NodeV-win-x64.zip"
Baixar "https://nodejs.org/dist/$NodeV/node-$NodeV-win-x64.zip" $zipNode $NodeSha
$tmp = Join-Path $Build 'tmp-node'
if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
Expand-Archive -Path $zipNode -DestinationPath $tmp
New-Item -ItemType Directory -Force -Path (Join-Path $Palco 'runtime') | Out-Null
Copy-Item (Join-Path $tmp "node-$NodeV-win-x64\node.exe") (Join-Path $Palco 'runtime\node.exe')
Copy-Item (Join-Path $tmp "node-$NodeV-win-x64\LICENSE") (Join-Path $Palco 'runtime\LICENCA-NODE.txt')
Remove-Item -Recurse -Force $tmp
Passo "Node.js $NodeV pronto"

# 3. Python independente com ReportLab e tzdata (o Windows não tem a base de fusos que o zoneinfo usa)
$arqPy = "cpython-$PyV+$PyTag-x86_64-pc-windows-msvc-install_only.tar.gz"
$tgzPy = Join-Path $Cache $arqPy
Baixar "https://github.com/astral-sh/python-build-standalone/releases/download/$PyTag/$($arqPy -replace '\+', '%2B')" $tgzPy $PySha
tar -xzf $tgzPy -C (Join-Path $Palco 'runtime')
if ($LASTEXITCODE -ne 0) { Falhar 'não abri o Python' }
$py = Join-Path $Palco 'runtime\python\python.exe'
& $py -m pip install --quiet --disable-pip-version-check --no-cache-dir --only-binary=:all: "reportlab==$ReportlabV" "tzdata==$TzdataV" 2>&1 | Add-Content -Path $Registro
if ($LASTEXITCODE -ne 0) { Falhar 'não instalei o ReportLab e o tzdata no Python embutido' }
& $py -c 'import reportlab; from zoneinfo import ZoneInfo; ZoneInfo("America/Sao_Paulo")' 2>&1 | Add-Content -Path $Registro
if ($LASTEXITCODE -ne 0) { Falhar 'o Python embutido não abre o ReportLab ou o fuso de São Paulo' }
# o que não serve para a separação sai (menos MB no instalador)
foreach ($d in 'Lib\test', 'Lib\idlelib', 'Lib\tkinter', 'tcl', 'Lib\ensurepip') { Remove-Item -Recurse -Force (Join-Path $Palco "runtime\python\$d") -ErrorAction SilentlyContinue }
Get-ChildItem -Recurse -Directory -Filter '__pycache__' (Join-Path $Palco 'runtime\python') | Remove-Item -Recurse -Force
Passo "Python $PyV com ReportLab $ReportlabV e tzdata $TzdataV pronto"

# 4. SumatraPDF portátil (GPLv3; o código-fonte está em github.com/sumatrapdfreader/sumatrapdf)
$zipSu = Join-Path $Cache "SumatraPDF-$SumatraV-64.zip"
Baixar "https://files.sumatrapdfreader.org/software/sumatrapdf/rel/$SumatraV/SumatraPDF-$SumatraV-64.zip" $zipSu $SumatraSha
$dirSu = Join-Path $Palco 'runtime\sumatra'
Expand-Archive -Path $zipSu -DestinationPath $dirSu -Force
Move-Item -Force (Join-Path $dirSu "SumatraPDF-$SumatraV-64.exe") (Join-Path $dirSu 'SumatraPDF.exe')
Set-Content -Path (Join-Path $dirSu 'LEIA-ME.txt') -Encoding UTF8 -Value "SumatraPDF $SumatraV (GPLv3), usado só para imprimir a folha A4 da separação sem abrir janela.`r`nCódigo-fonte: https://github.com/sumatrapdfreader/sumatrapdf"
Passo "SumatraPDF $SumatraV pronto"

# 5. etiqueta-nativo.exe
Push-Location (Join-Path $Raiz 'windows\nativo')
$env:CGO_ENABLED = '0'; $env:GOOS = 'windows'; $env:GOARCH = 'amd64'
go build -trimpath -ldflags "-s -w -H windowsgui -X main.versao=$Versao" -o (Join-Path $Palco 'nativo\etiqueta-nativo.exe') . 2>&1 | Add-Content -Path $Registro
if ($LASTEXITCODE -ne 0) { Pop-Location; Falhar 'go build do etiqueta-nativo falhou' }
Pop-Location
Remove-Item Env:GOOS, Env:GOARCH -ErrorAction SilentlyContinue
Passo 'etiqueta-nativo.exe pronto'

# 6. conferência do palco: o que a instalação precisa tem de estar lá
foreach ($f in 'src\servidor.js', 'windows\instalar.ps1', 'windows\desinstalar.ps1', 'extensao-chrome\manifest.json', 'config.exemplo.json',
  'runtime\node.exe', 'runtime\python\python.exe', 'runtime\sumatra\SumatraPDF.exe', 'nativo\etiqueta-nativo.exe', 'separacao\app.py', 'node_modules') {
  if (-not (Test-Path (Join-Path $Palco $f))) { Falhar "faltou $f no pacote" }
}
$mb = [math]::Round(((Get-ChildItem -Recurse -File $Palco | Measure-Object Length -Sum).Sum / 1MB), 1)
Passo "pacote pronto em $Palco ($mb MB antes de comprimir)"
