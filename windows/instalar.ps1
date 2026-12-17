# Instala (ou atualiza) a Etiqueta Térmica 10x15 no Windows, para o usuário atual, sem pedir administrador.
# Chamado pelo instalador (Inno Setup) depois de copiar a versão nova para <Destino>\app-nova.
#
# Passos (log com data e hora em <Destino>\logs\instalar.log):
#   1. confere o computador (Windows 10 1809+ 64 bits, Chrome, porta 9100)
#   2. para a versão que estiver rodando (sinal ao supervisor; se não sair em 15 s, encerra)
#   3. backup datado da versão atual (guarda os 3 últimos); config.json, logs, recebidos e previa nunca mudam
#   4. copia a versão nova e registra a tarefa "ao entrar no Windows" (sem tarefa: atalho na Inicialização)
#   5. sobe e confere /saude (10 tentativas, espera crescente)
#   6. não respondeu: volta a versão anterior, sobe de novo e registra por quê (sai com erro)
# Idempotente: rodar de novo reinstala a mesma versão sem perder nada.
param(
  [string]$Destino = (Join-Path $env:LOCALAPPDATA 'EtiquetaTermica'),
  [switch]$SemAbrirPainel
)
$ErrorActionPreference = 'Stop'
$Origem = Join-Path $Destino 'app-nova'
$Logs = Join-Path $Destino 'logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null
$Registro = Join-Path $Logs 'instalar.log'
function Passo([string]$msg) {
  $linha = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $Registro -Value $linha -Encoding UTF8
  Write-Host $linha
}
$Tarefa = 'Etiqueta Termica 10x15'
# 16/12/2026: em algumas contas (ex.: Administrador embutido) a pasta Inicialização não existe e
# GetFolderPath devolve vazio, o que derrubava o script antes do primeiro log. Usa o caminho padrão e cria.
$Inicio = [Environment]::GetFolderPath('Startup')
if (-not $Inicio) { $Inicio = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup' }
New-Item -ItemType Directory -Force -Path $Inicio -ErrorAction SilentlyContinue | Out-Null
$Atalho = Join-Path $Inicio 'Etiqueta Termica 10x15.lnk'
$Preservar = @('config.json', 'logs', 'recebidos', 'previa', 'app-nova', 'cache')
# o que é do programa (vai para o backup e é trocado); dados, backups e o desinstalador do Inno ficam
function DoPrograma($item) { return ($Preservar -notcontains $item.Name) -and ($item.Name -notlike 'backup-*') -and ($item.Name -notlike 'unins*') }

function Porta {
  try { $c = Get-Content (Join-Path $Destino 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json; if ($c.porta) { return [int]$c.porta } } catch { }
  return 9100
}

function Saude([int]$tentativas = 10) {
  for ($i = 1; $i -le $tentativas; $i++) {
    try {
      $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri ('http://127.0.0.1:{0}/saude' -f (Porta))
      if ($r.StatusCode -eq 200) { return $true }
    } catch { }
    Start-Sleep -Seconds $i
  }
  return $false
}

function Processos {
  # só os desta instalação (nunca outro node do computador)
  $raiz = [IO.Path]::GetFullPath($Destino).TrimEnd('\') + '\'
  Get-CimInstance Win32_Process -Filter "Name='etiqueta-nativo.exe' OR Name='node.exe' OR Name='SumatraPDF.exe'" |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($raiz, [StringComparison]::OrdinalIgnoreCase) }
}

# 17/12/2026: a bancada de vídeo roda o tempo todo (liga com o Windows). Antes de trocar a pasta dela, pede para
# fechar (ela salva o vídeo em andamento) e espera; só encerra à força se não sair em 30 s.
$BancadaRodava = $false
function ProcessosBancada {
  $bv = [IO.Path]::GetFullPath((Join-Path $Destino 'bancada-video')).TrimEnd('\') + '\'
  @(Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($bv, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
}
function PararBancada {
  $p = ProcessosBancada
  if (-not $p.Count) { return }
  $script:BancadaRodava = $true
  Passo 'fechando a bancada de vídeo (salva o vídeo em andamento)'
  $sinal = Join-Path $Destino 'bancada-video\parar.sinal'
  Set-Content -Path $sinal -Value (Get-Date -Format o)
  for ($i = 0; $i -lt 30; $i++) { if (-not (ProcessosBancada).Count) { break }; Start-Sleep -Seconds 1 }
  foreach ($q in @(ProcessosBancada)) { Stop-Process -Id $q.ProcessId -Force -ErrorAction SilentlyContinue; Passo "bancada encerrada à força ($($q.ProcessId))" }
  Remove-Item $sinal -Force -ErrorAction SilentlyContinue
}
function LigarBancada {
  $abrir = Join-Path $Destino 'scripts\abrir-bancada.ps1'
  if (-not (Test-Path $abrir)) { return }
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -SemNavegador' -f $abrir)
  Passo 'bancada de vídeo ligada de novo'
}

function Parar {
  PararBancada
  if (-not (Test-Path (Join-Path $Destino 'nativo'))) { return }
  Passo 'parando a versão em execução'
  try { Stop-ScheduledTask -TaskName $Tarefa -ErrorAction SilentlyContinue } catch { }
  Set-Content -Path (Join-Path $Logs 'parar.sinal') -Value (Get-Date -Format o)
  for ($i = 0; $i -lt 15; $i++) { if (-not (Processos)) { break }; Start-Sleep -Seconds 1 }
  $sobra = @(Processos)
  if ($sobra.Count) {
    Passo ('encerrando {0} processo(s) que não saíram sozinhos' -f $sobra.Count)
    foreach ($p in $sobra) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 1
  }
  Remove-Item (Join-Path $Logs 'parar.sinal') -Force -ErrorAction SilentlyContinue
}

function Subir {
  $exe = Join-Path $Destino 'nativo\etiqueta-nativo.exe'
  $ok = $false
  try {
    $acao = New-ScheduledTaskAction -Execute $exe -Argument 'servico' -WorkingDirectory $Destino
    $gatilho = New-ScheduledTaskTrigger -AtLogOn -User ('{0}\{1}' -f $env:USERDOMAIN, $env:USERNAME)
    $quem = New-ScheduledTaskPrincipal -UserId ('{0}\{1}' -f $env:USERDOMAIN, $env:USERNAME) -LogonType Interactive -RunLevel Limited
    $ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $Tarefa -Action $acao -Trigger $gatilho -Principal $quem -Settings $ajustes `
      -Description 'Ponte local das etiquetas térmicas 10x15 (127.0.0.1:9100)' -Force | Out-Null
    Start-ScheduledTask -TaskName $Tarefa
    Remove-Item $Atalho -Force -ErrorAction SilentlyContinue
    $ok = $true
    Passo 'tarefa "ao entrar no Windows" registrada e iniciada'
  } catch {
    Passo ('não deu para registrar a tarefa ({0}); usando atalho na pasta Inicialização' -f $_.Exception.Message)
  }
  if (-not $ok) {
    $sh = New-Object -ComObject WScript.Shell
    $l = $sh.CreateShortcut($Atalho)
    $l.TargetPath = $exe; $l.Arguments = 'servico'; $l.WorkingDirectory = $Destino; $l.WindowStyle = 7
    $l.Save()
    Start-Process -FilePath $exe -ArgumentList 'servico' -WorkingDirectory $Destino -WindowStyle Hidden
    return
  }
  # a tarefa registrou mas não subiu (sessão sem área de trabalho, política da empresa): sobe direto agora;
  # no próximo login a tarefa assume
  for ($i = 0; $i -lt 5; $i++) { if (Processos | Where-Object { $_.Name -eq 'etiqueta-nativo.exe' }) { return }; Start-Sleep -Seconds 1 }
  Passo 'a tarefa não iniciou o supervisor em 5 s; iniciando direto'
  Start-Process -FilePath $exe -ArgumentList 'servico' -WorkingDirectory $Destino -WindowStyle Hidden
}

Passo '---------- instalação ----------'
if (-not (Test-Path (Join-Path $Origem 'src\servidor.js'))) { Passo "ERRO: a versão nova não está em $Origem"; exit 2 }
$versaoNova = (Get-Content (Join-Path $Origem 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
Passo "versão nova: $versaoNova; pasta: $Destino"

# 1. checagem do computador
$build = [Environment]::OSVersion.Version.Build
if ($build -lt 17763) { Passo "ERRO: Windows antigo (build $build); precisa do Windows 10 versão 1809 ou mais novo"; exit 3 }
if (-not [Environment]::Is64BitOperatingSystem) { Passo 'ERRO: este instalador é para Windows de 64 bits'; exit 3 }
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ }
if ($chrome) { Passo '[ok] Google Chrome instalado' } else { Passo '[falta] Google Chrome não encontrado: a extensão (TikTok e Mercado Livre automáticos) precisa dele' }
$bt = Get-PnpDevice -Class Bluetooth -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'OK' }
if ($bt) { Passo '[ok] Bluetooth presente' } else { Passo '[aviso] Bluetooth não encontrado ou desligado: use o cabo USB' }

# 2 e 3. para e faz backup da versão atual
Parar
$backup = $null
if (Test-Path (Join-Path $Destino 'src')) {
  $backup = Join-Path $Destino ('backup-{0}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
  New-Item -ItemType Directory -Force -Path $backup | Out-Null
  Get-ChildItem -Force $Destino | Where-Object { DoPrograma $_ } |
    ForEach-Object { Move-Item -Force $_.FullName (Join-Path $backup $_.Name) }
  Passo "backup da versão anterior em $backup"
}

function Restaurar([string]$motivo) {
  Passo "ERRO: $motivo; voltando para a versão anterior"
  Parar
  Get-ChildItem -Force $Destino | Where-Object { DoPrograma $_ } |
    ForEach-Object { Remove-Item -Recurse -Force $_.FullName }
  if ($backup) {
    Get-ChildItem -Force $backup | ForEach-Object { Move-Item -Force $_.FullName (Join-Path $Destino $_.Name) }
    Remove-Item -Recurse -Force $backup
    Subir
    if ($BancadaRodava) { LigarBancada }
    if (Saude) { Passo 'versão anterior restaurada e no ar' } else { Passo 'ERRO: nem a versão anterior respondeu; veja logs\servico.log e logs\supervisor.log' }
  } else {
    Passo 'não havia versão anterior para restaurar'
  }
  exit 1
}

# 4. copia a versão nova
try {
  Get-ChildItem -Force $Origem | ForEach-Object { Copy-Item -Recurse -Force $_.FullName (Join-Path $Destino $_.Name) }
  if (-not (Test-Path (Join-Path $Destino 'config.json'))) { Copy-Item (Join-Path $Destino 'config.exemplo.json') (Join-Path $Destino 'config.json') }
  foreach ($d in 'recebidos', 'previa') { New-Item -ItemType Directory -Force -Path (Join-Path $Destino $d) | Out-Null }
  Passo 'versão nova copiada'
} catch { Restaurar ('falha ao copiar: {0}' -f $_.Exception.Message) }

# 5. sobe e confere
try { Subir } catch { Restaurar ('falha ao subir: {0}' -f $_.Exception.Message) }
if (-not (Saude)) { Restaurar 'a ponte não respondeu em 55 s' }
Passo ("ponte no ar: http://127.0.0.1:{0}/painel" -f (Porta))

# 11/12/2026: a bancada de vídeo guarda dados dentro da própria pasta (ambiente, modelo, configuração, vídeos,
# login do Drive). Com a versão nova no ar, passa do backup para a pasta nova o que ela ainda não tem.
if ($backup -and (Test-Path (Join-Path $backup 'bancada-video'))) {
  $bvVelha = Join-Path $backup 'bancada-video'; $bvNova = Join-Path $Destino 'bancada-video'
  New-Item -ItemType Directory -Force -Path $bvNova | Out-Null
  $dados = @('.venv', 'modelos', 'videos', 'logs', 'sons', 'config.json', 'token-youtube.json', 'token-drive.json', 'sessao-mac.json',
             'lote-cache.json', 'embalados-pendentes.json') + @(Get-ChildItem -Name -Path $bvVelha -Filter 'client_secret*.json' -ErrorAction SilentlyContinue)
  foreach ($d in $dados) {
    $de = Join-Path $bvVelha $d; $para = Join-Path $bvNova $d
    if (-not (Test-Path $de)) { continue }
    if ((Test-Path $para) -and ((Get-Item $para).PSIsContainer) -and ((Get-Item $de).PSIsContainer)) {
      Get-ChildItem -Force $de | Where-Object { -not (Test-Path (Join-Path $para $_.Name)) } | ForEach-Object { Move-Item -Force $_.FullName (Join-Path $para $_.Name) }
    } elseif (-not (Test-Path $para)) { Move-Item -Force $de $para }
  }
  Passo 'dados da bancada de vídeo mantidos na versão nova'
}
# bancada instalada: garante os atalhos (quem atualiza em silêncio não passa pelo instalar-bancada.ps1)
$abrirBancada = Join-Path $Destino 'scripts\abrir-bancada.ps1'
if ((Test-Path (Join-Path $Destino 'bancada-video\.venv')) -and (Test-Path $abrirBancada)) {
  try { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $abrirBancada -CriarAtalhos -Raiz $Destino | Out-Null } catch { Passo "[aviso] atalhos da bancada: $($_.Exception.Message)" }
}
if ($BancadaRodava) { LigarBancada }

# 14/12/2026: tarefa diária que procura versão nova (windows\atualizar.ps1 -Automatico). Desliga em Configurações.
# Falha aqui não desfaz a instalação. O atualizar.ps1 não tem BOM: é lido como UTF-8, não com -File.
try {
  $script = (Join-Path $Destino 'windows\atualizar.ps1').Replace("'", "''")
  $acao = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((Get-Content -Raw -Encoding UTF8 -LiteralPath ''{0}''))) -Automatico"' -f $script)
  $gatilho = New-ScheduledTaskTrigger -Daily -At '08:00' -RandomDelay (New-TimeSpan -Minutes 30)
  $quem = New-ScheduledTaskPrincipal -UserId ('{0}\{1}' -f $env:USERDOMAIN, $env:USERNAME) -LogonType Interactive -RunLevel Limited
  $ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 5) -MultipleInstances IgnoreNew
  # 17/12/2026: quem instala pode ser a própria tarefa (botão Atualizar do painel); registrar por cima dela no meio
  # da instalação pode encerrá-la. Rodando, fica como está (a definição é a mesma).
  $ja = Get-ScheduledTask -TaskName "$Tarefa - atualizar" -ErrorAction SilentlyContinue
  if ($ja -and $ja.State -eq 'Running') { Passo 'atualização automática já registrada (rodando agora)' } else {
    Register-ScheduledTask -TaskName "$Tarefa - atualizar" -Action $acao -Trigger $gatilho -Principal $quem -Settings $ajustes -Description 'Procura versão nova da Etiqueta Térmica uma vez por dia' -Force | Out-Null
    Passo 'atualização automática registrada (uma vez por dia)'
  }
} catch { Passo ('[aviso] atualização automática não registrada: {0}' -f $_.Exception.Message) }

# limpeza: tira a cópia temporária e guarda só os 3 backups mais novos
Remove-Item -Recurse -Force $Origem -ErrorAction SilentlyContinue
Get-ChildItem -Directory $Destino -Filter 'backup-*' | Sort-Object Name -Descending | Select-Object -Skip 3 | ForEach-Object { Remove-Item -Recurse -Force $_.FullName }

# primeira instalação: abre o assistente de configuração no navegador
$configurado = $false
try { $configurado = [bool](Get-Content (Join-Path $Destino 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json).configurado } catch { }
if (-not $configurado -and -not $SemAbrirPainel) { Start-Process ('http://127.0.0.1:{0}/painel' -f (Porta)) }
Passo 'instalação concluída'
exit 0
