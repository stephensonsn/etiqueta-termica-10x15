#!/bin/bash
# Cria UMA VEZ o certificado local "EtiquetaTermica Local" no chaveiro de login, para assinar o conector
# Bluetooth sempre com a mesma identidade. Assim o macOS lembra a permissão de Bluetooth depois de cada
# atualização (assinatura "ad hoc" muda a cada compilação e o macOS pedia de novo). Vale só neste Mac.
# Rodar no Terminal:  bash scripts/criar-certificado-local.sh
set -euo pipefail
NOME="EtiquetaTermica Local"
LOG="$HOME/Library/Application Support/EtiquetaTermica/logs/certificado.log"
mkdir -p "$(dirname "$LOG")"
log() { echo "$(date '+%F %T') $*" | tee -a "$LOG"; }
if security find-identity -p codesigning | grep -q "\"$NOME\""; then log "certificado já existe; nada a fazer"; exit 0; fi
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
cat > "$T/c.cnf" <<CNF
[req]
distinguished_name=dn
x509_extensions=ext
prompt=no
[dn]
CN=$NOME
[ext]
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature
extendedKeyUsage=critical,codeSigning
CNF
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/k.pem" -out "$T/c.pem" -days 3650 -config "$T/c.cnf" 2>/dev/null
SENHA=$(openssl rand -hex 16)
openssl pkcs12 -export -legacy -inkey "$T/k.pem" -in "$T/c.pem" -out "$T/c.p12" -passout "pass:$SENHA" 2>/dev/null \
  || openssl pkcs12 -export -inkey "$T/k.pem" -in "$T/c.pem" -out "$T/c.p12" -passout "pass:$SENHA"
security import "$T/c.p12" -k "$HOME/Library/Keychains/login.keychain-db" -P "$SENHA" -T /usr/bin/codesign
log "certificado criado; agora rode: bash scripts/assinar-conector.sh"
