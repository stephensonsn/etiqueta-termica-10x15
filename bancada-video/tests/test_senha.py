"""Esqueci a senha (0.5.10), com dados inventados: a bancada pede o código à ponte, a pessoa digita o código e a
senha nova, e entra com ela. A ponte aqui é falsa e imita as respostas da ponte de verdade."""
import http.client
import json
import logging
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from mac import ClienteMac, ErroMac

LOG = logging.getLogger("t")
CODIGO = "482913"


class PonteSenha:
    def __init__(self):
        self.senha, self.pedidos, self.com_resend = "senha-antiga-1", [], True
        dono = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _r(self, cod, obj):
                b = json.dumps(obj).encode()
                self.send_response(cod)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_POST(self):
                corpo = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                dono.pedidos.append((self.path, corpo, self.headers.get("Authorization")))
                if self.path == "/bancada/esqueci":
                    if not dono.com_resend:
                        return self._r(200, {"ok": True, "semEmail": True, "mensagem": "Peça ao administrador para trocar a senha no painel do Mac."})
                    r = {"ok": True, "mensagem": "Se o usuário tiver e-mail cadastrado, enviamos um código. Ele vale 15 minutos."}
                    if corpo["usuario"] == "caio":
                        r["para"] = "c***@e***.test"
                    return self._r(200, r)
                if self.path == "/bancada/redefinir":
                    if corpo["codigo"] != CODIGO:
                        return self._r(400, {"erro": "código errado; faltam 4 tentativas"})
                    dono.senha = corpo["senha"]
                    return self._r(200, {"ok": True})
                if self.path == "/bancada/entrar":
                    if corpo["senha"] != dono.senha:
                        return self._r(401, {"erro": "usuário ou senha não conferem"})
                    return self._r(200, {"token": "b" * 64, "usuario": "caio", "nome": "Caio", "expira": 4102444800000})
                return self._r(404, {"erro": "rota desconhecida"})

            def do_GET(self):
                return self._r(200, {"pacotes": [], "total": 0, "embalados": 0})

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.endereco = f"http://127.0.0.1:{self.srv.server_address[1]}"


@pytest.fixture
def ponte():
    p = PonteSenha()
    yield p
    p.srv.shutdown()
    p.srv.server_close()


def test_cliente_pede_codigo_e_redefine_sem_login(ponte, tmp_path):
    m = ClienteMac(ponte.endereco, str(tmp_path), LOG)
    r = m.esqueci(" Caio ")
    assert r["para"] == "c***@e***.test"
    assert ponte.pedidos[-1] == ("/bancada/esqueci", {"usuario": "caio"}, None), "sem token: a pessoa não está logada"
    with pytest.raises(ErroMac, match="faltam 4"):
        m.redefinir("caio", "000000", "senha-nova-123")
    m.redefinir("caio", "482 913", "senha-nova-123")
    assert ponte.pedidos[-1][1]["codigo"] == CODIGO, "só os dígitos vão à ponte"
    assert ponte.senha == "senha-nova-123"


def test_pagina_do_esqueci_ate_entrar_com_a_senha_nova(cfg, log, ponte, tmp_path):
    from bancada import Bancada
    from pagina import iniciar_pagina
    b = Bancada(cfg, log, [])
    b.mac = ClienteMac(ponte.endereco, str(tmp_path), LOG)
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        porta = s.getsockname()[1]
    srv = iniciar_pagina(b, porta, LOG)
    try:
        def post(caminho, corpo):
            c = http.client.HTTPConnection("127.0.0.1", porta, timeout=5)
            c.request("POST", caminho, json.dumps(corpo), {"Content-Type": "application/json", "Host": f"127.0.0.1:{porta}"})
            r = c.getresponse()
            return r.status, json.loads(r.read() or b"{}")

        st, r = post("/api/senha/esqueci", {"usuario": "caio"})
        assert st == 200 and r["para"] == "c***@e***.test"
        st, r = post("/api/senha/esqueci", {"usuario": "ninguem"})
        assert st == 200 and "para" not in r and "15 minutos" in r["mensagem"]
        st, r = post("/api/senha/redefinir", {"usuario": "caio", "codigo": CODIGO, "senha": "curta", "repetir": "curta"})
        assert st == 400 and "8 caracteres" in r["erro"]
        st, r = post("/api/senha/redefinir", {"usuario": "caio", "codigo": CODIGO, "senha": "senha-nova-123", "repetir": "outra-senha-9"})
        assert st == 400 and "iguais" in r["erro"]
        st, r = post("/api/senha/redefinir", {"usuario": "caio", "codigo": "111111", "senha": "senha-nova-123", "repetir": "senha-nova-123"})
        assert st == 400 and "faltam" in r["erro"]
        st, r = post("/api/senha/redefinir", {"usuario": "caio", "codigo": CODIGO, "senha": "senha-nova-123", "repetir": "senha-nova-123"})
        assert st == 200 and r["ok"]
        st, r = post("/api/entrar", {"usuario": "caio", "senha": "senha-antiga-1"})
        assert st == 400, "a senha antiga não vale mais"
        st, r = post("/api/entrar", {"usuario": "caio", "senha": "senha-nova-123"})
        assert st == 200 and r["ok"] and b.mac.operador == "caio"
        ponte.com_resend = False
        st, r = post("/api/senha/esqueci", {"usuario": "caio"})
        assert r["semEmail"] and "administrador" in r["mensagem"]
    finally:
        srv.shutdown()
        srv.server_close()
