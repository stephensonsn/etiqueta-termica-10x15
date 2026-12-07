#!/usr/bin/env bash
# Instala a bancada de vídeo (Linux, TV box com Armbian, Mac). Pode rodar de novo: só completa o que falta.
set -euo pipefail
cd "$(dirname "$0")"
LOG="logs/instalar.log"; mkdir -p logs modelos
registra() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG"; }

PY=""
for c in python3.12 python3.11 python3.10 python3; do command -v "$c" >/dev/null 2>&1 && { PY="$c"; break; }; done
[ -n "$PY" ] || { registra "ERRO: instale o Python 3.10 a 3.12"; exit 1; }
registra "Python: $($PY --version)"

[ -d .venv ] || $PY -m venv .venv
tenta() { local n=1; until "$@"; do [ $n -ge 4 ] && return 1; registra "falhou, nova tentativa em $((n*10)) s"; sleep $((n*10)); n=$((n+1)); done; }
tenta .venv/bin/pip install -q --upgrade pip
tenta .venv/bin/pip install -q -r requirements.txt
registra "pacotes instalados"

MOD=modelos/hand_landmarker.task
if [ ! -s "$MOD" ]; then
  tenta curl -fsSL --max-time 300 -o "$MOD.tmp" \
    https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task
  mv "$MOD.tmp" "$MOD"
  registra "modelo de mãos baixado"
fi
[ -f config.json ] || { cp config.exemplo.json config.json; registra "config.json criado a partir do exemplo"; }
.venv/bin/python bancada.py cameras | tee -a "$LOG"
registra "pronto. Para rodar:  .venv/bin/python bancada.py"
