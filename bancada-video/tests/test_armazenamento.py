"""Armazenamento (17/12/2026), com dados inventados: login pelo botão do Google (loopback + PKCE), só neste
computador apagando depois de 30 dias (reclamação nunca), troca de destino na hora e o Mac achado na rede."""
import base64
import hashlib
import json
import logging
import os
import time
import urllib.error
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading

import pytest

import mac as mod_mac
from mac import ClienteMac, candidatos, procurar_pontes
from nuvem_drive import ESCOPO, LoginGoogle

LOG = logging.getLogger("t")


@pytest.fixture
def bancada(cfg, log, tmp_path):
    from bancada import Bancada
    return Bancada(cfg, log, [])
CLIENTE = {"client_id": "123-teste.apps.googleusercontent.com", "client_secret": "segredo-de-teste"}


class _Resp:
    def __init__(self, dado):
        self.dado = json.dumps(dado).encode()

    def read(self):
        return self.dado

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


# ---------------------------------------------------------------- login do Google

def _login(tmp_path, respostas, cliente=CLIENTE):
    pedidos = []

    def abrir(req, timeout=None):
        corpo = dict(urllib.parse.parse_qsl(req.data.decode())) if req.data else {}
        pedidos.append((req.full_url, corpo))
        return _Resp(respostas.pop(0))
    login = LoginGoogle(str(tmp_path / "token-drive.json"), lambda novo=False: cliente, 8790, LOG, abrir=abrir)
    return login, pedidos


def test_url_do_google_tem_pkce_state_e_volta_local(tmp_path):
    login, _ = _login(tmp_path, [])
    url = urllib.parse.urlparse(login.url_login())
    q = dict(urllib.parse.parse_qsl(url.query))
    assert url.netloc == "accounts.google.com"
    assert q["redirect_uri"] == "http://127.0.0.1:8790/" and q["scope"] == ESCOPO
    assert q["code_challenge_method"] == "S256" and q["access_type"] == "offline" and len(q["state"]) > 20
    pedido = login._pedidos[q["state"]]
    desafio = base64.urlsafe_b64encode(hashlib.sha256(pedido["verificador"].encode()).digest()).rstrip(b"=").decode()
    assert q["code_challenge"] == desafio


def test_sem_credencial_avisa_o_painel(tmp_path):
    login, _ = _login(tmp_path, [], cliente=None)
    with pytest.raises(RuntimeError, match="painel"):
        login.url_login()


def test_retorno_troca_codigo_e_grava_token_com_client_id(tmp_path):
    login, pedidos = _login(tmp_path, [
        {"access_token": "AT", "refresh_token": "RT", "expires_in": 3600},
        {"access_token": "AT2"},
        {"user": {"emailAddress": "loja@exemplo.test"}, "storageQuota": {"usage": "1000", "limit": "16106127360"}}])
    state = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(login.url_login()).query))["state"]
    conta = login.retorno({"state": [state], "code": ["COD"]})
    url, corpo = pedidos[0]
    assert corpo["code"] == "COD" and corpo["code_verifier"] and corpo["redirect_uri"] == "http://127.0.0.1:8790/"
    tok = json.loads((tmp_path / "token-drive.json").read_text())
    assert tok["refresh_token"] == "RT" and tok["client_id"] == CLIENTE["client_id"] and tok["scopes"] == [ESCOPO]
    assert login.conectado and conta["email"] == "loja@exemplo.test" and conta["limite"] == 16106127360
    with pytest.raises(PermissionError):                     # o mesmo state não vale duas vezes
        login.retorno({"state": [state], "code": ["COD"]})


def test_retorno_de_outro_state_ou_cancelado(tmp_path):
    login, _ = _login(tmp_path, [])
    with pytest.raises(PermissionError):
        login.retorno({"state": ["inventado"], "code": ["X"]})
    state = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(login.url_login()).query))["state"]
    with pytest.raises(RuntimeError, match="cancelado"):
        login.retorno({"state": [state], "error": ["access_denied"]})
    assert not login.conectado


def test_state_vence_em_10_minutos(tmp_path):
    relogio = [1000.0]
    login = LoginGoogle(str(tmp_path / "t.json"), lambda novo=False: CLIENTE, 8790, LOG, relogio=lambda: relogio[0])
    state = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(login.url_login()).query))["state"]
    relogio[0] += 601
    with pytest.raises(PermissionError):
        login.retorno({"state": [state], "code": ["X"]})


def test_desconectar_apaga_token(tmp_path):
    (tmp_path / "token-drive.json").write_text("{}")
    login, _ = _login(tmp_path, [])
    login.desconectar()
    assert not login.conectado


# ---------------------------------------------------------------- só neste computador

def test_so_local_apaga_depois_de_30_dias_e_poupa_reclamacao(bancada, tmp_path):
    from youtube import Envio
    agora = time.time()
    arqs = {}
    for nome, dias, protegido in (("velho", 31, False), ("novo", 5, False), ("reclamacao", 60, True)):
        arq = tmp_path / f"{nome}.mp4"
        arq.write_bytes(b"x")
        arqs[nome] = arq
        bancada.indice.adicionar({"id": nome, "final": "0001", "rastreio": "T", "arquivo": str(arq), "estado": "gravado",
                                  "inicio": agora - dias * 86400, "protegido": protegido})
    cfg = dict(bancada.cfg, nuvem="nenhuma", local_guardar_dias=30)
    env = Envio(bancada.indice, None, cfg, LOG)
    assert env.limpar(agora) == (1, 0)
    assert not arqs["velho"].exists() and arqs["novo"].exists() and arqs["reclamacao"].exists()
    assert bancada.indice.obter("velho")["apagado_por_prazo"]


def test_drive_nao_apaga_video_sem_envio(bancada, tmp_path):
    from youtube import Envio
    arq = tmp_path / "pendente.mp4"
    arq.write_bytes(b"x")
    bancada.indice.adicionar({"id": "p", "final": "0001", "rastreio": "T", "arquivo": str(arq), "estado": "gravado",
                              "inicio": time.time() - 90 * 86400})
    env = Envio(bancada.indice, None, dict(bancada.cfg, nuvem="drive"), LOG)
    env.limpar()
    assert arq.exists()


def test_trocar_nuvem_grava_config_e_recusa_gravando(bancada, tmp_path):
    arq = tmp_path / "config.json"
    arq.write_text(json.dumps({"nuvem": "drive"}), encoding="utf-8")
    bancada.cfg["_arquivo"] = str(arq)
    bancada.cfg["nuvem"] = "drive"
    assert bancada.trocar_nuvem("nenhuma") == "nenhuma"
    assert json.loads(arq.read_text())["nuvem"] == "nenhuma" and bancada.envio.so_local and bancada.envio.canal is None
    with pytest.raises(ValueError):
        bancada.trocar_nuvem("youtube")
    bancada.maquina.atual = object()
    with pytest.raises(ValueError, match="termine"):
        bancada.trocar_nuvem("drive")
    bancada.maquina.atual = None


# ---------------------------------------------------------------- achar o Mac

class PonteFalsa:
    def __init__(self, nome="computador-teste", ponte="etiqueta"):
        dono = self
        self.nome, self.ponte = nome, ponte

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                b = json.dumps({"erro": "entre de novo", "ponte": dono.ponte, "nome": dono.nome}).encode()
                self.send_response(401)
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.porta = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def fechar(self):
        self.srv.shutdown()
        self.srv.server_close()


def test_acha_a_ponte_neste_computador_sem_varrer():
    p = PonteFalsa()
    try:
        achadas = procurar_pontes(porta=p.porta, ips=["10.255.255.1"])
    finally:
        p.fechar()
    assert achadas == [{"endereco": f"http://127.0.0.1:{p.porta}", "nome": "computador-teste"}]


def test_outro_servico_na_porta_nao_e_ponte():
    p = PonteFalsa(ponte="outra-coisa")
    try:
        assert procurar_pontes(porta=p.porta, ips=[]) == []
    finally:
        p.fechar()


def test_candidatos_cobrem_a_rede_24():
    c = candidatos(["192.168.0.30"])
    assert c[0] == "127.0.0.1" and "192.168.0.1" in c and "192.168.0.254" in c and len(c) == 1 + 254


def test_um_achado_vira_o_endereco_e_fica_guardado(tmp_path):
    m = ClienteMac("auto", str(tmp_path), LOG, procurar=lambda: [{"endereco": "http://192.168.0.9:9180", "nome": "mac"}])
    m.procurar_mac()
    assert m.endereco == "http://192.168.0.9:9180"
    assert ClienteMac("auto", str(tmp_path), LOG, procurar=lambda: []).endereco == "http://192.168.0.9:9180"


def test_dois_achados_pedem_escolha(tmp_path):
    achados = [{"endereco": "http://192.168.0.9:9180", "nome": "a"}, {"endereco": "http://192.168.0.20:9180", "nome": "b"}]
    m = ClienteMac("auto", str(tmp_path), LOG, procurar=lambda: achados)
    m.procurar_mac()
    assert not m.endereco and "escolha" in m.situacao
    with pytest.raises(mod_mac.ErroMac):
        m.usar("http://10.0.0.1:9180")
    m.usar("http://192.168.0.20:9180")
    assert m.endereco == "http://192.168.0.20:9180"


def test_endereco_fixo_nao_procura(tmp_path):
    m = ClienteMac("http://192.168.0.9:9180", str(tmp_path), LOG, procurar=lambda: pytest.fail("não devia procurar"))
    assert not m.auto and m.endereco == "http://192.168.0.9:9180"


# ---------------------------------------------------------------- volta do Google pela página (ponta a ponta)

def test_volta_do_google_pela_pagina_grava_token_e_liga_o_drive(cfg, log, tmp_path):
    import http.client
    import socket
    from bancada import Bancada
    from pagina import iniciar_pagina
    arq = tmp_path / "config.json"
    arq.write_text(json.dumps({"nuvem": "nenhuma"}), encoding="utf-8")
    cfg.update(_arquivo=str(arq), nuvem="nenhuma")
    b = Bancada(cfg, log, [])
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        porta = s.getsockname()[1]
    respostas = [{"access_token": "AT", "refresh_token": "RT", "expires_in": 3600}]
    login = LoginGoogle(str(tmp_path / "token-drive.json"), lambda novo=False: CLIENTE, porta, LOG,
                        abrir=lambda req, timeout=None: _Resp(respostas.pop(0)))
    canais = []
    srv = iniciar_pagina(b, porta, LOG, login, lambda: canais.append(1) or None)
    try:
        def get(caminho, host=f"127.0.0.1:{porta}"):
            c = http.client.HTTPConnection("127.0.0.1", porta, timeout=5)
            c.request("GET", caminho, headers={"Host": host})
            r = c.getresponse()
            r.read()
            return r
        r = get("/?state=inventado&code=X")                     # state que a bancada não pediu
        assert r.status == 303 and "armazenamento=" in r.getheader("Location") and "ok" not in r.getheader("Location")
        assert not (tmp_path / "token-drive.json").exists()
        state = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(login.url_login()).query))["state"]
        assert get(f"/?state={state}&code=X", host=f"exemplo.test:{porta}").status == 403   # Host de fora: barrado
        r = get(f"/?state={state}&code=X")
        assert r.status == 303 and r.getheader("Location") == "/#armazenamento=ok"
        assert json.loads((tmp_path / "token-drive.json").read_text())["refresh_token"] == "RT"
        assert b.cfg["nuvem"] == "drive" and json.loads(arq.read_text())["nuvem"] == "drive"
    finally:
        srv.shutdown()
        srv.server_close()
