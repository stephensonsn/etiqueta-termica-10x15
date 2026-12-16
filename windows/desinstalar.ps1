# Para a Etiqueta Térmica 10x15 e tira a partida automática. Chamado pelo desinstalador do Inno Setup
# antes de apagar os arquivos. Com -ApagarDados apaga também configuração, histórico e backups.
# Log com data e hora em %TEMP%\etiqueta-termica-desinstalar.log (a pasta do programa vai embora).
param(
  [string]$Destino = (Join-Path $env:LOCALAPPDATA 'EtiquetaTermica'),
  [switch]$ApagarDados
)
$ErrorActionPreference = 'Continue'
$Registro = Join-Path $env:TEMP 'etiqueta-termica-desinstalar.log'
function Passo([string]$msg) { Add-Content -Path $Registro -Value ('{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) -Encoding UTF8 }
$Tarefa = 'Etiqueta Termica 10x15'
Passo "desinstalando de $Destino"

try { Stop-ScheduledTask -TaskName $Tarefa -ErrorAction SilentlyContinue } catch { }
$logs = Join-Path $Destino 'logs'
if (Test-Path $logs) { Set-Content -Path (Join-Path $logs 'parar.sinal') -Value (Get-Date -Format o) }
$raiz = [IO.Path]::GetFullPath($Destino).TrimEnd('\') + '\'
function Processos {
  Get-CimInstance Win32_Process -Filter "Name='etiqueta-nativo.exe' OR Name='node.exe' OR Name='SumatraPDF.exe'" |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($raiz, [StringComparison]::OrdinalIgnoreCase) }
}
for ($i = 0; $i -lt 15; $i++) { if (-not (Processos)) { break }; Start-Sleep -Seconds 1 }
foreach ($p in @(Processos)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; Passo "encerrado o processo $($p.ProcessId)" }

try { Unregister-ScheduledTask -TaskName $Tarefa -Confirm:$false -ErrorAction Stop; Passo 'tarefa removida' } catch { Passo 'sem tarefa para remover' }
try { Unregister-ScheduledTask -TaskName "$Tarefa - atualizar" -Confirm:$false -ErrorAction Stop; Passo 'tarefa de atualização removida' } catch { }
$Inicio = [Environment]::GetFolderPath('Startup')
if (-not $Inicio) { $Inicio = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup' }
Remove-Item (Join-Path $Inicio 'Etiqueta Termica 10x15.lnk') -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $Inicio 'Bancada de video.lnk') -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Bancada de video.lnk') -Force -ErrorAction SilentlyContinue
$bvRaiz = [IO.Path]::GetFullPath((Join-Path $Destino 'bancada-video')).TrimEnd('\') + '\'
foreach ($q in @(Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($bvRaiz, [StringComparison]::OrdinalIgnoreCase) -ge 0 })) {
  Stop-Process -Id $q.ProcessId -Force -ErrorAction SilentlyContinue; Passo "bancada de vídeo encerrada ($($q.ProcessId))"
}

# programa: tudo menos dados, backups e o desinstalador do Inno (que se apaga sozinho no fim)
$preservar = @('config.json', 'logs', 'recebidos', 'previa')
Get-ChildItem -Force $Destino -ErrorAction SilentlyContinue |
  Where-Object { ($preservar -notcontains $_.Name) -and ($_.Name -notlike 'backup-*') -and ($_.Name -notlike 'unins*') } |
  ForEach-Object { Remove-Item -Recurse -Force $_.FullName -ErrorAction SilentlyContinue }
Passo 'programa removido'

if ($ApagarDados) {
  foreach ($d in 'config.json', 'logs', 'recebidos', 'previa') { Remove-Item -Recurse -Force (Join-Path $Destino $d) -ErrorAction SilentlyContinue }
  Get-ChildItem -Directory $Destino -Filter 'backup-*' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
  Passo 'configuração, histórico e backups apagados'
} else {
  Passo 'configuração e histórico mantidos (reinstalar aproveita)'
}
Passo 'pronto'
exit 0
