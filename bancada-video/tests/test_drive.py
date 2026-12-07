"""Drive com API falsa: pastas por mês, espaço (80% avisa, 95% para), 90 dias, protegidos, link só sob pedido."""
import logging
import os
import time

from indice import Indice
from nuvem_drive import CanalDrive
from youtube import Envio


class ApiFalsa:
    def __init__(self):
        self.pastas, self.arquivos, self.links, self.usado, self.limite = {}, {}, [], 0, 15 * 10**9
        self.n = 0

    def achar_pasta(self, nome, pai=None):
        return next((i for i, (n, p) in self.pastas.items() if n == nome and p == pai), None)

    def criar_pasta(self, nome, pai=None):
        self.n += 1
        self.pastas[f"p{self.n}"] = (nome, pai)
        return f"p{self.n}"

    def enviar(self, arquivo, nome, pai, descricao, prazo):
        self.n += 1
        self.arquivos[f"f{self.n}"] = {"nome": nome, "pai": pai, "descricao": descricao}
        return f"f{self.n}"

    def apagar(self, fid):
        del self.arquivos[fid]

    def mover(self, fid, para):
        self.arquivos[fid]["pai"] = para

    def listar(self, pai):
        return {i for i, a in self.arquivos.items() if a["pai"] == pai}

    def cota(self):
        return self.usado, self.limite

    def liberar_link(self, fid):
        self.links.append(fid)
        return f"https://drive.google.com/file/d/{fid}/view"


def _video(tmp_path, dia, nome):
    pasta = tmp_path / "videos" / dia
    pasta.mkdir(parents=True, exist_ok=True)
    arq = pasta / nome
    arq.write_bytes(b"0" * 2048)
    return str(arq)


def test_drive_envia_por_mes_protege_limpa_e_link(cfg, tmp_path):
    api = ApiFalsa()
    indice = Indice(str(tmp_path / "indice.jsonl"))
    envio = Envio(indice, CanalDrive(api), cfg, logging.getLogger("t"), esperar=lambda s: None)
    velho = time.time() - 100 * 86400
    indice.adicionar({"id": "a", "arquivo": _video(tmp_path, "2026-08-01", "a.mp4"), "final": "0001", "rastreio": "BR1",
                      "pedido": "P1", "canal": "Shopee", "inicio": velho, "itens": [{"titulo": "Copo", "quantidade": 2}]})
    indice.adicionar({"id": "b", "arquivo": _video(tmp_path, "2026-12-07", "b.mp4"), "final": "0002", "rastreio": "BR2",
                      "canal": "Shopee", "inicio": velho})
    indice.adicionar({"id": "c", "arquivo": _video(tmp_path, "2026-12-07", "c.mp4"), "final": "0003", "rastreio": "BR3",
                      "canal": "Shopee", "inicio": time.time()})
    assert envio.processar_fila() == 3
    a = indice.obter("a")
    assert a["nuvem"] == "drive" and api.pastas[api.arquivos[a["youtube_id"]]["pai"]][0] == "2026-08"
    assert "pedido P1" in api.arquivos[a["youtube_id"]]["nome"] and "2 x Copo" in api.arquivos[a["youtube_id"]]["descricao"]
    assert api.links == [], "nada fica público sem pedir"
    link = envio.link("c")
    assert link.endswith("/view") and indice.obter("c")["link"] == link
    assert envio.link("c") == link and api.links == [indice.obter("c")["youtube_id"]], "não libera duas vezes"

    envio.proteger("a")
    locais, remotos = envio.limpar()
    assert remotos == 1, "só o b (velho, sem proteção) sai do Drive"
    assert indice.obter("a")["youtube_id"] in api.arquivos and indice.obter("b")["youtube_id"] not in api.arquivos


def test_espaco_avisa_e_para(cfg, tmp_path):
    api = ApiFalsa()
    indice = Indice(str(tmp_path / "indice.jsonl"))
    envio = Envio(indice, CanalDrive(api), cfg, logging.getLogger("t"), esperar=lambda s: None)
    indice.adicionar({"id": "a", "arquivo": _video(tmp_path, "2026-12-07", "a.mp4"), "final": "1", "rastreio": "R1", "canal": "x", "inicio": time.time()})
    api.usado = int(api.limite * 0.85)
    assert envio.processar_fila() == 1 and envio.aviso_espaco == "quase"
    indice.adicionar({"id": "b", "arquivo": _video(tmp_path, "2026-12-07", "b.mp4"), "final": "2", "rastreio": "R2", "canal": "x", "inicio": time.time()})
    api.usado = int(api.limite * 0.96)
    assert envio.processar_fila() == 0 and envio.aviso_espaco == "cheio"
    assert indice.obter("b")["estado"] == "gravado" and os.path.exists(indice.obter("b")["arquivo"]), "fica no computador"


def test_sem_login_nao_envia_nem_apaga(cfg, tmp_path):
    indice = Indice(str(tmp_path / "indice.jsonl"))
    envio = Envio(indice, None, cfg, logging.getLogger("t"))
    indice.adicionar({"id": "a", "arquivo": _video(tmp_path, "2026-12-07", "a.mp4"), "final": "1", "rastreio": "R1", "canal": "x", "inicio": time.time()})
    assert envio.processar_fila() == 0 and envio.limpar() == (0, 0)
    envio.trocar_canal(CanalDrive(ApiFalsa()))
    assert envio.processar_fila() == 1, "depois do QR, envia sem reiniciar"


class _Resp:
    def __init__(self, d):
        import json
        self.b = json.dumps(d).encode()

    def read(self):
        return self.b

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_login_tv_mostra_codigo_e_grava_token(tmp_path):
    import json
    import urllib.parse
    from nuvem_drive import ESCOPO, LoginTV
    (tmp_path / "client_secret_tv.json").write_text(json.dumps({"installed": {"client_id": "cid", "client_secret": "seg"}}))
    respostas = [{"error": "authorization_pending"}, {"access_token": "AT", "refresh_token": "RT", "expires_in": 3600}]
    pedidos = []

    def abrir(req, timeout=None):
        corpo = dict(urllib.parse.parse_qsl(req.data.decode()))
        pedidos.append(corpo)
        if req.full_url.endswith("/device/code"):
            assert corpo["scope"] == ESCOPO
            return _Resp({"device_code": "DC", "user_code": "ABCD-EFGH", "verification_url": "https://www.google.com/device", "interval": 1})
        return _Resp(respostas.pop(0))

    login = LoginTV(str(tmp_path / "client_secret_tv.json"), str(tmp_path / "token-drive.json"), logging.getLogger("t"),
                    abrir=abrir, esperar=lambda s: None)
    p = login.iniciar()
    assert p["codigo"] == "ABCD-EFGH" and "google.com/device" in p["endereco"]
    login._fio.join(5)
    assert login.conectado and login.situacao == "conectado"
    tok = json.loads((tmp_path / "token-drive.json").read_text())
    assert tok["refresh_token"] == "RT" and tok["scopes"] == [ESCOPO]
