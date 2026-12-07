#!/bin/bash
# Assina o conector Bluetooth instalado com o certificado local fixo (se existir) e reinicia o serviço.
# Sem certificado, assina "ad hoc" como antes (o macOS pode pedir a permissão de Bluetooth de novo).
set -uo pipefail
NOME="EtiquetaTermica Local"
RAIZ="$HOME/Library/Application Support/EtiquetaTermica"
BIN="$RAIZ/conector-bluetooth/conector-bluetooth"
LOG="$RAIZ/logs/certificado.log"
log() { echo "$(date '+%F %T') $*" | tee -a "$LOG"; }
if security find-identity -p codesigning | grep -q "\"$NOME\""; then ID="$NOME"; else ID="-"; log "sem certificado local; assinando ad hoc"; fi
codesign -f -s "$ID" -i br.local.etiqueta-ml.conector-bluetooth "$BIN" && log "conector assinado com: $ID"
launchctl kickstart -k "gui/$(id -u)/br.local.etiqueta-ml.bluetooth" && log "conector reiniciado"
