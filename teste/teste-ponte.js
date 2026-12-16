// Ponte (servidor + fila) numa pasta temporária, sem impressora: rotas, acesso, trava de envio
// repetido, imprimir uma, reimprimir uma e reimprimir várias em sequência.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { subir, RAIZ } = require('./ponte-teste');

const ML = fs.readFileSync(path.join(RAIZ, 'exemplos', 'mercado-livre-exemplo.txt'), 'utf8');
const SHOPEE = fs.readFileSync(path.join(RAIZ, 'exemplos', 'shopee-exemplo.txt'), 'utf8');
const EXT = 'chrome-extension://gnlbmakkaeblkpldbimblkgjoldhnjkl';

(async () => {
  const p = await subir();
  try {
    // ---------- rotas e acesso ----------
    assert.equal((await p.pedir('GET', '/saude')).txt, 'ok');
    const est = await p.estado();
    assert(est && est.config && Array.isArray(est.pedidos), '/api/estado responde');
    assert.equal((await p.pedir('GET', '/painel')).status, 200);
    assert.equal((await p.pedir('GET', '/api/estado', undefined, { origin: 'https://site-qualquer.com' })).status, 403, 'site de fora não lê o painel');
    assert.equal((await p.pedir('GET', '/api/estado', undefined, { origin: EXT })).status, 403, 'extensão não lê o painel inteiro');
    assert.equal((await p.pedir('GET', '/api/tiktok/impressos', undefined, { origin: EXT })).status, 200, 'extensão confere os impressos');
    let cr;
    // Mercado Livre pela extensão (02/12): envios já impressos e pedidos em aberto (só a extensão)
    const mi = await p.pedir('GET', '/api/ml/impressos', undefined, { origin: EXT });
    assert.equal(mi.status, 200, 'extensão confere os envios do ML já impressos');
    assert.ok(Array.isArray(mi.json.envios));
    assert.equal((await p.pedir('GET', '/api/ml/impressos', undefined, { origin: 'https://site-qualquer.com' })).status, 403, 'site de fora não lê os envios');
    assert.equal((await p.pedir('POST', '/api/automacao/abertos', { loja: 'mercadoLivre', pedidos: [] }, { origin: 'https://site-qualquer.com' })).status, 403, 'site de fora não mexe na separação');
    assert.equal((await p.pedir('POST', '/api/automacao/abertos', { loja: 'shopee', pedidos: [] }, { origin: EXT })).status, 400, 'loja desconhecida recusada');
    cr = await p.pedir('OPTIONS', '/api/automacao/abertos', undefined, { origin: EXT, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' });
    assert.equal(cr.status, 204, 'preflight dos pedidos em aberto aceito');
    // comprador e apelido do ML (03/12): só a extensão grava; lixo é descartado
    assert.equal((await p.pedir('POST', '/api/ml/compradores', { compradores: [{ envio: '40000000099', comprador: 'Cliente Teste', nick: 'CLIENTETESTE01' }] }, { origin: 'https://site-qualquer.com' })).status, 403, 'site de fora não grava comprador');
    cr = await p.pedir('POST', '/api/ml/compradores', { compradores: [{ envio: '40000000099', venda: '2000000000000099', comprador: 'Cliente Teste', nick: 'CLIENTETESTE01' }, { envio: 'abc', comprador: 'x' }] }, { origin: EXT });
    assert.equal(cr.status, 200, 'extensão grava o comprador');
    assert.equal(cr.json.recebidos, 1, "envio inválido descartado");
    // 16/12/2026: produtos do envio (para a Separação); lixo filtrado
    cr = await p.pedir('POST', '/api/ml/compradores', { compradores: [{ envio: '40000000098', venda: '2000000000000098', produtos: [
      { titulo: 'Squishy Teste', variacao: 'Cor: Azul', sku: 'SKU-TESTE-1', qtd: '2', anuncio: 'MLB1234567' },
      { titulo: '', qtd: 1 }, { titulo: 'Anuncio estranho', qtd: 99999, anuncio: 'XYZ' }] }] }, { origin: EXT });
    assert.equal(cr.json.recebidos, 1, 'envio só com produtos também entra');
    const pu = await p.pedir('POST', '/api/pulso', { versao: 't' }, { origin: EXT });
    assert.equal(typeof pu.json.automacao.mercadoLivre, 'boolean', 'pulso devolve a chave do Mercado Livre');
    // acesso da extensão a 127.0.0.1 retido no Chrome (02/12): o background precisa de CORS
    cr = await p.pedir('OPTIONS', '/api/tiktok/arquivos', undefined, { origin: EXT, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' });
    assert.equal(cr.status, 204, 'preflight da extensão aceito');
    assert.equal(cr.cab['access-control-allow-origin'], EXT);
    assert.match(cr.cab['access-control-allow-headers'] || '', /Content-Type/i);
    cr = await p.pedir('GET', '/api/tiktok/impressos', undefined, { origin: EXT });
    assert.equal(cr.cab['access-control-allow-origin'], EXT, 'impressos com CORS para a extensão');
    cr = await p.pedir('OPTIONS', '/api/estado', undefined, { origin: EXT, 'access-control-request-method': 'GET' });
    assert.notEqual(cr.cab['access-control-allow-origin'], EXT, 'CORS só nas rotas da extensão');
    cr = await p.pedir('OPTIONS', '/api/tiktok/arquivos', undefined, { origin: 'https://site-qualquer.com', 'access-control-request-method': 'POST' });
    assert.notEqual(cr.cab['access-control-allow-origin'], 'https://site-qualquer.com', 'site de fora sem CORS');
    // ---------- pulso da extensão (watchdog) e impressão automática por loja ----------
    cr = await p.pedir('OPTIONS', '/api/pulso', undefined, { origin: EXT, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' });
    assert.equal(cr.status, 204, 'preflight do pulso aceito');
    assert.equal(cr.cab['access-control-allow-origin'], EXT);
    assert.equal((await p.pedir('POST', '/api/pulso', {}, { origin: 'https://site-qualquer.com' })).status, 403, 'site de fora não manda pulso');
    let saude = (await p.pedir('GET', '/api/saude/detalhe')).json;
    assert(Array.isArray(saude.checks) && saude.checks.some((c) => c.nome === 'extensao.pulso'), 'saúde lista os checks');
    // app escolhe só o Mercado Livre: o pulso devolve TikTok desligado, com a hora da escolha
    await p.pedir('POST', '/api/config', { automacao: { ligado: true, lojas: { mercadoLivre: true, tiktok: false } } });
    let pr = await p.pedir('POST', '/api/pulso', { automacao: true, automacaoEm: 1, versao: '1.9.0' }, { origin: EXT });
    assert.equal(pr.status, 200, pr.txt);
    assert.equal(pr.cab['access-control-allow-origin'], EXT, 'pulso com CORS');
    assert.equal(pr.json.automacao.tiktok, false, 'escolha do app (mais nova) vale para a extensão');
    assert(pr.json.automacao.em > 1);
    // 14/12/2026: a extensão dizer "ligada" (mesmo com hora mais nova) não religa o TikTok; só o app manda
    pr = await p.pedir('POST', '/api/pulso', { automacao: true, automacaoEm: Date.now() + 1000 }, { origin: EXT });
    assert.equal(pr.json.automacao.tiktok, false, 'a extensão não religa o que o app desligou');
    assert.equal((await p.estado()).config.automacao.lojas.tiktok, false);
    // Windows: a chave da atualização automática fica gravada (windows/atualizar.ps1 lê do config.json)
    await p.pedir('POST', '/api/config', { atualizarSozinho: false });
    assert.equal((await p.estado()).config.atualizarSozinho, false);
    await p.pedir('POST', '/api/config', { atualizarSozinho: 'sim' });
    assert.equal((await p.estado()).config.atualizarSozinho, false, 'só aceita sim/não de verdade');
    // "Selecionar todas" e chave geral desligada
    await p.pedir('POST', '/api/config', { automacao: { lojas: { mercadoLivre: true, tiktok: true } } });
    let au = (await p.estado()).config.automacao;
    assert.deepEqual(au.lojas, { mercadoLivre: true, tiktok: true, shopee: false }, 'selecionar todas marca as duas; Shopee nasce desligada');
    // 15/12/2026: "Interromper a automação" no aviso da aba: só desmarca a loja, só pela extensão
    let ri = await p.pedir('POST', '/api/automacao/interromper', { loja: 'mercadoLivre' }, { origin: EXT });
    assert.equal(ri.status, 200, ri.txt);
    assert.equal((await p.estado()).config.automacao.lojas.mercadoLivre, false, 'interromper desmarca o ML');
    assert.equal((await p.estado()).config.automacao.lojas.tiktok, true, 'e só ele');
    ri = await p.pedir('POST', '/api/automacao/interromper', { loja: 'outra' }, { origin: EXT });
    assert.equal(ri.status, 400, 'loja desconhecida recusada');
    ri = await p.pedir('POST', '/api/automacao/interromper', { loja: 'tiktok' }, { origin: 'https://site-ruim.com' });
    assert.equal(ri.status, 403, 'outro site não desliga nada');
    await p.pedir('POST', '/api/config', { automacao: { lojas: { mercadoLivre: true } } });
    await p.pedir('POST', '/api/config', { automacao: { ligado: false } });
    pr = await p.pedir('POST', '/api/pulso', { automacao: true, automacaoEm: 2 }, { origin: EXT });
    assert.equal(pr.json.automacao.tiktok, false, 'chave geral desligada = TikTok desligado');
    assert.equal((await p.pedir('GET', '/api/ml-etiquetas')).json.ligado, false, 'chave geral desligada = ML desligado');
    // pedidos parados por dado fiscal: agrupados por produto, com a página de edição
    const prod = { id: '1738525246272276213', nome: 'Squishy', variacao: 'Rosa', imagem: 'https://p16.exemplo/a.jpg', url: 'https://seller-br.tiktok.com/product/edit/1738525246272276213?shop_region=BR#etiqueta-fiscal' };
    await p.pedir('POST', '/api/pulso', { automacao: false, automacaoEm: 3, fiscais: [
      { pedido: '587528249564496919', motivo: 'faltam dados fiscais (33009007)', quando: 1, produtos: [prod] },
      { pedido: '587528249564496920', motivo: 'faltam dados fiscais (33009007)', quando: 2, produtos: [prod] },
      { pedido: '587528249564496921', produtos: [{ ...prod, id: '9', url: 'https://site-ruim.com/x' }] },
    ] }, { origin: EXT });
    const fis = (await p.pedir('GET', '/api/pendencias-fiscais')).json;
    assert.equal(fis.itens.length, 2, 'uma linha por produto');
    const sq = fis.itens.find((i) => i.produto.id === prod.id);
    assert.deepEqual(sq.pedidos, ['587528249564496919', '587528249564496920']);
    assert.equal(sq.produto.url, prod.url, 'Resolver abre a página do produto');
    assert.equal(fis.itens.find((i) => i.produto.id === '9').produto.url, '', 'URL de outro site é descartada');
    // produto corrigido: o pulso seguinte vem sem ele e a linha sai
    await p.pedir('POST', '/api/pulso', { automacao: false, automacaoEm: 3, fiscais: [] }, { origin: EXT });
    assert.equal((await p.pedir('GET', '/api/pendencias-fiscais')).json.itens.length, 0, 'resolvido sai da lista');
    // 03/12: extensão sem acesso ao site do ML (Chrome "em sites específicos") com o ML ligado: pendência
    await p.pedir('POST', '/api/ml-etiquetas/config', { ligado: true });
    await p.pedir('POST', '/api/pulso', { automacao: false, automacaoEm: 3, semAcessoMl: true }, { origin: EXT });
    const semAcesso = () => p.pedir('GET', '/api/pendencias').then((x) => x.json.pendencias.some((q) => /sem acesso ao site/.test(q.texto)));
    assert.ok(await semAcesso(), 'sem acesso ao ML vira pendência');
    await p.pedir('POST', '/api/pulso', { automacao: false, automacaoEm: 3 }, { origin: EXT });
    assert.ok(!(await semAcesso()), 'acesso liberado: a pendência sai');
    await p.pedir('POST', '/api/ml-etiquetas/config', { ligado: false });
    // endereço: CEP inválido não entra; válido entra
    let r = await p.pedir('POST', '/api/tiktok/enderecos', { lista: [{ rastreio: '3320100000009', rua: 'Rua X', cidade: 'Y', cep: '123' }] }, { origin: EXT });
    assert.equal(r.json.recebidos, 0);
    r = await p.pedir('POST', '/api/tiktok/enderecos', { lista: [{ rastreio: '3320100000009', nome: 'FULANO', rua: 'Rua X', numero: '1', cidade: 'Y', uf: 'SP', cep: '01310100' }] }, { origin: EXT });
    assert.equal(r.json.recebidos, 1);

    // ---------- Mercado Livre pelo botão do site (imitação do Zebra Browser Print) ----------
    assert.equal((await p.pedir('GET', '/default', undefined, { origin: 'https://www.mercadolivre.com.br' })).status, 200);
    r = await p.pedir('POST', '/write', JSON.stringify({ device: {}, data: ML }), { origin: 'https://www.mercadolivre.com.br', 'content-type': 'text/plain' });
    assert.equal(r.status, 200);
    const itens = await p.esperar(async () => { const e = await p.estado(); return e.pedidos.filter((x) => x.tipo !== 'erro').length ? e.pedidos : null; });
    assert(itens, 'etiqueta do ML entrou na lista');
    const qtdMl = itens.length;
    assert(itens.every((x) => x.estado === 'aguardando'), 'modo conferir: não imprime sozinho');
    assert.equal(p.impressos().length, 0);

    // o mesmo arquivo de novo em menos de 3 min (clique duplo, API + Downloads): ignorado
    await p.pedir('POST', '/write', JSON.stringify({ device: {}, data: ML }), { origin: 'https://www.mercadolivre.com.br', 'content-type': 'text/plain' });
    await p.esperar(async () => /ignorad|já veio/.test(await p.log()), 10000);
    assert.equal((await p.estado()).pedidos.length, qtdMl, 'repetido não duplica a etiqueta');

    // ---------- imprimir uma e reimprimir a mesma ----------
    const um = itens[itens.length - 1].jid;
    r = await p.pedir('POST', `/api/pedido/${um}/imprimir`);
    assert.equal(r.status, 200, r.txt);
    assert.equal(p.impressos().length, 1);
    r = await p.pedir('POST', `/api/pedido/${um}/imprimir`);
    assert.equal(r.status, 200, 'reimprimir não é barrado pela trava de repetido');
    assert.equal(p.impressos().length, 2);
    const item = (await p.estado()).pedidos.find((x) => x.jid === um);
    assert.equal(item.impressoes, 2);
    assert.equal(item.estado, 'impresso');

    // ---------- conferência do papel: suspeita quando a conexão cai e pergunta à pessoa ----------
    const ble = (conectada, x = {}) => p.pedir('POST', '/api/ble/estado', { conectada, nome: 'X', jaRespondeu: false, respondeAgora: false, ...x });
    const ver = async () => (await p.estado()).pedidos.find((x) => x.jid === um);
    assert(!(await ver()).suspeita && !(await ver()).conferido);
    await ble(true); await ble(false);
    assert(/conexão/.test((await ver()).suspeita), 'queda logo depois do envio vira suspeita');
    assert((await p.pedir('GET', '/api/pendencias')).txt.includes('confira o papel'), 'a suspeita aparece no ícone da extensão');
    assert.deepEqual((await p.pedir('POST', '/api/conferir-papel', { ok: [um] })).json, { ok: 1, falhou: 0 });
    assert((await ver()).conferido && !(await ver()).suspeita);
    await ble(true); await ble(false);
    assert(!(await ver()).suspeita, 'a já confirmada não volta a ser suspeita');
    const saidas = p.impressos().length;
    assert.deepEqual((await p.pedir('POST', '/api/conferir-papel', { falhou: [um, 'nao-existe'] })).json, { ok: 0, falhou: 1 });
    assert.equal((await ver()).estado, 'erro');
    await p.pedir('POST', '/api/config', { imprimir: 'direto' });
    await new Promise((ok) => setTimeout(ok, 6000));
    assert.equal(p.impressos().length, saidas, 'nunca reimprime sozinha o que saiu com erro: espera a pessoa mandar');
    await p.pedir('POST', '/api/config', { imprimir: 'conferir' });
    assert.equal((await p.pedir('POST', `/api/pedido/${um}/imprimir`)).status, 200);
    assert.equal((await ver()).conferido, false, 'reimpressa: pergunta de novo');
    await ble(true, { respondeAgora: true, jaRespondeu: true, estado: 4 });
    assert(/sem papel/.test((await ver()).suspeita), 'aviso da própria impressora vira suspeita');
    assert.equal((await p.pedir('POST', '/api/conferir-papel', {}, { origin: 'https://site-qualquer.com' })).status, 403);

    // ---------- reimprimir várias em sequência (painel: "Imprimir as N em sequência") ----------
    r = await p.pedir('POST', '/api/zpl', SHOPEE, { 'content-type': 'text/plain' });
    assert.equal(r.status, 200, r.txt);
    const todos = await p.esperar(async () => { const e = await p.estado(); return e.pedidos.length > qtdMl ? e.pedidos : null; });
    const ordem = todos.filter((x) => x.tipo !== 'erro').slice().reverse().map((x) => x.jid); // mais antigo primeiro, como o painel
    const antes = p.impressos().length;
    for (const jid of ordem) { r = await p.pedir('POST', `/api/pedido/${jid}/imprimir`); assert.equal(r.status, 200, r.txt); }
    const novos = p.impressos().slice(antes);
    assert.equal(novos.length, ordem.length, 'cada selecionada sai uma vez');
    assert.deepEqual(novos.map((n) => n.split('-').slice(1, 3).join('-')), ordem, 'saem na ordem do mais antigo');
    for (const n of novos) assert(fs.statSync(path.join(p.saida, n)).size > 1000, 'bytes de etiqueta de verdade (TSPL)');

    // item que não existe (ponte reiniciada): erro claro, não trava
    r = await p.pedir('POST', '/api/pedido/20000101000000-999/imprimir');
    assert.notEqual(r.status, 200);
    assert(/não encontrad/.test(r.txt));

    console.log(`ok: ponte isolada (rotas, acesso, ML pelo site, repetido ignorado, imprimir 1, reimprimir 1 e ${ordem.length} em sequência)`);
  } finally { p.parar(); }
  process.exit(0);
})().catch((e) => { console.error('FALHOU', e); process.exit(1); });
