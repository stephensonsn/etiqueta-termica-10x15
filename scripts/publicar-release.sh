#!/bin/bash
# Sobe arquivos para uma release do GitHub sem cair no "HTTP 408 Upload body timed out" do `gh release upload`
# (03/12/2026: o DMG de 79 MB caiu 3 vezes). Envia com curl, que acusa conexão parada em vez de esperar
# para sempre, com tempo máximo proporcional ao tamanho.
#   - Log com data e hora em logs/publicar-release.log.
#   - Tempo por tentativa: 120 s + 60 s por MB (teto 2 h). Parada (menos de 2 KB/s por 90 s) = nova tentativa.
#   - Até 6 tentativas com espera crescente (15, 30, 60, 120, 240 s).
#   - Envio que falhou: apaga o pedaço que ficou na release antes de tentar de novo (nunca duplica).
#   - Idempotente: arquivo já na release com o mesmo tamanho é pulado.
#   - A release fica como rascunho até todos os arquivos subirem; só então é publicada (PUBLICAR=0 não publica).
# Uso: bash scripts/publicar-release.sh <tag> <arquivo> [arquivo...]
set -uo pipefail
REPO="${REPO:-stephensonsn/etiqueta-termica-10x15}"
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
REG="$RAIZ/logs/publicar-release.log"; mkdir -p "$RAIZ/logs"
passo() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$REG"; }
[ $# -ge 2 ] || { echo "uso: $0 <tag> <arquivo> [arquivo...]"; exit 2; }
TAG="$1"; shift

TOKEN="$(gh auth token 2>/dev/null)" || { passo "ERRO: gh sem login (rode gh auth login)"; exit 1; }
api() { gh api "$@" 2>>"$REG"; }

ID="$(api "repos/$REPO/releases" --paginate --jq ".[] | select(.tag_name==\"$TAG\" or .name==\"$TAG\" or (.draft and (.name|startswith(\"$TAG \")))) | .id" | head -1)"
[ -n "$ID" ] || { passo "ERRO: release $TAG não encontrada (crie como rascunho antes)"; exit 1; }
passo "release $TAG (id $ID) em $REPO"

apagar_asset() { # $1 = nome
  local aid; aid="$(api "repos/$REPO/releases/$ID/assets" --paginate --jq ".[] | select(.name==\"$1\") | .id")"
  for a in $aid; do api -X DELETE "repos/$REPO/releases/assets/$a" >/dev/null && passo "  apagado envio incompleto/antigo de $1 (asset $a)"; done
}

for ARQ in "$@"; do
  [ -f "$ARQ" ] || { passo "ERRO: arquivo não existe: $ARQ"; exit 1; }
  NOME="$(basename "$ARQ")"; TAM="$(stat -f %z "$ARQ")"; MB=$(( (TAM + 1048575) / 1048576 ))
  JA="$(api "repos/$REPO/releases/$ID/assets" --paginate --jq ".[] | select(.name==\"$NOME\") | \"\(.size) \(.state)\"")"
  if [ "$JA" = "$TAM uploaded" ]; then passo "$NOME já está na release ($MB MB); pulado"; continue; fi
  [ -n "$JA" ] && apagar_asset "$NOME"
  LIMITE=$(( 120 + MB * 60 )); [ "$LIMITE" -gt 7200 ] && LIMITE=7200
  ok=0
  for t in 1 2 3 4 5 6; do
    passo "$NOME ($MB MB): tentativa $t, tempo máximo ${LIMITE}s"
    COD="$(curl -sS -o "$RAIZ/logs/.upload-resp.json" -w '%{http_code}' -X POST \
      -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
      -H "Content-Type: application/octet-stream" \
      --max-time "$LIMITE" --speed-limit 2048 --speed-time 90 --connect-timeout 30 \
      -T "$ARQ" "https://uploads.github.com/repos/$REPO/releases/$ID/assets?name=$NOME" 2>>"$REG")"
    if [ "$COD" = 201 ]; then
      NOVO="$(api "repos/$REPO/releases/$ID/assets" --paginate --jq ".[] | select(.name==\"$NOME\") | \"\(.size) \(.state)\"")"
      if [ "$NOVO" = "$TAM uploaded" ]; then passo "$NOME enviado e conferido ($TAM bytes)"; ok=1; break; fi
      passo "  enviado mas não conferiu (GitHub diz: $NOVO)"
    else passo "  falhou (HTTP ${COD:-sem resposta})"; fi
    apagar_asset "$NOME"
    [ "$t" -lt 6 ] && { esp=$(( 15 * (1 << (t - 1)) )); passo "  nova tentativa em ${esp}s"; sleep "$esp"; }
  done
  rm -f "$RAIZ/logs/.upload-resp.json"
  [ "$ok" = 1 ] || { passo "ERRO: $NOME não subiu depois de 6 tentativas; release continua como rascunho"; exit 1; }
done

if [ "${PUBLICAR:-1}" = 1 ]; then
  api -X PATCH "repos/$REPO/releases/$ID" -f tag_name="$TAG" -F draft=false -F make_latest=true >/dev/null \
    && passo "release $TAG publicada: https://github.com/$REPO/releases/tag/$TAG" \
    || { passo "ERRO: arquivos enviados, mas não consegui publicar a release"; exit 1; }
fi
