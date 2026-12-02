# Análise REA: do pedido parado por dado fiscal à página do produto (02/12/2026)

Esta análise foi feita em 02/12/2026, por leitura do código público das páginas e por chamadas na conta logada do próprio vendedor (Trendtoybr). Não foi feito nenhum teste de segurança.

## TikTok Shop (seller-br.tiktok.com)

### Produto de cada pedido

O produto de cada pedido vem de `POST /api/fulfillment/order/get?aid=4068&locale=pt-BR`, com o corpo `{"main_order_id": ["<id>"]}`. É a mesma API que a automação já usava para os rastreios.

Os campos estão em `data.main_order[].sku_module[]` (e também em `fulfill_line_module[]`):

| Campo | Uso |
|---|---|
| `product_id` | id do produto, para montar a URL de edição |
| `product_name` | nome mostrado na lista "Resolver" |
| `sku_name` | variação (por exemplo, "Rosa") |
| `product_image.thumb_url_list[0]` | miniatura |
| `sku_id` | id da variação |

`fulfillment_module[].has_seller_sku_missing_issue` também existe, mas não indica se falta dado fiscal.

### Página de edição

A página de edição fica em `https://seller-br.tiktok.com/product/edit/<product_id>?shop_region=BR`. O endereço foi conferido abrindo o produto 1738525246272276213.

O bloco fiscal é o componente `tax_info_comp` do formulário de produto, visto no bundle da página de edição. O `extensao-chrome/produto.js` procura esse componente (ou um título com "fiscal", "tributária" ou "NCM"), rola a página até ele e o contorna em vermelho. O script só age quando o endereço tem a marca `#etiqueta-fiscal`, que o botão Resolver acrescenta.

### Outras APIs vistas no bundle de pedidos

- `/api/fulfillment/tax/detail`
- `/api/fulfillment/tax/sent`

Elas não foram usadas. Ficam como referência caso um dia seja preciso saber qual campo fiscal falta, antes de tentar emitir.

### Erro de cadastro

Quando falta dado fiscal, a emissão por `POST /api/fulfillment/invoice/create_by_platform` devolve `fail_reason.reason_code` 33009007 ou a mensagem "informações fiscais/obrigatórias". Nesse caso:

1. O pedido entra na lista "Resolver".
2. A automação tenta de novo pela API a cada 5 min, ou na hora em que o produto é salvo (`produto.js` avisa o background com a mensagem `fiscalAjustado`).
3. Quando a nota sai, a linha some e a rodada seguinte cria e imprime a etiqueta, se a automação do TikTok estiver ativa.

## Mercado Livre

- O anúncio de cada envio vem da busca de vendas que a ponte já fazia (`/orders/search`), em `order_items[].item.id` (MLB…), `title` e `variation_attributes`.
- A página para corrigir é `https://www.mercadolivre.com.br/anuncios/<MLB>/modificar`, onde ficam as características e os dados fiscais. Essa URL **não foi conferida ao vivo**: a página não abre de dentro de `vendedores.mercadolivre.com.br` por causa do CORS. Se ela não abrir direto no bloco fiscal, troque `urlAnuncio` em `src/mlEtiquetas.js`.
- O envio travado por cadastro é tentado de novo sozinho a cada 10 min.
