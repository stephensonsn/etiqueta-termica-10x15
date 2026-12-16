"""Cliente da ponte do Mac (07/12/2026): login de quem embala, lote do dia e aviso de "embalado".

- O login usa usuário e senha cadastrados pelo administrador no painel da ponte ("Bancada na rede").
- O lote é buscado a cada 30 s, com nova tentativa e espera crescente; a última cópia fica em disco
  (sem rede, a bancada continua gravando e reconhecendo as etiquetas do lote guardado).
- "Embalado" entra numa fila em disco e é reenviado até o Mac confirmar; o mesmo vídeo nunca vai duas vezes.
- A senha nunca é guardada: só o token da sessão (12 h), em sessao-mac.json (fora do git).
"""
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request


class ErroMac(Exception):
    pass


def _so_digitos_letras(s):
    return re.sub(r"[^0-9A-Za-z]", "", str(s or "")).upper()


class ClienteMac:
    def __init__(self, endereco, pasta, log, intervalo=30, abrir=urllib.request.urlopen, relogio=time.time):
        self.endereco = (endereco or "").rstrip("/")
        self.pasta, self.log, self.intervalo, self._abrir, self.relogio = pasta, log, intervalo, abrir, relogio
        self.arq_sessao = os.path.join(pasta, "sessao-mac.json")
        self.arq_lote = os.path.join(pasta, "lote-cache.json")
        self.arq_fila = os.path.join(pasta, "embalados-pendentes.json")
        self.sessao = self._ler(self.arq_sessao, {})
        self.lote = self._ler(self.arq_lote, {"pacotes": [], "quando": 0})
        self.fila = self._ler(self.arq_fila, [])
        self.situacao = "sem endereço do Mac" if not self.endereco else "aguardando login"
        self._trava = threading.Lock()
        self._parar = threading.Event()
        self._acordar = threading.Event()
        self._indexar()

    # ---- disco
    @staticmethod
    def _ler(caminho, padrao):
        try:
            with open(caminho, encoding="utf-8-sig") as f:
                return json.load(f)
        except (OSError, ValueError):
            return padrao

    @staticmethod
    def _gravar(caminho, dado):
        # nome temporário único por gravação: login e atualização automática podem gravar ao mesmo tempo
        tmp = f"{caminho}.{os.getpid()}-{threading.get_ident()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(dado, f, ensure_ascii=False)
        os.replace(tmp, caminho)

    # ---- rede
    def _pedir(self, metodo, rota, corpo=None, autenticado=True, timeout=15):
        if not self.endereco:
            raise ErroMac("sem endereço do Mac no config.json")
        dados = json.dumps(corpo).encode() if corpo is not None else None
        req = urllib.request.Request(self.endereco + rota, data=dados, method=metodo, headers={"Content-Type": "application/json"})
        if autenticado:
            if not self.sessao.get("token"):
                raise ErroMac("entre com usuário e senha")
            req.add_header("Authorization", "Bearer " + self.sessao["token"])
        try:
            with self._abrir(req, timeout=timeout) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read() or b"{}").get("erro") or str(e)
            except ValueError:
                msg = str(e)
            if e.code == 401 and autenticado:
                self.sessao = {}
                self._gravar(self.arq_sessao, {})
                self.situacao = "sessão vencida: entre de novo"
            raise ErroMac(msg) from e
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise ErroMac(f"Mac não respondeu ({getattr(e, 'reason', e)})") from e

    def _com_tentativas(self, fn, tentativas=4, espera=1.0):
        for n in range(tentativas):
            try:
                return fn()
            except ErroMac as e:
                if "entre" in str(e) or n == tentativas - 1:
                    raise
                time.sleep(espera * (2 ** n))

    # ---- login
    @property
    def operador(self):
        return self.sessao.get("usuario", "") if self.logado else ""

    @property
    def logado(self):
        return bool(self.sessao.get("token")) and self.sessao.get("expira", 0) / 1000 > self.relogio()

    def entrar(self, usuario, senha, bancada=""):
        r = self._pedir("POST", "/bancada/entrar", {"usuario": usuario, "senha": senha, "bancada": bancada}, autenticado=False)
        self.sessao = {"token": r["token"], "usuario": r["usuario"], "nome": r.get("nome", r["usuario"]), "expira": r["expira"]}
        self._gravar(self.arq_sessao, self.sessao)
        self.log.info("entrou na bancada: %s", r["usuario"])
        self.situacao = "conectado"
        self._acordar.set()
        return self.sessao

    def sair(self):
        self.log.info("saiu da bancada: %s", self.sessao.get("usuario", ""))
        self.sessao = {}
        self._gravar(self.arq_sessao, {})
        self.situacao = "aguardando login"

    # ---- lote
    def _indexar(self):
        idx = {}
        for p in self.lote.get("pacotes", []):
            for chave in (p.get("codigo"), p.get("rastreio"), p.get("pedido"), p.get("pacote")):
                k = _so_digitos_letras(chave)
                if len(k) >= 8:
                    idx[k] = p
        self._idx = idx

    def atualizar_lote(self):
        r = self._com_tentativas(lambda: self._pedir("GET", "/bancada/lote"))
        with self._trava:
            self.lote = {**r, "quando": self.relogio()}
            self._indexar()
        self._gravar(self.arq_lote, self.lote)
        self.situacao = "conectado"
        return self.lote

    def procurar(self, texto):
        """Pacote do lote para o código lido (código do envio, rastreio, pedido ou pacote)."""
        k = _so_digitos_letras(texto)
        if len(k) < 8:
            return None
        with self._trava:
            return self._idx.get(k)

    # ---- embalado (fila idempotente)
    def avisar_embalado(self, group, video, link=""):
        if not group:
            return
        with self._trava:
            if any(x["group"] == group and x["video"] == video for x in self.fila):
                return
            self.fila.append({"group": group, "video": video, "link": link, "quando": self.relogio()})
            self._gravar(self.arq_fila, self.fila)
            for p in self.lote.get("pacotes", []):      # a tela já mostra "embalado" sem esperar o Mac
                if p.get("group") == group:
                    p["embalado"] = {"video": video, "link": link, "operador": self.operador, "quando": self.relogio()}
        self._acordar.set()

    def enviar_fila(self):
        enviados = 0
        while self.fila and self.logado:
            item = self.fila[0]
            try:
                self._pedir("POST", "/bancada/embalado", item)
            except ErroMac as e:
                if "não está no lote" in str(e):
                    self.log.warning("embalado fora do lote do Mac, descartado: %s", item["group"])
                else:
                    raise
            with self._trava:
                self.fila.pop(0)
                self._gravar(self.arq_fila, self.fila)
            enviados += 1
        return enviados

    # ---- laço em segundo plano
    def _laco(self):
        espera = self.intervalo
        while not self._parar.is_set():
            if self.endereco and self.logado:
                try:
                    self.enviar_fila()
                    self.atualizar_lote()
                    espera = self.intervalo
                except ErroMac as e:
                    self.situacao = f"sem conexão com o Mac: {e}"
                    self.log.warning("Mac: %s (nova tentativa em %d s)", e, espera)
                    espera = min(espera * 2, 300)
            self._acordar.wait(espera)
            self._acordar.clear()

    def iniciar(self):
        threading.Thread(target=self._laco, daemon=True).start()

    def parar(self):
        self._parar.set()
        self._acordar.set()

    def resumo(self):
        pacotes = self.lote.get("pacotes", [])
        return {"situacao": self.situacao, "logado": self.logado, "operador": self.operador,
                "nome": self.sessao.get("nome", "") if self.logado else "", "endereco": self.endereco,
                "lote_quando": self.lote.get("quando", 0), "total": len(pacotes),
                "embalados": sum(1 for p in pacotes if p.get("embalado")), "pendentes_envio": len(self.fila)}
