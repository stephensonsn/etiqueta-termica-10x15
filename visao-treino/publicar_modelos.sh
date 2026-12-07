#!/bin/bash
# Publica os modelos da visão na bancada (07/12/2026): saida/visao-detector.onnx, visao-ident.onnx,
# catalogo.npz e catalogo-nomes.json -> <bancada>/modelos e <bancada>/dados-visao.
# Backup datado antes; confere a bancada depois (carrega a visão com os modelos novos); falhou: volta o backup.
# Log com data e hora em logs/publicar_modelos.log. Rodar de novo é seguro (só copia o que mudou).
# Uso:
#   bash publicar_modelos.sh                      # bancada neste computador (../bancada-video)
#   bash publicar_modelos.sh usuario@192.168.x.y:/caminho/bancada-video   # bancada na rede (scp, com chave)
set -u
AQUI="$(cd "$(dirname "$0")" && pwd)"
DESTINO="${1:-$AQUI/../bancada-video}"
LOG="$AQUI/logs/publicar_modelos.log"
mkdir -p "$AQUI/logs"
passo() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG"; }
SAIDA="$AQUI/saida"
for f in visao-detector.onnx visao-ident.onnx catalogo.npz; do
  [ -f "$SAIDA/$f" ] || { passo "ERRO: falta $SAIDA/$f (rode treinar_detector.py, exportar_identificador.py e gerar_catalogo.py)"; exit 1; }
done
CARIMBO=$(date '+%Y%m%d-%H%M%S')

if [[ "$DESTINO" == *:* ]]; then
  HOST="${DESTINO%%:*}"; PASTA="${DESTINO#*:}"
  tentar() { local n=1 espera=3; until "$@"; do [ $n -ge 4 ] && return 1; passo "falhou ($n), nova tentativa em ${espera}s"; sleep $espera; n=$((n+1)); espera=$((espera*2)); done; }
  passo "backup na bancada $HOST"
  tentar ssh -o ConnectTimeout=10 "$HOST" "cd '$PASTA' && mkdir -p modelos dados-visao backup-visao-$CARIMBO && cp -p modelos/visao-*.onnx dados-visao/catalogo* backup-visao-$CARIMBO/ 2>/dev/null; true" || { passo "ERRO: sem acesso a $HOST"; exit 1; }
  # prazo pelo volume: 60 s + 1 s por MB
  MB=$(du -cm "$SAIDA"/visao-*.onnx "$SAIDA"/catalogo* | tail -1 | cut -f1)
  passo "copiando ${MB} MB"
  tentar timeout $((60 + MB)) scp -q "$SAIDA"/visao-detector.onnx "$SAIDA"/visao-ident.onnx "$HOST:$PASTA/modelos/" \
    && tentar timeout 60 scp -q "$SAIDA"/catalogo.npz "$SAIDA"/catalogo-nomes.json "$HOST:$PASTA/dados-visao/" || { passo "ERRO na cópia"; exit 1; }
  if ssh "$HOST" "cd '$PASTA' && timeout 60 .venv/bin/python -c 'import comum, visao, logging; v=visao.Visao(comum.carregar_config(), logging.getLogger(\"t\"), em_fio=False); assert v.ligada and v.identificador'"; then
    passo "bancada $HOST carregou os modelos novos (reinicie a bancada para usar)"
  else
    passo "ERRO: a bancada não carregou os modelos; voltando o backup"
    ssh "$HOST" "cd '$PASTA' && cp -p backup-visao-$CARIMBO/visao-*.onnx modelos/ 2>/dev/null; cp -p backup-visao-$CARIMBO/catalogo* dados-visao/ 2>/dev/null; true"
    exit 1
  fi
  exit 0
fi

cd "$DESTINO" || { passo "ERRO: pasta $DESTINO não existe"; exit 1; }
mkdir -p modelos dados-visao "backup-visao-$CARIMBO"
cp -p modelos/visao-*.onnx dados-visao/catalogo* "backup-visao-$CARIMBO/" 2>/dev/null
mudou=0
for f in visao-detector.onnx visao-ident.onnx; do cmp -s "$SAIDA/$f" "modelos/$f" || { cp -p "$SAIDA/$f" "modelos/$f"; mudou=1; }; done
for f in catalogo.npz catalogo-nomes.json; do [ -f "$SAIDA/$f" ] && { cmp -s "$SAIDA/$f" "dados-visao/$f" || { cp -p "$SAIDA/$f" "dados-visao/$f"; mudou=1; }; }; done
[ $mudou = 0 ] && { passo "modelos já iguais; nada a fazer"; rm -rf "backup-visao-$CARIMBO"; exit 0; }
if timeout 60 .venv/bin/python -c 'import comum, visao, logging; v=visao.Visao(comum.carregar_config(), logging.getLogger("t"), em_fio=False); assert v.ligada and v.identificador'; then
  passo "modelos publicados em $DESTINO (backup em backup-visao-$CARIMBO; reinicie a bancada para usar)"
else
  passo "ERRO: a bancada não carregou os modelos; voltando o backup"
  cp -p "backup-visao-$CARIMBO"/visao-*.onnx modelos/ 2>/dev/null; cp -p "backup-visao-$CARIMBO"/catalogo* dados-visao/ 2>/dev/null
  exit 1
fi
