"""Tela local para revisar a rotulagem automática (só 127.0.0.1, porta 8770): http://127.0.0.1:8770

Mostra uma amostra das imagens ainda não revisadas. Em cada uma:
- clique num quadrado: troca produto -> embalagem -> apagar;
- arraste na imagem: novo quadrado (produto; clique nele para trocar);
- "Aprovar" grava e vai para a próxima. Só imagem aprovada entra no treino.
Grava em dados/rotulos.json (cópia em dados/rotulos.bak.json antes da primeira mudança da sessão).
Uso: .venv/bin/python revisar.py [--amostra 150]
"""
import argparse
import json
import os
import random
import shutil
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from comum_treino import QUADROS, ROTULOS, iniciar_log

PORTA = 8770
PAGINA = """<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Revisar rótulos</title>
<style>
 body{font:16px system-ui,sans-serif;margin:0;background:#f4f5f7;color:#1d2433}
 header{display:flex;gap:16px;align-items:center;justify-content:space-between;padding:12px 20px;background:#fff;border-bottom:1px solid #e3e6eb}
 main{display:grid;place-items:center;padding:16px}
 #area{position:relative;max-width:min(96vw,1200px)} #area img{display:block;max-width:100%;user-select:none}
 .cx{position:absolute;border:3px solid;box-sizing:border-box;cursor:pointer}
 .cx span{position:absolute;top:-24px;left:-3px;color:#fff;font-size:13px;font-weight:700;padding:2px 6px;white-space:nowrap}
 .p1{border-color:#14aa5a}.p1 span{background:#14aa5a}.p2{border-color:#2870dc}.p2 span{background:#2870dc}
 button{font:inherit;font-weight:700;padding:10px 18px;border-radius:10px;border:0;background:#1d2433;color:#fff;cursor:pointer;min-height:44px}
 button.leve{background:#e3e6eb;color:#1d2433} small{color:#5b6475}
</style>
<header><div><b>Revisar rótulos</b> <small id="info"></small></div>
<div><small>Clique no quadrado: produto, embalagem, apagar. Arraste: novo quadrado.</small></div>
<div style="display:flex;gap:8px"><button class="leve" id="pular">Pular</button><button id="ok">Aprovar</button></div></header>
<main><div id="area"><img id="img" draggable="false"></div></main>
<script>
let fila=[],atual=null,cx=[],ini=null;const NOMES=['','Produto','Embalagem'];
const area=document.getElementById('area'),img=document.getElementById('img');
async function carregar(){fila=await (await fetch('/fila')).json();prox();}
function prox(){atual=fila.shift();document.getElementById('info').textContent=atual?`${fila.length+1} na amostra`:'amostra revisada';
 if(!atual){img.removeAttribute('src');desenhar();return;} cx=atual.caixas.map(c=>({...c}));img.src='/q/'+atual.file_name;}
img.onload=desenhar;
function desenhar(){area.querySelectorAll('.cx').forEach(e=>e.remove());if(!atual)return;const s=img.clientWidth/atual.width;
 cx.forEach((c,i)=>{const d=document.createElement('div');d.className='cx p'+c.cls;Object.assign(d.style,{left:c.b[0]*s+'px',top:c.b[1]*s+'px',width:c.b[2]*s+'px',height:c.b[3]*s+'px'});
 d.innerHTML=`<span>${NOMES[c.cls]}</span>`;d.onmousedown=e=>e.stopPropagation();d.onclick=()=>{if(c.cls===1)c.cls=2;else cx.splice(i,1);desenhar();};area.appendChild(d);});}
area.onmousedown=e=>{if(!atual)return;const r=img.getBoundingClientRect();ini=[e.clientX-r.left,e.clientY-r.top];};
area.onmouseup=e=>{if(!ini)return;const r=img.getBoundingClientRect(),s=img.clientWidth/atual.width,f=[e.clientX-r.left,e.clientY-r.top];
 const x=Math.min(ini[0],f[0])/s,y=Math.min(ini[1],f[1])/s,w=Math.abs(f[0]-ini[0])/s,h=Math.abs(f[1]-ini[1])/s;ini=null;
 if(w>10&&h>10){cx.push({cls:1,b:[x,y,w,h]});desenhar();}};
document.getElementById('ok').onclick=async()=>{if(!atual)return;await fetch('/aprovar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:atual.id,caixas:cx})});prox();};
document.getElementById('pular').onclick=prox;window.onresize=desenhar;carregar();
</script></html>"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--amostra", type=int, default=150)
    args = ap.parse_args()
    log = iniciar_log("revisar")
    with open(ROTULOS, encoding="utf-8") as f:
        coco = json.load(f)
    estado = {"copiado": False}

    def gravar():
        if not estado["copiado"]:
            shutil.copy(ROTULOS, ROTULOS.replace(".json", ".bak.json"))
            estado["copiado"] = True
        tmp = ROTULOS + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(coco, f)
        os.replace(tmp, ROTULOS)

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _local(self):
            return (self.headers.get("Host") or "").split(":")[0] in ("127.0.0.1", "localhost")

        def _enviar(self, corpo, tipo):
            self.send_response(200)
            self.send_header("Content-Type", tipo)
            self.send_header("Content-Length", str(len(corpo)))
            self.end_headers()
            self.wfile.write(corpo)

        def do_GET(self):
            if not self._local():
                return self.send_error(403)
            if self.path == "/":
                return self._enviar(PAGINA.encode(), "text/html; charset=utf-8")
            if self.path == "/fila":
                pend = [im for im in coco["images"] if not im.get("revisado")]
                random.seed(7)
                amostra = random.sample(pend, min(args.amostra, len(pend)))
                saida = [{**im, "caixas": [{"cls": a["category_id"], "b": a["bbox"]} for a in coco["annotations"] if a["image_id"] == im["id"]]}
                         for im in amostra]
                return self._enviar(json.dumps(saida).encode(), "application/json")
            if self.path.startswith("/q/"):
                nome = os.path.basename(self.path[3:])
                arq = os.path.join(QUADROS, nome)
                if not os.path.exists(arq):
                    return self.send_error(404)
                with open(arq, "rb") as f:
                    return self._enviar(f.read(), "image/jpeg")
            self.send_error(404)

        def do_POST(self):
            if not self._local() or self.path != "/aprovar":
                return self.send_error(403)
            b = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            im = next((i for i in coco["images"] if i["id"] == b.get("id")), None)
            if not im:
                return self.send_error(404)
            coco["annotations"] = [a for a in coco["annotations"] if a["image_id"] != im["id"]]
            prox = max([a["id"] for a in coco["annotations"]], default=0) + 1
            for k, c in enumerate(b.get("caixas", [])):
                x, y, w, h = [float(v) for v in c["b"]]
                coco["annotations"].append({"id": prox + k, "image_id": im["id"], "category_id": 1 if c["cls"] == 1 else 2,
                                            "bbox": [x, y, w, h], "area": w * h, "iscrowd": 0, "nota": 1.0})
            im["revisado"] = True
            gravar()
            log.info("aprovada %s com %d quadrados", im["file_name"], len(b.get("caixas", [])))
            self._enviar(b'{"ok":true}', "application/json")

    srv = ThreadingHTTPServer(("127.0.0.1", PORTA), H)
    log.info("revisão em http://127.0.0.1:%d (Ctrl+C para sair)", PORTA)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
