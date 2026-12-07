"""Fotos de referência de cada produto, tiradas dos nossos anúncios pelo Firecrawl local (07/12/2026).

Produtos: o lote da separação na ponte (http://127.0.0.1:9100/api/separacao/state), com a mesma chave que a
bancada usa (SKU; sem SKU, anuncio:<id>|<variação>). Para anúncio do Mercado Livre (MLB...), lê a página do
anúncio pelo Firecrawl local (http://localhost:3002) e baixa as fotos do produto em PNG.
TikTok e Shopee: a página exige login; esses produtos entram pelos recortes que a bancada guarda sozinha.

Saída (fora do git): dados/referencias/<chave>/NN.png e dados/referencias/nomes.json {chave: "Copo azul"}.
Regras: log datado (logs/buscar_referencias.log), prazo pelo volume, nova tentativa com espera crescente,
idempotente (produto com fotos já baixadas é pulado). Uso: .venv/bin/python buscar_referencias.py [--max-fotos 6]
"""
import argparse
import io
import json
import os
import re
import sys
import time
import unicodedata
import urllib.request

from PIL import Image

from comum_treino import REFERENCIAS, Prazo, iniciar_log, prazo, tentar

PONTE = "http://127.0.0.1:9100"
FIRECRAWL = "http://localhost:3002"


def normal(t):
    t = unicodedata.normalize("NFD", str(t or ""))
    return re.sub(r"\s+", " ", "".join(c for c in t if unicodedata.category(c) != "Mn").lower()).strip()


def chave(item):
    """Igual a src/bancada-rede.js chaveProduto e a separacao/pedidos.chave_produto."""
    sku = str(item.get("sku") or "").strip().upper()
    if sku:
        return sku
    anuncio = str(item.get("product_id") or "").strip()
    return f"anuncio:{anuncio}|{normal(item.get('variation'))}" if anuncio else ""


def seguro(s):
    """Igual a bancada-video/visao._seguro (nome da pasta = chave no catálogo)."""
    return "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in str(s))[:60] or "sem-sku"


def _json(url, corpo=None, prazo_s=60):
    dados = json.dumps(corpo).encode() if corpo is not None else None
    req = urllib.request.Request(url, data=dados, headers={"Content-Type": "application/json", "Origin": PONTE})
    with urllib.request.urlopen(req, timeout=prazo_s) as r:
        return json.loads(r.read())


def produtos(log):
    estado = tentar(lambda: _json(f"{PONTE}/api/separacao/state"), log, "lote da separação")
    saida = {}
    for i in estado.get("items", []):
        k = chave(i)
        if not k or k in saida:
            continue
        nome = (i.get("title") or "") + (f" ({i['variation']})" if i.get("variation") else "")
        saida[k] = {"nome": nome.strip(), "anuncio": str(i.get("product_id") or ""), "canal": i.get("channel", "")}
    return saida


def fotos_do_anuncio(anuncio, log):
    """URLs das fotos de um anúncio MLB: primeiro pela ponte (API oficial do Mercado Livre com a conta da loja);
    sem conta conectada, pela página do anúncio no Firecrawl local (o ML costuma recusar robôs na página)."""
    m = re.match(r"^(ML[A-Z])-?(\d+)$", anuncio.upper())
    if not m:
        return []
    try:
        r = _json(f"{PONTE}/api/ml/fotos?item={m.group(1)}{m.group(2)}")
    except Exception as e:                 # 400 = sem conta conectada ou anúncio de outra conta
        log.info("%s: a ponte não trouxe as fotos (%s)", anuncio, e)
        r = None
    if r and r.get("fotos"):
        return r["fotos"]
    url = f"https://produto.mercadolivre.com.br/{m.group(1)}-{m.group(2)}"
    r = tentar(lambda: _json(f"{FIRECRAWL}/v1/scrape", {"url": url, "formats": ["rawHtml"], "onlyMainContent": False}, 120),
               log, f"ler anúncio {anuncio}")
    bruto = ((r or {}).get("data") or {}).get("rawHtml") or ""
    if "suspicious-traffic" in bruto:
        log.warning("%s: o Mercado Livre recusou a leitura da página (proteção contra robôs); conecte a conta na ponte", anuncio)
        return []
    # fotos do produto: D_NQ_NP_<id>-O.webp/jpg (O = original); tira repetidas pelo id
    ids, urls = set(), []
    for u in re.findall(r"https://http2\.mlstatic\.com/D_(?:NQ_NP_)?(?:2X_)?([0-9A-Za-z_-]+?)-[A-Z]\.(?:webp|jpg)", bruto):
        if u not in ids:
            ids.add(u)
            urls.append(f"https://http2.mlstatic.com/D_NQ_NP_2X_{u}-F.jpg")
    return urls


def baixar_png(url, destino, log):
    def pega():
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (bancada-visao)"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    bruto = tentar(pega, log, f"baixar {url[-50:]}", tentativas=3)
    if not bruto:
        return False
    try:
        img = Image.open(io.BytesIO(bruto)).convert("RGB")
    except Exception:
        return False
    if min(img.size) < 200:
        return False
    tmp = destino + ".tmp.png"
    img.save(tmp, "PNG", optimize=True)
    os.replace(tmp, destino)
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-fotos", type=int, default=6)
    args = ap.parse_args()
    log = iniciar_log("buscar_referencias")
    lista = produtos(log)
    os.makedirs(REFERENCIAS, exist_ok=True)
    arq_nomes = os.path.join(REFERENCIAS, "nomes.json")
    nomes = json.load(open(arq_nomes, encoding="utf-8")) if os.path.exists(arq_nomes) else {}
    feitos = sem_ml = 0
    with Prazo(prazo(len(lista), base=60, por_unidade=90), log, f"referências de {len(lista)} produtos") as p:
        for k, info in lista.items():
            p.conferir()
            pasta = os.path.join(REFERENCIAS, seguro(k))
            nomes[seguro(k)] = info["nome"]
            ja = [f for f in os.listdir(pasta)] if os.path.isdir(pasta) else []
            if ja:
                continue
            urls = fotos_do_anuncio(info["anuncio"], log)
            if not urls:
                sem_ml += 1
                log.info("%s (%s): sem fotos do anúncio; entra pelos recortes da bancada", info["nome"][:50], info["canal"])
                continue
            os.makedirs(pasta, exist_ok=True)
            n = 0
            for u in urls[:args.max_fotos]:
                if baixar_png(u, os.path.join(pasta, f"{n + 1:02d}.png"), log):
                    n += 1
            feitos += 1
            log.info("%s: %d fotos", info["nome"][:60], n)
            time.sleep(1.0)                 # uma página por segundo: educado com o site
    with open(arq_nomes + ".tmp", "w", encoding="utf-8") as f:
        json.dump(nomes, f, ensure_ascii=False, indent=1)
    os.replace(arq_nomes + ".tmp", arq_nomes)
    log.info("pronto: %d produtos com fotos novas, %d sem anúncio do ML", feitos, sem_ml)
    return 0


if __name__ == "__main__":
    sys.exit(main())
