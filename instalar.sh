#!/bin/bash
# Instala (ou reinstala) a ponte como serviço do usuário: sobe no login e volta sozinha se cair.
# Idempotente: pode rodar de novo a qualquer momento.
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")" && pwd)"
NODE="${NODE:-$(command -v node || true)}"
# sem Node no computador: baixa o oficial para dentro do programa (sem pedir para instalar nada)
if [ ! -x "$NODE" ]; then NODE="$(bash "$RAIZ/baixar-node.sh" "$RAIZ/runtime")" || { echo "Não deu para baixar o Node.js. Confira a internet e rode de novo." >&2; exit 1; }; fi
ROTULO="${ROTULO:-br.local.etiqueta-ml}"
PLIST="$HOME/Library/LaunchAgents/$ROTULO.plist"
# (re)instala um serviço do usuário; espera o anterior sair de verdade antes de subir o novo
subir() { # $1 = rótulo, $2 = plist
  launchctl bootout "gui/$(id -u)/$1" 2>/dev/null || true
  for i in 1 2 3 4 5 6 7 8 9 10; do launchctl print "gui/$(id -u)/$1" >/dev/null 2>&1 || break; sleep 0.5; done
  for i in 1 2 3; do launchctl bootstrap "gui/$(id -u)" "$2" 2>/dev/null && return 0; sleep "$i"; done
  echo "nao consegui subir o servico $1" >&2; return 1
}
mkdir -p "$RAIZ/logs" "$HOME/Library/LaunchAgents"
[ -f "$RAIZ/config.json" ] || cp "$RAIZ/config.exemplo.json" "$RAIZ/config.json"
PORTA="$(sed -n 's/.*"porta": *\([0-9]*\).*/\1/p' "$RAIZ/config.json" | head -1)"; PORTA="${PORTA:-9100}"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$ROTULO</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$RAIZ/src/servidor.js</string></array>
  <key>WorkingDirectory</key><string>$RAIZ</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$RAIZ/logs/servico.log</string>
  <key>StandardErrorPath</key><string>$RAIZ/logs/servico.log</string>
</dict></plist>
PL
subir "$ROTULO" "$PLIST"
# envio USB direto (nativo): sem ele a ponte usa a fila do macOS, que gasta ~7 s por etiqueta
CU="$RAIZ/conector-usb"
if [ ! -x "$CU/conector-usb" ] || { [ "$CU/main.swift" -nt "$CU/conector-usb" ] && command -v swiftc >/dev/null 2>&1; }; then
  command -v swiftc >/dev/null 2>&1 && swiftc -O "$CU/main.swift" -o "$CU/conector-usb" || echo "aviso: sem compilador Swift; o cabo USB vai pela fila do macOS (mais lenta)"
fi
# leitor de texto local (opcional): endereço do TikTok no padrão do Mercado Livre sem depender da extensão
LT="$RAIZ/leitor-texto"
if [ -f "$LT/main.swift" ] && [ ! -x "$LT/leitor-texto" ]; then
  command -v swiftc >/dev/null 2>&1 && swiftc -O "$LT/main.swift" -o "$LT/leitor-texto" || echo "aviso: sem compilador Swift; sem a extensão, o endereço do TikTok sai como veio"
fi
# conector Bluetooth nativo (opcional: precisa do compilador Swift das Ferramentas de Linha de Comando)
BT="$RAIZ/conector-bluetooth"
if [ ! -x "$BT/conector-bluetooth" ] || { [ "$BT/main.swift" -nt "$BT/conector-bluetooth" ] && command -v swiftc >/dev/null 2>&1; }; then
  command -v swiftc >/dev/null 2>&1 && \
    swiftc -swift-version 5 -O "$BT/main.swift" -o "$BT/conector-bluetooth" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$BT/Info.plist"
fi
# sem compilador (instalação a partir do código do GitHub): baixa o conector pronto (Apple Silicon + Intel)
# da última versão publicada, com novas tentativas e espera crescente
if [ ! -x "$BT/conector-bluetooth" ]; then
  URL_BT="https://github.com/stephensonsn/etiqueta-termica-10x15/releases/latest/download/conector-bluetooth"
  for t in 1 2 3 4; do
    if curl -fsSL --max-time 120 -o "$BT/conector-bluetooth.baixando" "$URL_BT" && file "$BT/conector-bluetooth.baixando" | grep -q "Mach-O"; then
      mv "$BT/conector-bluetooth.baixando" "$BT/conector-bluetooth"; chmod +x "$BT/conector-bluetooth"
      xattr -d com.apple.quarantine "$BT/conector-bluetooth" 2>/dev/null || true
      echo "conector Bluetooth baixado da versão publicada"; break
    fi
    rm -f "$BT/conector-bluetooth.baixando"; sleep $((t * 5))
  done
fi
# assinatura fixa (certificado local criado por scripts/criar-certificado-local.sh): o macOS lembra a
# permissão de Bluetooth entre atualizações; sem o certificado fica a assinatura ad hoc do compilador
# cada Mac cria o seu certificado na instalação (a chave fica só nele); falhou, segue com ad hoc
if [ -x "$BT/conector-bluetooth" ] && ! security find-identity -p codesigning 2>/dev/null | grep -q '"EtiquetaTermica Local"'; then
  CT=$(mktemp -d)
  printf '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=EtiquetaTermica Local\n[ext]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n' > "$CT/c.cnf"
  CS=$(openssl rand -hex 16)
  if openssl req -x509 -newkey rsa:2048 -nodes -keyout "$CT/k.pem" -out "$CT/c.pem" -days 3650 -config "$CT/c.cnf" 2>/dev/null \
     && { openssl pkcs12 -export -legacy -inkey "$CT/k.pem" -in "$CT/c.pem" -out "$CT/c.p12" -passout "pass:$CS" 2>/dev/null \
          || openssl pkcs12 -export -inkey "$CT/k.pem" -in "$CT/c.pem" -out "$CT/c.p12" -passout "pass:$CS" 2>/dev/null; } \
     && security import "$CT/c.p12" -k "$HOME/Library/Keychains/login.keychain-db" -P "$CS" -T /usr/bin/codesign >/dev/null 2>&1; then
    echo "certificado local criado (o macOS vai lembrar a permissão de Bluetooth entre atualizações)"
  else
    echo "aviso: não criei o certificado local; o macOS pode pedir a permissão de Bluetooth a cada atualização"
  fi
  rm -rf "$CT"
fi
if [ -x "$BT/conector-bluetooth" ] && security find-identity -p codesigning 2>/dev/null | grep -q '"EtiquetaTermica Local"'; then
  codesign -f -s "EtiquetaTermica Local" -i br.local.etiqueta-ml.conector-bluetooth "$BT/conector-bluetooth" && echo "conector assinado com o certificado local"
fi
if [ -x "$BT/conector-bluetooth" ]; then
  PBT="$HOME/Library/LaunchAgents/$ROTULO.bluetooth.plist"
  cat > "$PBT" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$ROTULO.bluetooth</string>
  <key>ProgramArguments</key><array><string>$BT/conector-bluetooth</string><string>$RAIZ/config.json</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>20</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$RAIZ/logs/bluetooth.log</string>
  <key>StandardErrorPath</key><string>$RAIZ/logs/bluetooth.log</string>
</dict></plist>
PL
  subir "$ROTULO.bluetooth" "$PBT"
else
  echo ""
  echo "ATENÇÃO: o Bluetooth NÃO foi instalado (não deu para baixar nem compilar o conector)."
  echo "  Use o cabo USB, ou rode de novo com internet, ou instale o compilador: xcode-select --install"
  echo ""
fi
# atualização (17/12/2026): procura versão nova todo dia às 8h e quando o painel pede ("Atualizar agora").
# Quem chama este instalar.sh de dentro do próprio serviço (ATUALIZANDO=1) não o derruba: a troca vale no próximo login.
PAT="$HOME/Library/LaunchAgents/$ROTULO.atualizar.plist"
if [ -f "$RAIZ/scripts/atualizar-mac.sh" ]; then
  cat > "$PAT.novo" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$ROTULO.atualizar</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$RAIZ/scripts/atualizar-mac.sh</string><string>--automatico</string></array>
  <key>WorkingDirectory</key><string>$RAIZ</string>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>8</integer><key>Minute</key><integer>0</integer></dict>
  <key>RunAtLoad</key><false/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$RAIZ/logs/atualizar-servico.log</string>
  <key>StandardErrorPath</key><string>$RAIZ/logs/atualizar-servico.log</string>
</dict></plist>
PL
  if launchctl print "gui/$(id -u)/$ROTULO.atualizar" >/dev/null 2>&1 && { cmp -s "$PAT" "$PAT.novo" || [ -n "${ATUALIZANDO:-}" ]; }; then
    mv -f "$PAT.novo" "$PAT"
  else
    mv -f "$PAT.novo" "$PAT"
    subir "$ROTULO.atualizar" "$PAT" || echo "aviso: a atualização automática não foi registrada; o painel avisa de versão nova mesmo assim"
  fi
fi
# conferência de saúde: até 10 tentativas com espera crescente
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS -m 2 http://127.0.0.1:$PORTA/saude >/dev/null 2>&1; then
    echo "ponte no ar. Painel e configuracao: http://127.0.0.1:$PORTA/painel"
    # na primeira instalacao, abre o assistente de configuracao no navegador
    grep -q '"configurado": true' "$RAIZ/config.json" 2>/dev/null || open "http://127.0.0.1:$PORTA/painel" 2>/dev/null || true
    exit 0
  fi
  sleep "$i"
done
echo "a ponte nao respondeu; veja $RAIZ/logs/servico.log" >&2; exit 1
