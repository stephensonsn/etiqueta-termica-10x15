#!/bin/bash
# Lê planilhas de vendas já baixadas e guarda o número do pedido de cada envio (busca da Fila).
# Não mexe no lote da Separação. Pode repetir: cada número entra uma vez só. Reinicie a ponte depois.
# uso: bash scripts/aprender-vendas.sh planilha.xlsx [outra.xlsx ...]
set -u
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${ETIQUETA_DADOS:-$HOME/Library/Application Support/EtiquetaTermica}"
PY="${SEPARACAO_PYTHON:-$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3}"
LOG="$DEST/logs/aprender-vendas.log"
diz() { echo "$(date '+%F %T') $*" | tee -a "$LOG"; }
[ -f "$DEST/logs/vendas.json" ] && cp -p "$DEST/logs/vendas.json" "$DEST/logs/vendas.json.bak"
for f in "$@"; do
  (cd "$RAIZ/separacao" && perl -e 'alarm 180; exec @ARGV' "$PY" -c '
import json, sys
from pathlib import Path
from pedidos import extrair_xlsx, importar_documento
v = []
importar_documento(extrair_xlsx(Path(sys.argv[1]).read_bytes()), "x.xlsx", set(), [], v)
print(json.dumps(v))' "$f") 2>>"$LOG" | node -e '
const itens = JSON.parse(require("fs").readFileSync(0, "utf8"));
const v = require(process.argv[1]); v.iniciar(process.argv[2]); v.ligar(itens);
console.log(itens.length + " venda(s) lida(s)");' "$RAIZ/src/vendas.js" "$DEST" >>"$LOG" 2>&1 \
    && diz "ok: $(basename "$f") ($(tail -1 "$LOG"))" || diz "FALHOU: $(basename "$f") (as outras continuam; veja $LOG)"
done
