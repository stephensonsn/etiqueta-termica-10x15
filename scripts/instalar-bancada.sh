#!/bin/bash
# Instala os pré-requisitos da bancada de vídeo (câmera) no Mac ou no Linux (11/12/2026).
# Usa o Python que vem no instalador (runtime/python); sem ele, um python3.10-3.12 do sistema.
#
# Uso: bash scripts/instalar-bancada.sh [pasta-da-instalação]   (padrão: a pasta acima deste script)
#
# - Log com data e hora em <pasta>/logs/instalar-bancada.log.
# - Instala num .venv.novo e só troca pelo .venv no fim: se falhar, o .venv anterior fica como estava.
# - Idempotente: pacotes que já abrem e modelo com a soma certa não são baixados de novo.
# - pip e download: até 3 tentativas com espera crescente; tempo máximo pelo número de pacotes.
set -uo pipefail
RAIZ="$(cd "${1:-$(dirname "$0")/..}" && pwd)"
BV="$RAIZ/bancada-video"
mkdir -p "$RAIZ/logs" "$BV/modelos"
LOG="$RAIZ/logs/instalar-bancada.log"
passo() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG"; }
falhar() { passo "ERRO: $*"; rm -rf "$BV/.venv.novo"; exit 1; }

MODELO_URL="https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
MODELO_SHA="fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1"
TESTE='import cv2, numpy, mediapipe, zxingcpp, PIL, imageio_ffmpeg, qrcode'

[ -f "$BV/requirements.txt" ] || falhar "não achei $BV/requirements.txt"
passo "bancada de vídeo em $BV"

# roda um comando com tempo máximo (o macOS não tem o comando timeout)
com_tempo() {
  local seg="$1"; shift
  "$@" >>"$LOG" 2>&1 & local pid=$!
  # o vigia não herda a saída (senão quem lê a saída do script espera o sleep acabar)
  ( sleep "$seg"; kill -TERM "$pid" 2>/dev/null ) >/dev/null 2>&1 & local vigia=$!
  wait "$pid"; local r=$?
  pkill -P "$vigia" 2>/dev/null; kill "$vigia" 2>/dev/null; wait "$vigia" 2>/dev/null
  return $r
}
tenta() { # tenta <segundos> comando...
  local seg="$1"; shift; local n=1
  until com_tempo "$seg" "$@"; do
    [ $n -ge 3 ] && return 1
    passo "falhou (tentativa $n), nova tentativa em $((n * 15)) s"; sleep $((n * 15)); n=$((n + 1))
  done
}

# 1. pacotes
PACOTES="$(grep -vE '^\s*(#|$)|^pytest' "$BV/requirements.txt")"
N="$(printf '%s\n' "$PACOTES" | wc -l | tr -d ' ')"
TEMPO=$((600 + N * 120)); [ $TEMPO -gt 3600 ] && TEMPO=3600
if [ -x "$BV/.venv/bin/python" ] && "$BV/.venv/bin/python" -c "$TESTE" >/dev/null 2>&1; then
  passo "pacotes já instalados: nada a baixar"
else
  PY=""
  for c in "$RAIZ/runtime/python/bin/python3" python3.12 python3.11 python3.10 python3; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(not (3,10) <= sys.version_info[:2] <= (3,12))' 2>/dev/null; then PY="$c"; break; fi
  done
  [ -n "$PY" ] || falhar "sem Python 3.10 a 3.12 (o instalador traz um em runtime/python)"
  passo "Python: $("$PY" --version 2>&1) ($PY); $N pacotes, tempo máximo ${TEMPO} s"
  rm -rf "$BV/.venv.novo"
  # o Python embutido pode vir sem ensurepip: o venv usa o pip dele (--system-site-packages)
  "$PY" -m venv "$BV/.venv.novo" >>"$LOG" 2>&1 \
    || "$PY" -m venv --without-pip --system-site-packages "$BV/.venv.novo" >>"$LOG" 2>&1 \
    || falhar "não criei o ambiente da bancada"
  NPY="$BV/.venv.novo/bin/python"
  tenta "$TEMPO" "$NPY" -m pip install --disable-pip-version-check --only-binary=:all: $PACOTES \
    || falhar "pip não instalou os pacotes (veja acima no log; confira a internet e rode de novo)"
  "$NPY" -c "$TESTE" >>"$LOG" 2>&1 || falhar "pacotes instalados, mas não abrem neste computador"
  rm -rf "$BV/.venv.antigo"; [ -d "$BV/.venv" ] && mv "$BV/.venv" "$BV/.venv.antigo"
  mv "$BV/.venv.novo" "$BV/.venv" && rm -rf "$BV/.venv.antigo"
  passo "pacotes instalados e conferidos"
fi

# 2. modelo das mãos (MediaPipe), versão fixa conferida pela soma
MOD="$BV/modelos/hand_landmarker.task"
soma() { shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1; }
if [ "$(soma "$MOD")" = "$MODELO_SHA" ]; then
  passo "modelo das mãos já baixado"
else
  tenta 300 curl -fsSL --retry 2 -o "$MOD.tmp" "$MODELO_URL" || falhar "não baixei o modelo das mãos"
  [ "$(soma "$MOD.tmp")" = "$MODELO_SHA" ] || { rm -f "$MOD.tmp"; falhar "a soma do modelo das mãos não confere"; }
  mv "$MOD.tmp" "$MOD"; passo "modelo das mãos baixado e conferido"
fi

# 3. configuração inicial (nunca sobrescreve a existente)
[ -f "$BV/config.json" ] || { cp "$BV/config.exemplo.json" "$BV/config.json"; passo "config.json criado a partir do exemplo"; }
passo "bancada pronta. Para abrir: \"$BV/.venv/bin/python\" \"$BV/bancada.py\""
