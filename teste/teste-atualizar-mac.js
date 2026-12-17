// Roda teste/teste-atualizar-mac.sh no Mac; no Windows (CI) não há hdiutil: pula.
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
if (process.platform !== 'darwin') { console.log('pulado: atualizador do Mac só se testa no Mac'); process.exit(0); }
const r = spawnSync('bash', [path.join(__dirname, 'teste-atualizar-mac.sh')], { stdio: 'inherit', timeout: 300000 });
process.exit(r.status === null ? 1 : r.status);
