# Atualiza a Etiqueta Térmica neste computador Windows para a última versão publicada no GitHub.
# No PowerShell comum (sem administrador), uma linha:
#   irm https://raw.githubusercontent.com/stephensonsn/etiqueta-termica-10x15/main/windows/atualizar.ps1 | iex
#
# Baixa o instalador, confere a soma SHA-256 publicada e instala por cima, em silêncio. Configuração e histórico
# ficam. O backup, a conferência e a volta para a versão anterior são do instalar.ps1. Rodar de novo é seguro:
# já na última versão, não faz nada. Registro em <instalação>\logs\atualizar.log.
# Arquivo sem BOM de propósito (o "irm | iex" falha com BOM). -Setup é só para a prova no GitHub.
param([string]$Setup = '')
function Atualizar-EtiquetaTermica([string]$Setup) {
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
        Passo ('tentativa {0} de 3 falhou: {1}' -f $i, $_.Exception.Message)
        if ($i -eq 3) { throw }
        Start-Sleep -Seconds (5 * $i)
      }
    }
  }
  $pasta = Join-Path ([IO.Path]::GetTempPath()) ('etiqueta-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $pasta | Out-Null
  try {
    $antes = Versao
    Passo ('versão instalada: {0}' -f $(if ($antes) { $antes } else { 'nenhuma' }))
    if ($Setup) {
      $exe = $Setup
      if ((Split-Path -Leaf $exe) -notmatch '^EtiquetaTermica-Setup-(\d+\.\d+\.\d+)\.exe$') { throw 'nome do instalador inesperado' }
      $nova = $Matches[1]
    } else {
      $soma = Join-Path $pasta 'soma.txt'
      Baixar "$Site/latest/download/SHA256-windows.txt" $soma 60
      if ((Get-Content $soma -Raw) -notmatch '([0-9a-fA-F]{64})\s+\*?EtiquetaTermica-Setup-(\d+\.\d+\.\d+)\.exe') { throw 'soma da versão nova não reconhecida' }
      $esperada = $Matches[1]; $nova = $Matches[2]
      if ($antes -and [version]$antes -ge [version]$nova) { Passo "já está na última versão ($antes); nada a fazer"; return }
      $exe = Join-Path $pasta "EtiquetaTermica-Setup-$nova.exe"
      Passo "baixando a versão $nova"
      Baixar "$Site/download/v$nova/EtiquetaTermica-Setup-$nova.exe" $exe 900
      if ((Get-FileHash $exe -Algorithm SHA256).Hash -ne $esperada) { throw 'a soma do arquivo baixado não confere; nada foi instalado' }
      Passo 'soma conferida'
    }
    Passo "instalando a versão $nova (até 10 minutos; a impressão para por cerca de 1 minuto)"
    $p = Start-Process -FilePath $exe -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -PassThru
    $null = $p.Handle
    if (-not $p.WaitForExit(600000)) { throw 'o instalador passou de 10 minutos; veja logs\instalar.log antes de tentar de novo' }
    $c = Configuracao
    $porta = if ($c -and $c.porta) { [int]$c.porta } else { 9100 }
    $noAr = $false
    for ($i = 1; $i -le 8 -and -not $noAr; $i++) {
      try { $noAr = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "http://127.0.0.1:$porta/saude").StatusCode -eq 200 } catch { Start-Sleep -Seconds $i }
    }
    if ((Versao) -ne $nova -or -not $noAr) { throw ('não atualizou (código {0}; versão {1}; no ar: {2}); veja logs\instalar.log' -f $p.ExitCode, (Versao), $noAr) }
    Passo "pronto: versão $nova no ar"
    $c = Configuracao
    $tt = $c -and $c.automacao -and $c.automacao.ligado -and $c.automacao.lojas.tiktok
    Passo ('impressão automática do TikTok: {0} (muda em Configurações, no painel http://127.0.0.1:{1}/configuracoes)' -f $(if ($tt) { 'LIGADA' } else { 'desligada' }), $porta)
  } catch {
    Passo ('ERRO: {0}' -f $_.Exception.Message)
    if ($Setup) { throw }
  } finally { Remove-Item -Recurse -Force $pasta -ErrorAction SilentlyContinue }
}
Atualizar-EtiquetaTermica $Setup
