"""Fotos reais para as cenas do treinamento (07/12/2026), de bancos de imagens gratuitos, pelo Firecrawl local.

Nada é desenhado nem gerado por IA: a busca é no Google (via Firecrawl local, http://localhost:3002), só em bancos
de licença livre (Pexels, Unsplash, Pixabay). De cada página de foto lê o og:image, baixa e salva em PNG.

Saída (fora do git: o repositório é público e a licença dos bancos não deixa redistribuir as fotos soltas):
  treinamento/imagens/NN-cena/opcao-K.png     até 3 opções por cena
  treinamento/imagens/creditos.json           página, banco, licença e arquivo de cada foto
  treinamento/imagens/contato.png             folha de contato para escolher

Regras de script: log datado (imagens/buscar_imagens.log), prazo pelo volume, nova tentativa com espera
crescente na rede, reprocesso idempotente (cena com 3 opções é pulada; foto já baixada não baixa de novo).
Uso: ../.venv/bin/python buscar_imagens.py [--firecrawl http://localhost:3002]
"""
import argparse
import html
import io
import json
import logging
import os
import re
import sys
import time
import urllib.parse
import urllib.request

from PIL import Image, ImageDraw, ImageFont

PASTA = os.path.dirname(os.path.abspath(__file__))
SAIDA = os.path.join(PASTA, "imagens")
CREDITOS = os.path.join(SAIDA, "creditos.json")
LARGURA = 1920
OPCOES = 3
BANCOS = {
    "pexels.com": ("Pexels", "Licença Pexels: uso livre, sem atribuição obrigatória", r"/photo/[a-z0-9-]+-\d+/?$"),
    "unsplash.com": ("Unsplash", "Licença Unsplash: uso livre, sem atribuição obrigatória", r"/photos/[a-zA-Z0-9-]+$"),
    "pixabay.com": ("Pixabay", "Licença de conteúdo Pixabay: uso livre", r"/photos/[a-z0-9-]+-\d+/?$"),
}
# cena do vídeo (mesma ordem de gerar_video.CENAS) -> buscas em inglês (os bancos são em inglês)
CENAS = [
    ("01-por-que-gravar", ["warehouse worker packing order cardboard box", "ecommerce packing orders table"]),
    ("02-tres-areas", ["packing station table with boxes", "shipping packing workbench"]),
    ("03-duas-cameras", ["webcam on desk", "security camera mounted ceiling"]),
    ("04-etiqueta", ["shipping label on cardboard box", "barcode scanner package label"]),
    ("05-maos-vazias", ["empty open hands on table", "open palms hands top view"]),
    ("06-produto-quantidade", ["putting product into cardboard box", "packing items into box hands"]),
    ("07-fechar-caixa", ["sealing cardboard box with tape", "taping package box"]),
    ("08-caixa-direita", ["stack of sealed parcels ready to ship", "packages ready for shipping"]),
    ("09-o-que-nao-fazer", ["messy cluttered desk", "messy packing table"]),
    ("10-reclamacao", ["customer complaint online shopping phone", "unhappy customer opening package"]),
    ("11-resumo", ["delivery package at door", "parcel delivered doorstep"]),
]


def iniciar_log():
    os.makedirs(SAIDA, exist_ok=True)
    log = logging.getLogger("buscar_imagens")
    log.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S")
    for h in (logging.FileHandler(os.path.join(SAIDA, "buscar_imagens.log"), encoding="utf-8"), logging.StreamHandler()):
        h.setFormatter(fmt)
        log.addHandler(h)
    return log


def tentar(funcao, log, descricao, tentativas=3, espera=3.0):
    for n in range(1, tentativas + 1):
        try:
            return funcao()
        except Exception as e:
            if n == tentativas:
                log.warning("%s: desisti depois de %d tentativas: %s", descricao, n, e)
                return None
            log.info("%s: tentativa %d falhou (%s); nova em %.0f s", descricao, n, e, espera)
            time.sleep(espera)
            espera *= 2


def _post(url, corpo, prazo):
    req = urllib.request.Request(url, data=json.dumps(corpo).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=prazo) as r:
        j = json.loads(r.read())
    if not j.get("success"):
        raise RuntimeError(j.get("error") or "Firecrawl respondeu sem sucesso")
    return j["data"]


def banco_de(url):
    for dominio, dados in BANCOS.items():
        if dominio in url and re.search(dados[2], url):
            return dados
    return None


PAGINA_BUSCA = {   # busca do próprio banco (quando o buscador do Firecrawl local não responde)
    "pexels.com": "https://www.pexels.com/search/{}/",
    "pixabay.com": "https://pixabay.com/images/search/{}/",
    "unsplash.com": "https://unsplash.com/s/photos/{}",
}


def buscar(fc, termo, log):
    """Páginas de foto (não de busca) nos bancos livres: primeiro o buscador (Google/DuckDuckGo do Firecrawl
    local), depois a página de busca de cada banco. Unsplash+ (pago) fica de fora."""
    achados = []
    for dominio in BANCOS:
        dados = tentar(lambda: _post(f"{fc}/v1/search", {"query": f"site:{dominio} {termo}", "limit": 6}, 60),
                       log, f"busca '{termo}' em {dominio}", tentativas=1) or []
        urls = [d.get("url", "") for d in dados]
        if not any(banco_de(u) for u in urls):
            slug = urllib.parse.quote(termo.replace(" ", "-" if dominio == "unsplash.com" else " "))
            pagina = tentar(lambda: _post(f"{fc}/v1/scrape", {"url": PAGINA_BUSCA[dominio].format(slug), "formats": ["links"]}, 120),
                            log, f"página de busca {dominio} '{termo}'", tentativas=2) or {}
            urls = pagina.get("links", [])[:80]
        for u in urls:
            u = u.split("?")[0]
            if banco_de(u) and "plus.unsplash" not in u and "/s/photos/" not in u and "/search/" not in u and u not in achados:
                achados.append(u)
    return achados[:12]


def og_image(fc, pagina, log):
    dados = tentar(lambda: _post(f"{fc}/v1/scrape", {"url": pagina, "formats": ["rawHtml"], "onlyMainContent": False}, 90),
                   log, f"ler {pagina}")
    bruto = (dados or {}).get("rawHtml") or ""
    m = re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)', bruto) or \
        re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image', bruto)
    autor = re.search(r'<meta[^>]+name=["\'](?:author|twitter:creator)["\'][^>]+content=["\']([^"\']+)', bruto)
    titulo = re.search(r"<title>([^<]+)</title>", bruto)
    if not m:
        return None
    return {"imagem": html.unescape(m.group(1)), "autor": html.unescape(autor.group(1)) if autor else "",
            "titulo": html.unescape(titulo.group(1)).strip() if titulo else ""}


def ampliar(url):
    """Pede a versão grande ao CDN do banco (o og:image costuma vir pequeno)."""
    if "images.pexels.com" in url:
        return re.sub(r"\?.*$", "", url) + f"?auto=compress&cs=tinysrgb&w={LARGURA}"
    if "images.unsplash.com" in url:
        return re.sub(r"\?.*$", "", url) + f"?w={LARGURA}&q=85&fm=jpg"
    return url


def baixar_png(url, destino, log):
    def pega():
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (bancada-treinamento)"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    bruto = tentar(pega, log, f"baixar {url[:80]}")
    if not bruto:
        return False
    img = Image.open(io.BytesIO(bruto)).convert("RGB")
    if img.width < 800:
        log.info("pequena demais (%dx%d), pulei: %s", img.width, img.height, url[:80])
        return False
    if img.width > LARGURA:
        img = img.resize((LARGURA, int(img.height * LARGURA / img.width)), Image.LANCZOS)
    tmp = destino + ".tmp.png"
    img.save(tmp, "PNG", optimize=True)
    os.replace(tmp, destino)
    return True


def contato(creditos, log):
    """Folha de contato: uma linha por cena, as opções lado a lado, para escolher."""
    larg, alt, margem, rot = 420, 236, 16, 34
    linhas = [c for c, _ in CENAS]
    img = Image.new("RGB", (margem + OPCOES * (larg + margem), margem + len(linhas) * (alt + rot + margem)), (245, 245, 245))
    d = ImageDraw.Draw(img)
    try:
        f = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 20)
    except OSError:
        f = ImageFont.load_default()
    for i, cena in enumerate(linhas):
        y = margem + i * (alt + rot + margem)
        itens = [c for c in creditos if c["cena"] == cena]
        for k, c in enumerate(itens[:OPCOES]):
            x = margem + k * (larg + margem)
            foto = Image.open(os.path.join(SAIDA, c["arquivo"])).convert("RGB")
            foto.thumbnail((larg, alt))
            img.paste(foto, (x, y + rot))
            d.text((x, y + 6), f"{cena}  opção {k + 1}  ({c['banco']})", font=f, fill=(30, 30, 30))
        if not itens:
            d.text((margem, y + 6), f"{cena}: nenhuma foto achada", font=f, fill=(180, 40, 40))
    img.save(os.path.join(SAIDA, "contato.png"), "PNG", optimize=True)
    log.info("folha de contato: %s", os.path.join(SAIDA, "contato.png"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--firecrawl", default="http://localhost:3002")
    args = ap.parse_args()
    log = iniciar_log()
    creditos = []
    if os.path.exists(CREDITOS):
        with open(CREDITOS, encoding="utf-8") as f:
            creditos = json.load(f)
    vistas = {c["pagina"] for c in creditos}
    fim = time.time() + min(120 + 240 * len(CENAS), 4 * 3600)      # prazo pelo volume: base + 4 min por cena
    for cena, termos in CENAS:
        pasta = os.path.join(SAIDA, cena)
        os.makedirs(pasta, exist_ok=True)
        feitas = [c for c in creditos if c["cena"] == cena and os.path.exists(os.path.join(SAIDA, c["arquivo"]))]
        if len(feitas) >= OPCOES:
            log.info("%s: já tem %d opções", cena, len(feitas))
            continue
        for termo in termos:
            if len(feitas) >= OPCOES or time.time() > fim:
                break
            for pagina in buscar(args.firecrawl, termo, log):
                if len(feitas) >= OPCOES or time.time() > fim:
                    break
                if pagina in vistas:
                    continue
                vistas.add(pagina)
                info = og_image(args.firecrawl, pagina, log)
                if not info:
                    continue
                arquivo = os.path.join(cena, f"opcao-{len(feitas) + 1}.png")
                if not baixar_png(ampliar(info["imagem"]), os.path.join(SAIDA, arquivo), log):
                    continue
                banco, licenca, _ = banco_de(pagina)
                c = {"cena": cena, "arquivo": arquivo, "pagina": pagina, "banco": banco, "licenca": licenca,
                     "autor": info["autor"], "titulo": info["titulo"], "busca": termo,
                     "baixado_em": time.strftime("%Y-%m-%d %H:%M:%S")}
                creditos.append(c)
                feitas.append(c)
                with open(CREDITOS + ".tmp", "w", encoding="utf-8") as f:
                    json.dump(creditos, f, ensure_ascii=False, indent=1)
                os.replace(CREDITOS + ".tmp", CREDITOS)
                log.info("%s: opção %d de %s (%s)", cena, len(feitas), banco, pagina)
        if len(feitas) < OPCOES:
            log.warning("%s: só %d opções", cena, len(feitas))
    if time.time() > fim:
        log.warning("passou do prazo; rode de novo para continuar de onde parou")
    contato(creditos, log)
    faltam = [c for c, _ in CENAS if sum(1 for x in creditos if x["cena"] == c) == 0]
    log.info("pronto: %d fotos; cenas sem foto: %s", len(creditos), ", ".join(faltam) or "nenhuma")
    return 0


if __name__ == "__main__":
    sys.exit(main())
