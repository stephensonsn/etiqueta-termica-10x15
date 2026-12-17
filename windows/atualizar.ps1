# Atualiza a Etiqueta Térmica neste computador Windows para a última versão publicada no GitHub.
# No PowerShell comum (sem administrador), uma linha:
#   irm https://raw.githubusercontent.com/stephensonsn/etiqueta-termica-10x15/main/windows/atualizar.ps1 | iex
#
# Baixa o instalador, confere a soma SHA-256 publicada e instala por cima, em silêncio. Configuração e histórico
# ficam. O backup, a conferência e a volta para a versão anterior são do instalar.ps1. Rodar de novo é seguro:
# já na última versão, não faz nada. Registro em <instalação>\logs\atualizar.log.
# -Automatico: é como a tarefa diária "Etiqueta Termica 10x15 - atualizar" chama (registrada pelo instalar.ps1).
#   Respeita a chave de Configurações (atualizarSozinho), espera a impressora ficar 5 min parada, não mexe com a
#   bancada de vídeo aberta e desiste de uma versão que falhou 2 vezes neste computador.
# 17/12/2026: botão "Atualizar agora" do painel. A ponte grava logs\atualizar-pedido.json e roda a tarefa diária;
#   com o pedido, a chave de Configurações não vale (a pessoa pediu) e a regra das 2 falhas também não, mas a espera
#   pela impressão parada vale. O passo atual vai para logs\atualizar-estado.json (a tela lê). Soma ainda não
#   publicada (404) = nada novo, não é erro.
# Arquivo sem BOM de propósito (o "irm | iex" falha com BOM). -Setup é só para a prova no GitHub.
param([string]$Setup = '', [switch]$Automatico)
function Atualizar-EtiquetaTermica([string]$Setup, [bool]$Automatico) {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $Site = 'https://github.com/stephensonsn/etiqueta-termica-10x15/releases'
  $Inst = Join-Path $env:LOCALAPPDATA 'EtiquetaTermica'
  $Registro = Join-Path $Inst 'logs\atualizar.log'
  New-Item -ItemType Directory -Force -Path (Join-Path $Inst 'logs') | Out-Null
  function Passo([string]$m) { $l = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m; Add-Content -Path $Registro -Value $l -Encoding UTF8; Write-Host $l }
  function Versao { try { return (Get-Content (Join-Path $Inst 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { return '' } }
  function Configuracao { try { return Get-Content (Join-Path $Inst 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $null } }
  function Baixar([string]$url, [string]$para, [int]$limite) {
    for ($i = 1; $i -le 3; $i++) {
      try { Invoke-WebRequest -UseBasicParsing -TimeoutSec $limite -Uri $url -OutFile $para; return } catch {
        $cod = 0; try { $cod = [int]$_.Exception.Response.StatusCode } catch { }
        if ($cod -eq 404) { throw 'SEM-PUBLICACAO' }
        Passo ('tentativa {0} de 3 falhou: {1}' -f $i, $_.Exception.Message)
        if ($i -eq 3) { throw }
        Start-Sleep -Seconds (5 * $i)
      }
    }
  }
  $Falhas = Join-Path $Inst 'logs\atualizar-falhou.json'
  $Pedido = Join-Path $Inst 'logs\atualizar-pedido.json'
  $ArqEstado = Join-Path $Inst 'logs\atualizar-estado.json'
  $peloPainel = Test-Path $Pedido
  function Estado([string]$p, [string]$v, [string]$e) {
    try { Set-Content -Path $ArqEstado -Encoding UTF8 -Value (@{ passo = $p; versao = $v; em = (Get-Date).ToUniversalTime().ToString('o'); erro = $e } | ConvertTo-Json -Compress) } catch { }
  }
  function Falhou { try { return Get-Content $Falhas -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $null } }
  function Porta { $c = Configuracao; if ($c -and $c.porta) { return [int]$c.porta }; return 9100 }
  # por que não dá para atualizar agora ('' = pode)
  function Ocupado {
    # 17/12/2026: a bancada fica aberta o tempo todo; o instalar.ps1 fecha e religa. Só espera se estiver gravando.
    $pb = 8765
    try { $cb = Get-Content (Join-Path $Inst 'bancada-video\config.json') -Raw -Encoding UTF8 | ConvertFrom-Json; if ($cb.pagina_porta) { $pb = [int]$cb.pagina_porta } } catch { }
    try { $eb = Invoke-RestMethod -TimeoutSec 5 -Uri ('http://127.0.0.1:{0}/api/estado' -f $pb); if ($eb.agora.gravando) { return 'bancada de vídeo gravando um pacote' } } catch { }
    try { $e = Invoke-RestMethod -TimeoutSec 10 -Uri ('http://127.0.0.1:{0}/api/estado' -f (Porta)) } catch { return '' } # ponte fora do ar: nada imprimindo
    foreach ($q in @($e.pedidos)) {
      if ($q.estado -eq 'enviando') { return 'etiqueta saindo' }
      if ($q.impressaEm -and ((Get-Date).ToUniversalTime() - ([datetime]$q.impressaEm).ToUniversalTime()).TotalMinutes -lt 5) { return 'etiqueta impressa há menos de 5 min' }
    }
    return ''
  }
  $instalando = $false
  $pasta = Join-Path ([IO.Path]::GetTempPath()) ('etiqueta-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $pasta | Out-Null
  try {
    $antes = Versao
    if ($Automatico) {
      $c = Configuracao
      if (-not $antes) { return }
      if ($c -and $c.atualizarSozinho -eq $false -and -not $peloPainel) { Passo 'atualização automática desligada em Configurações; nada a fazer'; return }
    }
    Passo ('versão instalada: {0}{1}' -f $(if ($antes) { $antes } else { 'nenhuma' }), $(if ($peloPainel) { ' (pedido pelo painel)' } else { '' }))
    Estado 'procurando' '' ''
    if ($Setup) {
      $exe = $Setup
      if ((Split-Path -Leaf $exe) -notmatch '^EtiquetaTermica-Setup-(\d+\.\d+\.\d+)\.exe$') { throw 'nome do instalador inesperado' }
      $nova = $Matches[1]
    } else {
      $soma = Join-Path $pasta 'soma.txt'
      try { Baixar "$Site/latest/download/SHA256-windows.txt" $soma 60 } catch {
        if ($_.Exception.Message -eq 'SEM-PUBLICACAO') { Passo 'ainda não há versão do Windows publicada; nada a fazer'; Estado 'nada' $antes ''; return }
        throw
      }
      if ((Get-Content $soma -Raw) -notmatch '([0-9a-fA-F]{64})\s+\*?EtiquetaTermica-Setup-(\d+\.\d+\.\d+)\.exe') { throw 'soma da versão nova não reconhecida' }
      $esperada = $Matches[1]; $nova = $Matches[2]
      if ($antes -and [version]$antes -ge [version]$nova) { Passo "já está na última versão ($antes); nada a fazer"; Estado 'nada' $antes ''; return }
      $f = Falhou
      if ($Automatico -and -not $peloPainel -and $f -and $f.versao -eq $nova -and [int]$f.vezes -ge 2) { Passo "a versão $nova já falhou $($f.vezes) vezes neste computador; fica na $antes até sair outra"; return }
      $exe = Join-Path $pasta "EtiquetaTermica-Setup-$nova.exe"
      Passo "baixando a versão $nova"
      Estado 'baixando' $nova ''
      Baixar "$Site/download/v$nova/EtiquetaTermica-Setup-$nova.exe" $exe 900
      Estado 'conferindo' $nova ''
      if ((Get-FileHash $exe -Algorithm SHA256).Hash -ne $esperada) { throw 'a soma do arquivo baixado não confere; nada foi instalado' }
      Passo 'soma conferida'
    }
    if ($Automatico) {
      $limite = (Get-Date).AddHours(3)
      while ($motivo = Ocupado) {
        Estado 'esperando' $nova ''
        if ((Get-Date) -gt $limite) { Passo "3 h sem uma pausa ($motivo); fica para amanhã"; Estado 'adiado' $nova $motivo; return }
        Start-Sleep -Seconds 60
      }
    }
    $instalando = $true
    Estado 'instalando' $nova ''
    Passo "instalando a versão $nova (até 10 minutos; a impressão para por cerca de 1 minuto)"
    $p = Start-Process -FilePath $exe -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -PassThru
    $null = $p.Handle
    if (-not $p.WaitForExit(600000)) { throw 'o instalador passou de 10 minutos; veja logs\instalar.log antes de tentar de novo' }
    $porta = Porta
    $noAr = $false
    for ($i = 1; $i -le 8 -and -not $noAr; $i++) {
      try { $noAr = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "http://127.0.0.1:$porta/saude").StatusCode -eq 200 } catch { Start-Sleep -Seconds $i }
    }
    if ((Versao) -ne $nova -or -not $noAr) { throw ('não atualizou (código {0}; versão {1}; no ar: {2}); veja logs\instalar.log' -f $p.ExitCode, (Versao), $noAr) }
    Passo "pronto: versão $nova no ar"
    Estado 'pronto' $nova ''
    Remove-Item $Falhas -Force -ErrorAction SilentlyContinue
    $c = Configuracao
    $tt = $c -and $c.automacao -and $c.automacao.ligado -and $c.automacao.lojas.tiktok
    Passo ('impressão automática do TikTok: {0} (muda em Configurações, no painel http://127.0.0.1:{1}/configuracoes)' -f $(if ($tt) { 'LIGADA' } else { 'desligada' }), $porta)
  } catch {
    Passo ('ERRO: {0}' -f $_.Exception.Message)
    Estado 'erro' $nova $(if ($instalando) { 'a versão {0} não instalou; continua na {1}' -f $nova, (Versao) } else { $_.Exception.Message })
    if ($instalando -and $nova) {
      $f = Falhou; $vezes = if ($f -and $f.versao -eq $nova) { [int]$f.vezes + 1 } else { 1 }
      Set-Content -Path $Falhas -Encoding UTF8 -Value (@{ versao = $nova; vezes = $vezes } | ConvertTo-Json -Compress)
    }
    if ($Setup) { throw }
  } finally { Remove-Item -Recurse -Force $pasta -ErrorAction SilentlyContinue; Remove-Item -Force $Pedido -ErrorAction SilentlyContinue }
}
Atualizar-EtiquetaTermica $Setup $Automatico.IsPresent
