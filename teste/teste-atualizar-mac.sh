#!/bin/bash
# scripts/atualizar-mac.sh sem rede e sem tocar na instalação: pasta de programa falsa, .dmg falso feito aqui com
# hdiutil e um "GitHub" + ponte falsos em 127.0.0.1. Casos: soma errada não instala; atualiza e guarda backup;
# já na última não faz nada; instalação que falha volta a anterior inteira; 404 é "nada novo"; chave desligada.
set -euo pipefail
[ "$(uname)" = "Darwin" ] || { echo "pulado: só no Mac"; exit 0; }
REPO="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d -t etiqueta-teste-atualizar)"
SRV=""
limpar() { local rc=$?; [ -n "$SRV" ] && { kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null || true; }; [ -n "${MANTER:-}" ] || rm -rf "$T"; exit "$rc"; } # mantém o código do teste: com set -e, o wait do servidor morto (143) encerraria a limpeza
trap limpar EXIT
falha() { echo "FALHOU: $*"; echo "--- registro:"; tail -30 "$APP/logs/atualizar.log" 2>/dev/null; exit 1; }

PORTA="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
APP="$T/app"; SITE="$T/site"
mkdir -p "$APP/scripts" "$APP/src" "$APP/runtime" "$SITE"
cp "$REPO/scripts/atualizar-mac.sh" "$APP/scripts/"
echo '{"version":"1.0.0"}' >"$APP/package.json"
echo "{\"porta\": $PORTA, \"atualizarSozinho\": true}" >"$APP/config.json"
echo velho >"$APP/src/marca"; echo python-velho >"$APP/runtime/python-marca"
# a instalação "de antes" é mais velha (o rsync compara tamanho e data; arquivos do mesmo segundo seriam pulados)
find "$APP" -type f -exec touch -t 202001010000 {} +

# .dmg falso: Instalar.command copia o app/ (como o de verdade) e falha se houver o arquivo "falhar"
fazer_dmg() { # versao marca [falhar]
  # mesma estrutura do .dmg de verdade: tudo dentro da pasta "Etiqueta Termica 10x15"
  local raiz="$T/dmg-$1" d="$T/dmg-$1/Etiqueta Termica 10x15"; rm -rf "$raiz"; mkdir -p "$d/app/src" "$d/app/scripts" "$d/app/runtime"
  echo "{\"version\":\"$1\"}" >"$d/app/package.json"; echo "$2" >"$d/app/src/marca"; echo "python-$1" >"$d/app/runtime/python-marca"
  cp "$REPO/scripts/atualizar-mac.sh" "$d/app/scripts/"
  cat >"$d/Instalar.command" <<'IC'
#!/bin/bash
set -euo pipefail
AQUI="$(cd "$(dirname "$0")" && pwd)"
[ "${SEM_PERGUNTAS:-}" = 1 ] || exit 9
rsync -a --delete --exclude /config.json --exclude /logs --exclude '/backup-*' --exclude /runtime "$AQUI/app/" "$DEST/"
cp "$AQUI/app/runtime/python-marca" "$DEST/runtime/python-marca"
[ -f "$AQUI/falhar" ] && exit 3
exit 0
IC
  [ "${3:-}" = falhar ] && touch "$d/falhar"
  mkdir -p "$SITE/releases/download/v$1"
  hdiutil create -quiet -volname "teste-$1" -srcfolder "$raiz" -ov -format UDZO "$SITE/releases/download/v$1/EtiquetaTermica-$1.dmg"
}
publicar() { # versao [soma]
  mkdir -p "$SITE/releases/latest/download"
  local s="${2:-$(shasum -a 256 "$SITE/releases/download/v$1/EtiquetaTermica-$1.dmg" | awk '{print $1}')}"
  printf '%s  EtiquetaTermica-%s.dmg\n%s  conector-bluetooth\n' "$s" "$1" "$(printf 'b%.0s' {1..64})" >"$SITE/releases/latest/download/SHA256-mac.txt"
}
# "GitHub" e ponte falsos na mesma porta: arquivos do site, /saude e /api/estado sem nada imprimindo
node -e '
const http=require("http"),fs=require("fs"),path=require("path");const raiz=process.argv[1];
http.createServer((q,r)=>{const u=q.url.split("?")[0];
 if(u==="/saude"){r.writeHead(200);return r.end("ok")}
 if(u==="/api/estado"){r.writeHead(200,{"Content-Type":"application/json"});return r.end("{\"pedidos\":[]}")}
 const f=path.join(raiz,u);if(f.startsWith(raiz)&&fs.existsSync(f)&&fs.statSync(f).isFile()){r.writeHead(200);return fs.createReadStream(f).pipe(r)}
 r.writeHead(404);r.end()}).listen(Number(process.argv[2]),"127.0.0.1");' "$SITE" "$PORTA" &
SRV=$!
for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsS -m 1 "http://127.0.0.1:$PORTA/saude" >/dev/null 2>&1 && break; sleep 0.3; done
export ETIQUETA_ATUALIZACAO_URL="http://127.0.0.1:$PORTA/releases" ETIQUETA_ATUALIZAR_TESTE=1 ETIQUETA_BANCADA_PORTA=1
rodar() { bash "$APP/scripts/atualizar-mac.sh" "$@" >/dev/null 2>&1; }
ver() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]])' "$1" "$2"; }

# 1. soma errada: não instala
fazer_dmg 2.0.0 novo2
publicar 2.0.0 "$(printf 'c%.0s' {1..64})"
rodar && falha "soma errada deveria sair com erro"
[ "$(ver "$APP/package.json" version)" = 1.0.0 ] || falha "soma errada instalou"
[ "$(ver "$APP/logs/atualizar-estado.json" passo)" = erro ] || falha "soma errada sem erro na tela"
ls -d "$APP"/backup-* >/dev/null 2>&1 && falha "soma errada não deveria fazer backup"

# 2. atualiza pelo pedido do painel, com backup do que o instalador troca (inclusive o runtime)
publicar 2.0.0
echo '{"versao":"2.0.0"}' >"$APP/logs/atualizar-pedido.json"
rodar --automatico || falha "atualização deveria passar"
[ "$(ver "$APP/package.json" version)" = 2.0.0 ] || falha "não ficou na 2.0.0"
[ "$(cat "$APP/src/marca")" = novo2 ] || falha "código novo não chegou"
[ "$(ver "$APP/logs/atualizar-estado.json" passo)" = pronto ] || falha "tela não mostra pronto"
[ -f "$APP/logs/atualizar-pedido.json" ] && falha "pedido ficou pendurado"
BK="$(ls -1d "$APP"/backup-* | head -1)"
[ "$(cat "$BK/src/marca")" = velho ] && [ "$(cat "$BK/runtime/python-marca")" = python-velho ] || falha "backup incompleto"
[ -f "$BK/config.json" ] && falha "config.json não vai para o backup (não muda)"

# 3. já na última: nada
rodar --automatico || falha "já na última deveria sair 0"
grep -q "já está na última versão (2.0.0)" "$APP/logs/atualizar.log" || falha "não registrou 'já está na última'"

# 4. instalação que falha volta a anterior inteira (código e runtime) e conta a falha
fazer_dmg 3.0.0 novo3 falhar; publicar 3.0.0
sleep 1 # backup com outro nome (segundos)
rodar && falha "instalação que falha deveria sair com erro"
[ "$(ver "$APP/package.json" version)" = 2.0.0 ] || falha "não voltou a 2.0.0"
[ "$(cat "$APP/src/marca")" = novo2 ] || falha "código não voltou"
[ "$(cat "$APP/runtime/python-marca")" = python-2.0.0 ] || falha "runtime não voltou"
[ "$(ver "$APP/logs/atualizar-falhou.json" vezes)" = 1 ] || falha "falha não contada"
[ "$(ver "$APP/logs/atualizar-estado.json" passo)" = erro ] || falha "tela não mostra o erro"

# 5. soma ainda não publicada (404): nada novo, sem erro
rm -f "$SITE/releases/latest/download/SHA256-mac.txt"
rodar --automatico || falha "404 deveria sair 0"
[ "$(ver "$APP/logs/atualizar-estado.json" passo)" = nada ] || falha "404 deveria ser 'nada'"

# 6. chave desligada e sem pedido: nem procura; com pedido, procura
echo "{\"porta\": $PORTA, \"atualizarSozinho\": false}" >"$APP/config.json"
: >"$APP/logs/atualizar.log"
rodar --automatico || falha "chave desligada deveria sair 0"
grep -q "desligada em Configurações" "$APP/logs/atualizar.log" || falha "chave desligada não respeitada"
echo '{}' >"$APP/logs/atualizar-pedido.json"
rodar --automatico || true
grep -q "pedido pelo painel" "$APP/logs/atualizar.log" || falha "pedido do painel deveria valer com a chave desligada"
echo "ok: atualizador do Mac (soma, backup, volta, já na última, 404, chave e pedido do painel)"
