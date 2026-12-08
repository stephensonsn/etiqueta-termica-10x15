"""Checklist A4 de um dia futuro, sem passar pelo lote da Separação (08/12/2026).

Uso: python3 lista_dia.py < itens.json > checklist.pdf
Entrada: lista JSON de itens no formato de pedidos.importar_documento (channel, order, package, buyer, code,
tracking, title, sku, product_id, variation, quantity, status, ship_text, ship_date, ship_late).
Usado por scripts/pedidos-amanha.js: o pedido "Para enviar amanhã" do Mercado Livre ainda não entra no lote
(a etiqueta não está liberada), mas a separação dele pode ser impressa hoje com o mesmo layout de sempre.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from pdf_checklist import gerar_pdf  # noqa: E402
from pedidos import completar  # noqa: E402

CAMPOS = ('channel', 'order', 'package', 'buyer', 'code', 'tracking', 'title', 'sku', 'product_id',
          'variation', 'status', 'ship_text', 'ship_date')


def itens_validos(dados):
    if not isinstance(dados, list) or not dados:
        raise ValueError('nenhum item para o checklist')
    saida = []
    for bruto in dados:
        item = {c: str(bruto.get(c) or '') for c in CAMPOS}
        item['quantity'] = max(1, int(bruto.get('quantity') or 1))
        item['ship_late'] = bool(bruto.get('ship_late'))
        item.setdefault('comprador', item['buyer'])
        item['nick'] = ''
        saida.append(completar(item))
    return saida


def main():
    itens = itens_validos(json.loads(sys.stdin.read() or '[]'))
    sys.stdout.buffer.write(gerar_pdf(itens))


if __name__ == '__main__':
    main()
