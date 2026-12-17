#!/bin/bash
# Instalador da Etiqueta Térmica 10x15 para macOS. Dê dois cliques.
# Copia o programa para a sua pasta de usuário e liga os serviços (não pede senha de administrador).
set -euo pipefail
AQUI="$(cd "$(dirname "$0")" && pwd)"
DEST="${DEST:-$HOME/Library/Application Support/EtiquetaTermica}"
# ---------- checagem do computador: o que tem, o que falta e como resolver ----------
ok()    { echo "  [ok]    $*"; }
falta() { echo "  [falta] $*"; FALTAS=$((FALTAS + 1)); }
FALTAS=0
echo "Checando este computador..."
VER="$(sw_vers -productVersion 2>/dev/null || echo 0)"
[ "${VER%%.*}" -ge 12 ] 2>/dev/null && ok "macOS $VER" || falta "macOS $VER é antigo: este instalador precisa do macOS 12 ou mais novo"
ARQ="$(uname -m)"; [ "$ARQ" = "arm64" ] || ARQ="x64"
if [ -x "$AQUI/runtime/$ARQ/node" ]; then ok "Node.js já vem no instalador"
elif curl -fsI --max-time 15 https://nodejs.org/dist/ >/dev/null 2>&1; then ok "Node.js será baixado do site oficial durante a instalação (conferido pela soma SHA-256)"
else falta "Sem internet para baixar o Node.js: conecte e rode o instalador de novo"; fi
if lipo -archs "$AQUI/app/conector-bluetooth/conector-bluetooth" 2>/dev/null | grep -qw "$(uname -m)"; then ok "Conector Bluetooth pronto para este Mac"
elif command -v swiftc >/dev/null 2>&1; then ok "Conector Bluetooth será compilado agora"
else falta "Bluetooth sem navegador indisponível neste Mac: use o cabo, ou o Bluetooth pelo Google Chrome (o painel explica)"; fi
[ -d "/Applications/Google Chrome.app" ] && ok "Google Chrome instalado (usado para escolher a impressora Bluetooth)" || falta "Google Chrome não encontrado: só é preciso para Bluetooth. Baixe em https://www.google.com/chrome"
lpstat -r >/dev/null 2>&1 && ok "Sistema de impressão do macOS ativo" || falta "Sistema de impressão do macOS parado: reinicie o computador"
TEM_DRIVER=0
if [ -e /Library/Printers/LabelPOS/rastertodlabel ] || ls /Library/Printers/PPDs/Contents/Resources/Label_TSPL* >/dev/null 2>&1; then
  TEM_DRIVER=1; ok "Driver do fabricante já instalado"
else
  ok "Driver do fabricante: vai ser oferecido no fim (as etiquetas imprimem sem ele; serve para imprimir de outros programas)"
fi
TEM_BANCADA=0
if [ -x "$DEST/bancada-video/.venv/bin/python" ] && "$DEST/bancada-video/.venv/bin/python" -c 'import cv2, mediapipe, zxingcpp' >/dev/null 2>&1; then
  TEM_BANCADA=1; ok "Bancada de vídeo (câmera) já instalada"
else
  ok "Bancada de vídeo (câmera): vai ser oferecida no fim (cerca de 300 MB)"
fi
[ "$FALTAS" -eq 0 ] && echo "Tudo certo para instalar." || echo "$FALTAS item(ns) acima pedem atenção; a instalação continua com o que está disponível."
echo
echo "Instalando em: $DEST"
mkdir -p "$DEST"
# atualiza o programa sem apagar a sua configuração
# 11/12/2026: os dados da bancada de vídeo (ambiente, modelo, configuração, vídeos, login do Drive) também ficam
rsync -a --delete --exclude /config.json --exclude /logs --exclude /recebidos --exclude /previa --exclude /runtime --exclude /cache \
  --exclude '/bancada-video/.venv' --exclude '/bancada-video/modelos/*.task' --exclude /bancada-video/config.json --exclude /bancada-video/videos \
  --exclude /bancada-video/logs --exclude /bancada-video/sons --exclude '/bancada-video/token-*.json' --exclude '/bancada-video/client_secret*.json' \
  --exclude /bancada-video/sessao-mac.json --exclude /bancada-video/lote-cache.json --exclude /bancada-video/embalados-pendentes.json \
  "$AQUI/app/" "$DEST/"
ARQ="$(uname -m)"; [ "$ARQ" = "arm64" ] || ARQ="x64"
mkdir -p "$DEST/runtime"
if [ -x "$AQUI/runtime/$ARQ/node" ]; then cp -p "$AQUI/runtime/$ARQ/node" "$DEST/runtime/node"
else bash "$DEST/baixar-node.sh" "$DEST/runtime" >/dev/null || { echo "Não deu para baixar o Node.js. Confira a internet e rode o instalador de novo."; exit 1; }; fi
# o macOS marca o que vem da internet; sem tirar a marca os serviços não sobem
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true
# conector Bluetooth pronto só serve se for da arquitetura deste Mac; senão o instalador tenta compilar
lipo -archs "$DEST/conector-bluetooth/conector-bluetooth" 2>/dev/null | grep -qw "$(uname -m)" || rm -f "$DEST/conector-bluetooth/conector-bluetooth"
chmod +x "$DEST/instalar.sh" "$DEST/runtime/node" "$DEST/conector-bluetooth/conector-bluetooth" 2>/dev/null || true
# Python com ReportLab da separação (checklist A4): vem pronto no instalador, um por arquitetura
if [ -f "$AQUI/python/python-$ARQ.tar.gz" ]; then
  rm -rf "$DEST/runtime/python" && tar -xzf "$AQUI/python/python-$ARQ.tar.gz" -C "$DEST/runtime" \
    && xattr -dr com.apple.quarantine "$DEST/runtime/python" 2>/dev/null || true
  "$DEST/runtime/python/bin/python3" -c 'import reportlab' 2>/dev/null && echo "  [ok]    Separação (checklist A4) pronta" \
    || echo "  [falta] O Python da separação não abriu; a impressão funciona, o checklist A4 não"
fi
NODE="$DEST/runtime/node" bash "$DEST/instalar.sh"
# opcionais (11/12/2026): Sim já escolhido; Enter ou 30 s sem resposta = sim. Falha aqui não desfaz a instalação.
# SEM_PERGUNTAS=1 (17/12/2026): atualização pelo painel ou automática; não instala opcionais nem abre o Chrome
sim() { [ "${SEM_PERGUNTAS:-}" = 1 ] && return 1; local r=""; read -r -t 30 -p "$1 [S/n] " r </dev/tty 2>/dev/null || echo; case "$r" in [nN]*) return 1;; *) return 0;; esac; }
echo
if [ "$TEM_BANCADA" = 0 ] && sim "Instalar a bancada de vídeo da embalagem (câmera, baixa cerca de 300 MB)?"; then
  bash "$DEST/scripts/instalar-bancada.sh" "$DEST" \
    && echo "  [ok]    Bancada de vídeo pronta" \
    || echo "  [falta] A bancada não terminou (a impressão não é afetada). Veja $DEST/logs/instalar-bancada.log e rode de novo: bash \"$DEST/scripts/instalar-bancada.sh\""
fi
if [ "$TEM_DRIVER" = 0 ] && sim "Instalar o driver do fabricante da impressora (o macOS pede a sua senha)?"; then
  bash "$DEST/driver-mac/baixar-driver-fabricante.sh" \
    || echo "  [falta] O driver não foi instalado (as etiquetas imprimem sem ele). Depois: painel > Impressora > Driver do fabricante"
fi
# extensão do Chrome: automação do TikTok e do Mercado Livre (emite a NF-e e imprime sozinho)
EXT="$DEST/extensao-chrome"
if [ "${SEM_PERGUNTAS:-}" != 1 ] && [ -d "/Applications/Google Chrome.app" ] && [ -f "$EXT/manifest.json" ]; then
  echo
  echo "Falta um passo no Chrome (uma vez só), para a impressão automática do TikTok e do Mercado Livre:"
  echo "  1. Na página que abriu, ligue 'Modo do desenvolvedor' (canto superior direito)."
  echo "  2. Clique em 'Carregar sem compactação' e escolha a pasta que abriu no Finder (extensao-chrome)."
  echo "  3. Em Detalhes da extensão > Acesso ao site, escolha 'Em todos os sites'."
  echo "  Depois disso ela se atualiza sozinha a cada nova versão."
  open -R "$EXT/manifest.json" 2>/dev/null || true
  open -a "Google Chrome" "chrome://extensions" 2>/dev/null || true
fi
echo
echo "Pronto. O painel abre no navegador: escolha a conexão e imprima a etiqueta de teste."
echo "Pode fechar esta janela."
