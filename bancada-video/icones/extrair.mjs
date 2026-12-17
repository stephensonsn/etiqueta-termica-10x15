// Gera icones.js a partir do lucide-react do painel: node icones/extrair.mjs ../web/node_modules/lucide-react/dist/esm/icons
import fs from 'fs'
import path from 'path'
const dir = path.resolve(process.argv[2])
const nomes = ['package','video','search','log-out','cloud','cloud-off','wifi','wifi-off','circle-check','hand','box','arrow-right','scan-line','copy','download','image','shield','shield-check','triangle-alert','user','qr-code','volume-2','list-checks','clock','truck','store','circle-dot','package-check','eye','eye-off','circle-x','camera','camera-off','save','hard-drive','refresh-cw','unplug','monitor','mail','key-round']
const out = {}
for (const n of nomes) {
  let m = await import(path.join(dir, `${n}.mjs`))
  if (!m.__iconData) { const alvo = fs.readFileSync(path.join(dir, `${n}.mjs`), 'utf8').match(/from '\.\/([a-z0-9-]+)\.mjs'/); m = await import(path.join(dir, `${alvo[1]}.mjs`)) }
  const { __iconData } = m
  out[n] = __iconData.node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => k !== 'key').map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('')
}
fs.writeFileSync(new URL('./icones.js', import.meta.url), '// Ícones Lucide (licença ISC), extraídos do lucide-react do painel por extrair.mjs. Não editar à mão.\nconst ICONES = ' + JSON.stringify(out) + ';\n')
console.log(Object.keys(out).length, 'ícones')
