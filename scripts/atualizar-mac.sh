#!/bin/bash
# Atualiza a Etiqueta Térmica neste Mac para a última versão publicada no GitHub (o par do windows/atualizar.ps1).
# Quem chama:
#   - o serviço br.local.etiqueta-ml.atualizar, todo dia às 8h, com --automatico (respeita "Atualizar o programa
#     sozinho" em Configurações);
#   - o botão "Atualizar agora" do painel: a ponte grava logs/atualizar-pedido.json e aciona o mesmo serviço.
#     Com o pedido, a chave de Configurações não vale (a pessoa pediu), mas a espera pela impressão parada vale.
# Passos: baixa a soma e o .dmg (3 tentativas, espera crescente), confere a SHA-256, espera a impressão parar
# (5 min sem etiqueta, até 3 h), faz backup de tudo o que o instalador troca, instala em silêncio, confere a ponte
# (/saude e versão) e, se falhar ou passar de 10 min, volta a versão anterior inteira.
# Rodar de novo é seguro: já na última versão, não faz nada. Soma ainda não publicada (404) = nada novo.
# Registro: logs/atualizar.log; passo atual (para a tela): logs/atualizar-estado.json.
set -uo pipefail
# roda de uma cópia: o instalador troca este arquivo no meio da instalação
if [ -z "${ATUALIZAR_COPIA:-}" ]; then
  COPIA="$(mktemp -t etiqueta-atualizar)" || exit 1
  cp "$0" "$COPIA"
  ATUALIZAR_COPIA="$COPIA" ATUALIZAR_RAIZ="$(cd "$(dirname "$0")/.." && pwd)" exec bash "$COPIA" "$@"
fi
RAIZ="${ATUALIZAR_RAIZ:?}"
AUTO=0; for a in "$@"; do [ "$a" = "--automatico" ] && AUTO=1; done
SITE="${ETIQUETA_ATUALIZACAO_URL:-https://github.com/stephensonsn/etiqueta-termica-10x15/releases}"
LOGS="$RAIZ/logs"; mkdir -p "$LOGS"
REG="$LOGS/atualizar.log"; EST="$LOGS/atualizar-estado.json"; PED="$LOGS/atualizar-pedido.json"; FAL="$LOGS/atualizar-falhou.json"
TRAVA="$LOGS/atualizar.trava"
NODE="$RAIZ/runtime/node"; [ -x "$NODE" ] || NODE="$(command -v node || true)"
passo() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >>"$REG"; echo "$*"; }
[ -x "$NODE" ] || { passo "ERRO: Node.js não encontrado em $RAIZ/runtime; rode o instalador (.dmg) de novo"; rm -f "$ATUALIZAR_COPIA"; exit 1; }
# lê um campo de um JSON (vazio se não existir)
jget() { "$NODE" -e 'try{const o=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=process.argv[2].split(".").reduce((a,k)=>a==null?a:a[k],o);process.stdout.write(v==null?"":String(v))}catch(e){}' "$1" "$2"; }
# passo atual para a tela do painel
estado() { "$NODE" -e 'const fs=require("fs");const [f,p,v,e]=process.argv.slice(1);fs.writeFileSync(f+".tmp",JSON.stringify({passo:p,versao:v,em:new Date().toISOString(),erro:e}));fs.renameSync(f+".tmp",f)' "$EST" "$1" "${2:-}" "${3:-}" 2>/dev/null || true; }
# 0 se $1 > $2 (versões x.y.z)
maior() { "$NODE" -e 'const a=process.argv[1].split(".").map(Number),b=process.argv[2].split(".").map(Number);for(let i=0;i<3;i++){if((a[i]||0)!==(b[i]||0))process.exit((a[i]||0)>(b[i]||0)?0:1)}process.exit(1)' "$1" "$2"; }

# uma atualização por vez (trava com mais de 4 h é de uma execução que morreu)
if ! mkdir "$TRAVA" 2>/dev/null; then
  if [ -n "$(find "$TRAVA" -maxdepth 0 -mmin +240 2>/dev/null)" ]; then rm -rf "$TRAVA"; mkdir "$TRAVA"
  else passo "outra atualização já está rodando; nada a fazer"; rm -f "$ATUALIZAR_COPIA"; exit 0; fi
fi
TMP="$(mktemp -d -t etiqueta-atualizar-dir)"; PONTO=""
fim() {
  [ -n "$PONTO" ] && hdiutil detach -quiet -force "$PONTO" >/dev/null 2>&1
  rm -rf "$TMP" "$TRAVA"; rm -f "$PED" "$ATUALIZAR_COPIA"
}
trap fim EXIT
NOVA=""
erro() { passo "ERRO: $1"; estado erro "$NOVA" "$1"; exit 1; }

PEDIDO=0; [ -f "$PED" ] && PEDIDO=1
if [ "$AUTO" = 1 ] && [ "$PEDIDO" = 0 ] && [ "$(jget "$RAIZ/config.json" atualizarSozinho)" = "false" ]; then
  passo "atualização automática desligada em Configurações; nada a fazer"; exit 0
fi
ANTES="$(jget "$RAIZ/package.json" version)"
passo "versão instalada: ${ANTES:-nenhuma}$([ "$PEDIDO" = 1 ] && echo ' (pedido pelo painel)')"
estado procurando "" ""

# baixa $1 em $2 com limite de $3 s: 0 = ok, 4 = não existe (404), 1 = falhou 3 vezes
baixar() {
  local i cod
  for i in 1 2 3; do
    cod="$(curl -sSL --connect-timeout 15 --max-time "$3" -o "$2" -w '%{http_code}' "$1" 2>>"$REG")"
    [ "$cod" = "200" ] && return 0
    [ "$cod" = "404" ] && return 4
    passo "tentativa $i de 3 falhou (código ${cod:-sem resposta}): $1"
    [ "$i" -lt 3 ] && sleep $((5 * i))
  done
  return 1
}

baixar "$SITE/latest/download/SHA256-mac.txt" "$TMP/soma.txt" 60; r=$?
if [ "$r" = 4 ]; then passo "ainda não há versão do Mac publicada; nada a fazer"; estado nada "$ANTES" ""; exit 0; fi
[ "$r" = 0 ] || erro "não deu para baixar a soma da versão nova (sem internet?)"
LINHA="$(grep -Eo '[0-9a-fA-F]{64}[[:space:]]+\*?EtiquetaTermica-[0-9]+\.[0-9]+\.[0-9]+\.dmg' "$TMP/soma.txt" | head -1)"
[ -n "$LINHA" ] || erro "soma da versão nova não reconhecida"
ESPERADA="$(echo "$LINHA" | awk '{print tolower($1)}')"
NOVA="$(echo "$LINHA" | sed -E 's/.*EtiquetaTermica-([0-9]+\.[0-9]+\.[0-9]+)\.dmg.*/\1/')"
if [ -n "$ANTES" ] && ! maior "$NOVA" "$ANTES"; then passo "já está na última versão ($ANTES); nada a fazer"; estado nada "$ANTES" ""; exit 0; fi
if [ "$AUTO" = 1 ] && [ "$PEDIDO" = 0 ] && [ "$(jget "$FAL" versao)" = "$NOVA" ] && [ "$(jget "$FAL" vezes)" -ge 2 ] 2>/dev/null; then
  passo "a versão $NOVA já falhou $(jget "$FAL" vezes) vezes neste Mac; fica na $ANTES até sair outra (o botão do painel ainda tenta)"; estado nada "$ANTES" ""; exit 0
fi

estado baixando "$NOVA" ""
passo "baixando a versão $NOVA"
baixar "$SITE/download/v$NOVA/EtiquetaTermica-$NOVA.dmg" "$TMP/nova.dmg" 900; r=$?
[ "$r" = 0 ] || erro "não deu para baixar o instalador da versão $NOVA"
estado conferindo "$NOVA" ""
[ "$(shasum -a 256 "$TMP/nova.dmg" | awk '{print tolower($1)}')" = "$ESPERADA" ] || erro "a soma do arquivo baixado não confere; nada foi instalado"
passo "soma conferida"

# espera a impressão parar: nada saindo e nenhuma etiqueta nos últimos 5 min; bancada não pode estar gravando
PORTA="$(jget "$RAIZ/config.json" porta)"; PORTA="${PORTA:-9100}"
ocupado() {
  local pb eb e
  pb="${ETIQUETA_BANCADA_PORTA:-$(jget "$RAIZ/bancada-video/config.json" pagina_porta)}"; pb="${pb:-8765}"
  if eb="$(curl -fsS -m 5 "http://127.0.0.1:$pb/api/estado" 2>/dev/null)"; then
    echo "$eb" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{if(JSON.parse(s).agora.gravando)process.stdout.write("bancada de vídeo gravando um pacote")}catch(e){}})'
    return
  fi
  e="$(curl -fsS -m 10 "http://127.0.0.1:$PORTA/api/estado" 2>/dev/null)" || return 0 # ponte fora do ar: nada imprimindo
  echo "$e" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const q of JSON.parse(s).pedidos||[]){if(q.estado==="enviando"){process.stdout.write("etiqueta saindo");return}if(q.impressaEm&&Date.now()-Date.parse(q.impressaEm)<5*60*1000){process.stdout.write("etiqueta impressa há menos de 5 min");return}}}catch(e){}})'
}
LIMITE=$(( $(date +%s) + ${ETIQUETA_ESPERA_MAX:-10800} ))
while :; do
  m="$(ocupado)"; [ -z "$m" ] && break
  estado esperando "$NOVA" ""
  if [ "$(date +%s)" -gt "$LIMITE" ]; then passo "3 h sem uma pausa ($m); fica para a próxima"; estado adiado "$NOVA" "$m"; exit 0; fi
  sleep 60
done

# backup de tudo o que o Instalar.command troca (o rsync dele preserva só a lista abaixo; o runtime também é trocado)
EXC=(--exclude /config.json --exclude /logs --exclude /recebidos --exclude /previa --exclude /cache --exclude '/backup-*'
  --exclude '/bancada-video/.venv' --exclude '/bancada-video/modelos/*.task' --exclude /bancada-video/config.json --exclude /bancada-video/videos
  --exclude /bancada-video/logs --exclude /bancada-video/sons --exclude '/bancada-video/token-*.json' --exclude '/bancada-video/client_secret*.json'
  --exclude /bancada-video/sessao-mac.json --exclude /bancada-video/lote-cache.json --exclude /bancada-video/embalados-pendentes.json)
BK="$RAIZ/backup-$(date +%Y%m%d-%H%M%S)"
rsync -a "${EXC[@]}" "$RAIZ/" "$BK/" >>"$REG" 2>&1 || { rm -rf "$BK"; erro "o backup não foi feito; nada foi instalado"; }
passo "backup da versão $ANTES em $BK"
ls -1d "$RAIZ"/backup-* 2>/dev/null | sort -r | tail -n +4 | while read -r d; do rm -rf "$d"; done # guarda os 3 últimos

religar() { # sobe a ponte do que está na pasta (depois de voltar o backup)
  if [ -n "${ETIQUETA_ATUALIZAR_TESTE:-}" ]; then return 0; fi
  ATUALIZANDO=1 NODE="$RAIZ/runtime/node" bash "$RAIZ/instalar.sh" >>"$REG" 2>&1
}
falhou() { # conta a falha desta versão e volta a anterior
  local motivo="$1"
  "$NODE" -e 'const fs=require("fs");const [f,v]=process.argv.slice(1);let o={};try{o=JSON.parse(fs.readFileSync(f,"utf8"))}catch(e){}const n=o.versao===v?(o.vezes||0)+1:1;fs.writeFileSync(f,JSON.stringify({versao:v,vezes:n}))' "$FAL" "$NOVA"
  passo "a instalação da $NOVA falhou ($motivo); voltando a versão $ANTES"
  rsync -a --delete "${EXC[@]}" "$BK/" "$RAIZ/" >>"$REG" 2>&1 || passo "ERRO: o backup não voltou inteiro; ele continua em $BK"
  religar && passo "versão $ANTES de volta" || passo "ERRO: a ponte não subiu depois de voltar; rode o instalador (.dmg) de novo"
  estado erro "$NOVA" "a versão $NOVA não instalou ($motivo); continua na $ANTES"
  exit 1
}

PONTO="$TMP/montado"; mkdir -p "$PONTO"
hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$PONTO" "$TMP/nova.dmg" >>"$REG" 2>&1 || { PONTO=""; erro "não deu para abrir o .dmg baixado"; }
# o .dmg traz o instalador dentro da pasta "Etiqueta Termica 10x15"; procura até dois níveis para não depender do nome
INST="$(find "$PONTO" -maxdepth 2 -name Instalar.command -type f 2>/dev/null | head -1)"
[ -n "$INST" ] || erro "o .dmg baixado não tem o Instalar.command; nada foi trocado"
estado instalando "$NOVA" ""
passo "instalando a versão $NOVA (até 10 minutos; a impressão para por cerca de 1 minuto)"
( ATUALIZANDO=1 SEM_PERGUNTAS=1 DEST="$RAIZ" bash "$INST" >>"$REG" 2>&1 ) &
PID=$!; t=0; LIM_INST="${ETIQUETA_INSTALAR_MAX:-600}"
while kill -0 "$PID" 2>/dev/null; do
  if [ "$t" -ge "$LIM_INST" ]; then pkill -P "$PID" 2>/dev/null; kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; falhou "passou de $((LIM_INST / 60)) minutos"; fi
  sleep 2; t=$((t + 2))
done
wait "$PID"; rc=$?
[ "$rc" = 0 ] || falhou "o instalador saiu com código $rc"
# conferência: versão nova na pasta e ponte respondendo em até 60 s
[ "$(jget "$RAIZ/package.json" version)" = "$NOVA" ] || falhou "a versão na pasta não é a $NOVA"
PORTA="$(jget "$RAIZ/config.json" porta)"; PORTA="${PORTA:-9100}"
noar=0; for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsS -m 3 "http://127.0.0.1:$PORTA/saude" >/dev/null 2>&1 && { noar=1; break; }; sleep "$i"; done
[ "$noar" = 1 ] || falhou "a ponte não respondeu depois de instalar"
rm -f "$FAL"
passo "pronto: versão $NOVA no ar"
estado pronto "$NOVA" ""
exit 0
