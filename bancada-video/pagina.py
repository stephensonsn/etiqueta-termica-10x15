"""Página local da bancada (só 127.0.0.1): prévia, estado, busca por final/rastreio, fila de envio e Proteger."""
import json
import os
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import cv2

HTML = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pagina.html")


def _resumo(v):
    estado = v.get("estado", "")
    rotulo = {"gravado": "Na fila de envio", "enviado": "No YouTube", "erro": "Erro",
              "youtube_apagado": "Apagado (passou de 90 dias)"}.get(estado, estado)
    yid = v.get("youtube_id", "")
    if yid.startswith("SIM-") and estado == "enviado":
        rotulo = "Teste, não enviado"
    if v.get("protegido") and estado != "youtube_apagado":
        rotulo = "Protegido"
    link = f"https://youtu.be/{yid}" if yid and not yid.startswith("SIM-") and not v.get("youtube_apagado") else ""
    return {
        "id": v["id"], "final": v.get("final", ""), "rastreio": v.get("rastreio", ""), "canal": v.get("canal", ""),
        "inicio": v.get("inicio", 0), "duracao": v.get("duracao", 0), "estado": estado, "rotulo": rotulo,
        "protegido": bool(v.get("protegido")), "youtube": link, "simulado": yid.startswith("SIM-"),
        "local": bool(v.get("arquivo") and os.path.exists(v["arquivo"])),
        "marcas": v.get("marcas", []), "erro": v.get("erro", ""),
    }


def criar_handler(bancada, log):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _json(self, dado, codigo=200):
            corpo = json.dumps(dado, ensure_ascii=False).encode()
            self.send_response(codigo)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(corpo)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(corpo)

        def _arquivo(self, caminho, tipo):
            tamanho = os.path.getsize(caminho)
            ini, fim = 0, tamanho - 1
            m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
            if m:
                ini = int(m.group(1) or 0)
                fim = min(int(m.group(2)) if m.group(2) else tamanho - 1, tamanho - 1)
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {ini}-{fim}/{tamanho}")
            else:
                self.send_response(200)
            self.send_header("Content-Type", tipo)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(fim - ini + 1))
            self.end_headers()
            with open(caminho, "rb") as f:
                f.seek(ini)
                falta = fim - ini + 1
                while falta > 0:
                    parte = f.read(min(1 << 16, falta))
                    if not parte:
                        break
                    try:
                        self.wfile.write(parte)
                    except (BrokenPipeError, ConnectionResetError):
                        return
                    falta -= len(parte)

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/":
                with open(HTML, "rb") as f:
                    corpo = f.read()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(corpo)))
                self.end_headers()
                self.wfile.write(corpo)
            elif u.path == "/api/estado":
                fila = [_resumo(v) for v in bancada.indice.todos()[:40]]
                self._json({"agora": bancada.estado(), "fila": fila})
            elif u.path == "/api/busca":
                q = parse_qs(u.query).get("q", [""])[0]
                self._json([_resumo(v) for v in bancada.indice.buscar(q)[:50]])
            elif u.path == "/previa.jpg":
                img = bancada.ultima_previa
                if img is None:
                    self.send_error(404)
                    return
                ok, jpg = cv2.imencode(".jpg", cv2.resize(img, (960, 540)), [cv2.IMWRITE_JPEG_QUALITY, 70])
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(jpg.tobytes())
            elif u.path.startswith("/video/"):
                v = bancada.indice.obter(u.path.rsplit("/", 1)[-1])
                if not v or not v.get("arquivo") or not os.path.exists(v["arquivo"]):
                    self.send_error(404)
                    return
                self._arquivo(v["arquivo"], "video/mp4")
            else:
                self.send_error(404)

        def do_POST(self):
            u = urlparse(self.path)
            n = int(self.headers.get("Content-Length") or 0)
            try:
                corpo = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return self._json({"erro": "JSON inválido"}, 400)
            if u.path == "/api/proteger":
                if not bancada.indice.obter(corpo.get("id", "")):
                    return self._json({"erro": "vídeo não encontrado"}, 404)
                item = bancada.envio.proteger(corpo["id"])
                return self._json(_resumo(item))
            self.send_error(404)

    return H


def iniciar_pagina(bancada, porta, log):
    srv = ThreadingHTTPServer(("127.0.0.1", porta), criar_handler(bancada, log))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv
