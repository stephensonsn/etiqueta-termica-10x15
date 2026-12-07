import os
import time

from indice import Indice
from youtube import CanalSimulado, CotaEsgotada, Envio, descricao, titulo

DIA = 86400


def novo(tmp_path, cfg, log, canal=None):
    ind = Indice(str(tmp_path / "indice.jsonl"))
    canal = canal or CanalSimulado(str(tmp_path / "sim.jsonl"))
    return ind, canal, Envio(ind, canal, cfg, log, esperar=lambda s: None)


def item(tmp_path, n, inicio):
    arq = tmp_path / f"v{n}.mp4"
    arq.write_bytes(b"x" * 100)
    return {"id": f"v{n}", "arquivo": str(arq), "rastreio": f"33201975826{n:02d}", "final": f"826{n:02d}",
            "canal": "TikTok", "inicio": inicio, "duracao": 40, "marcas": [[3.0, "Mãos vazias"]], "sha256": "abc"}


def test_titulo_e_descricao_sem_dado_do_comprador():
    it = {"rastreio": "3300000082641", "final": "82641", "canal": "TikTok", "inicio": 1796612929,
          "duracao": 41, "marcas": [[3.2, "Mãos vazias"], [35, "Caixa à direita"]], "sha256": "f" * 64}
    assert titulo(it).startswith("Embalagem 82641 | 3300000082641 | ")
    d = descricao(it)
    assert "0:03 Mãos vazias" in d and "0:35 Caixa à direita" in d and "f" * 64 in d


def test_indice_nao_duplica_e_sobrevive_a_linha_cortada(tmp_path):
    ind = Indice(str(tmp_path / "i.jsonl"))
    ind.adicionar({"id": "a", "rastreio": "1", "inicio": 1})
    ind.adicionar({"id": "a", "rastreio": "1", "inicio": 1})
    ind.atualizar("a", estado="enviado", youtube_id="Y")
    with open(tmp_path / "i.jsonl", "a") as f:
        f.write('{"id": "a", "estado": "err')            # queda de energia no meio da linha
    ind2 = Indice(str(tmp_path / "i.jsonl"))
    assert len(ind2.todos()) == 1 and ind2.obter("a")["estado"] == "enviado"


def test_envia_uma_vez_so_e_reprocesso_nao_reenvia(tmp_path, cfg, log):
    ind, canal, env = novo(tmp_path, cfg, log)
    ind.adicionar(item(tmp_path, 1, time.time()))
    assert env.processar_fila() == 1
    assert env.processar_fila() == 0
    v = ind.obter("v1")
    assert v["estado"] == "enviado" and v["youtube_id"].startswith("SIM-")
    linhas = open(tmp_path / "sim.jsonl").read().count('"acao": "enviar"')
    assert linhas == 1


def test_falha_de_rede_tenta_de_novo(tmp_path, cfg, log):
    ind, canal, env = novo(tmp_path, cfg, log, CanalSimulado(str(tmp_path / "s.jsonl"), falhar=2))
    ind.adicionar(item(tmp_path, 1, time.time()))
    assert env.processar_fila() == 1
    assert ind.obter("v1")["estado"] == "enviado"


def test_cota_esgotada_pausa(tmp_path, cfg, log):
    class SemCota(CanalSimulado):
        def enviar(self, *a):
            raise CotaEsgotada("uploadLimitExceeded")
    ind, canal, env = novo(tmp_path, cfg, log, SemCota(str(tmp_path / "s.jsonl")))
    ind.adicionar(item(tmp_path, 1, time.time()))
    assert env.processar_fila() == 0 and env.pausa_ate > time.time()
    assert ind.obter("v1")["estado"] == "gravado"


def test_limpeza_90_dias_respeita_protegidos(tmp_path, cfg, log):
    ind, canal, env = novo(tmp_path, cfg, log)
    agora = time.time()
    for n, idade in ((1, 100), (2, 100), (3, 100), (4, 10)):
        ind.adicionar(item(tmp_path, n, agora - idade * DIA))
    env.processar_fila(agora)
    env.proteger("v2")                                        # reclamação aberta pela página
    canal.protegidos.add(ind.obter("v3")["youtube_id"])        # protegido direto no Studio
    # simula que foram enviados há 5 dias
    for n in (1, 2, 3, 4):
        ind.atualizar(f"v{n}", enviado_em=agora - 5 * DIA)
    locais, remotos = env.limpar(agora)
    assert remotos == 1 and ind.obter("v1")["youtube_apagado"]
    assert not ind.obter("v2").get("youtube_apagado") and not ind.obter("v3").get("youtube_apagado")
    assert ind.obter("v3")["protegido"]
    assert not ind.obter("v4").get("youtube_apagado")           # só 10 dias
    # cópia local: apagada depois de 3 dias do envio, menos a protegida
    assert not os.path.exists(ind.obter("v1")["arquivo"]) and not os.path.exists(ind.obter("v4")["arquivo"])
    assert os.path.exists(ind.obter("v2")["arquivo"])
    assert env.limpar(agora) == (0, 0)                          # idempotente


def test_limite_por_dia(tmp_path, cfg, log):
    cfg["youtube"]["envios_por_dia"] = 2
    ind, canal, env = novo(tmp_path, cfg, log)
    for n in range(1, 5):
        ind.adicionar(item(tmp_path, n, time.time() - 100 + n))
    assert env.processar_fila() == 2
    assert sum(1 for v in ind.todos() if v["estado"] == "gravado") == 2
