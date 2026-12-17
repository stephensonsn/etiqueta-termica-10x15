"""Guarda os vídeos no Google Drive (07/12/2026; login pelo botão do Google desde 17/12/2026).

- Login: "Fazer login com o Google" (OAuth de app para computador: loopback 127.0.0.1 + PKCE), escopo drive.file.
  Esse escopo não é sensível: o app só enxerga os arquivos que ele mesmo criou, e não precisa da verificação do
  Google. A credencial (ID do cliente "App para computador") vem do painel da ponte, pela Bancada na rede.
- Pastas: "Bancada - Embalagens/AAAA-MM" e "Bancada - Embalagens/Protegidos" (vídeo de reclamação, nunca apagado).
- Espaço: lê a cota da conta; acima de 80% avisa, acima de 95% para de enviar e mantém a cópia local.
- Link: o arquivo é privado. Só "Copiar link" libera para quem tiver o link (para mandar na reclamação).
- O token fica só neste computador (token-drive.json, fora do git), com o client_id que o gerou.
"""
import base64
import hashlib
import json
import os
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request

ESCOPO = "https://www.googleapis.com/auth/drive.file"
URL_AUTORIZAR = "https://accounts.google.com/o/oauth2/v2/auth"
URL_TOKEN = "https://oauth2.googleapis.com/token"
URL_SOBRE = "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress),storageQuota"
PASTA_RAIZ = "Bancada - Embalagens"
PASTA_PROTEGIDOS = "Protegidos"
TIPO_PASTA = "application/vnd.google-apps.folder"
VALIDADE_PEDIDO = 600          # o "state" do login vale 10 min


def _post(url, campos, abrir=urllib.request.urlopen, timeout=20):
    req = urllib.request.Request(url, data=urllib.parse.urlencode(campos).encode(), method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with abrir(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read() or b"{}")
        except ValueError:
            return {"error": f"http {e.code}"}


def _gravar(caminho, dado):
    tmp = caminho + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(dado, f)
    os.replace(tmp, caminho)


class LoginGoogle:
    """Botão "Fazer login com o Google": a página vai ao Google na própria aba e volta em http://127.0.0.1:<porta>/."""

    def __init__(self, token_arq, cliente, porta, log, abrir=urllib.request.urlopen, relogio=time.time):
        """cliente: função que devolve {"client_id", "client_secret"} (do Mac) ou None."""
        self.token_arq, self.cliente, self.porta, self.log = token_arq, cliente, porta, log
        self._abrir, self.relogio = abrir, relogio
        self._pedidos = {}           # state -> {verificador, expira}
        self.situacao = "conectado" if self.conectado else "desconectado"
        self._conta = None           # {"email", "usado", "limite"}; lido do Google depois do login

    @property
    def conectado(self):
        return os.path.exists(self.token_arq)

    @property
    def volta(self):
        return f"http://127.0.0.1:{self.porta}/"

    def url_login(self):
        try:
            c = self.cliente(novo=True)          # credencial nova do Mac (pode ter sido trocada no painel)
        except TypeError:
            c = self.cliente()
        if not c or not c.get("client_id"):
            raise RuntimeError("falta a credencial do Google: envie no painel do Mac, em Configurações > Bancada na rede")
        agora = self.relogio()
        self._pedidos = {k: v for k, v in self._pedidos.items() if v["expira"] > agora}
        state = secrets.token_urlsafe(24)
        verificador = secrets.token_urlsafe(64)
        desafio = base64.urlsafe_b64encode(hashlib.sha256(verificador.encode()).digest()).rstrip(b"=").decode()
        self._pedidos[state] = {"verificador": verificador, "expira": agora + VALIDADE_PEDIDO, "cliente": c}
        self.situacao = "aguardando o Google"
        return URL_AUTORIZAR + "?" + urllib.parse.urlencode({
            "client_id": c["client_id"], "redirect_uri": self.volta, "response_type": "code", "scope": ESCOPO,
            "state": state, "code_challenge": desafio, "code_challenge_method": "S256",
            "access_type": "offline", "prompt": "consent select_account"})

    def retorno(self, parametros):
        """Volta do Google (?code=...&state=... ou ?error=...). Devolve o texto para a pessoa."""
        state = (parametros.get("state") or [""])[0]
        pedido = self._pedidos.pop(state, None)
        if not pedido or pedido["expira"] < self.relogio():
            self.log.warning("Google: retorno com state desconhecido ou vencido (ignorado)")
            raise PermissionError("este login não foi pedido por esta bancada ou venceu: tente de novo")
        erro = (parametros.get("error") or [""])[0]
        if erro:
            self.situacao = "recusado" if erro == "access_denied" else f"erro: {erro}"
            self.log.warning("Google: login não concluído (%s)", erro)
            raise RuntimeError("o login no Google foi cancelado" if erro == "access_denied" else f"o Google recusou ({erro})")
        c = pedido["cliente"]
        r = _post(URL_TOKEN, {"client_id": c["client_id"], "client_secret": c.get("client_secret", ""),
                              "code": (parametros.get("code") or [""])[0], "code_verifier": pedido["verificador"],
                              "redirect_uri": self.volta, "grant_type": "authorization_code"}, self._abrir)
        if not r.get("refresh_token"):
            self.situacao = f"erro: {r.get('error') or 'sem refresh_token'}"
            self.log.warning("Google: troca do código falhou: %s", r.get("error_description") or r.get("error") or r)
            raise RuntimeError("o Google não completou o login: tente de novo")
        _gravar(self.token_arq, {"token": r.get("access_token"), "refresh_token": r["refresh_token"], "token_uri": URL_TOKEN,
                                 "client_id": c["client_id"], "client_secret": c.get("client_secret", ""), "scopes": [ESCOPO]})
        self.situacao = "conectado"
        self._conta = None
        self.log.info("Drive: conectado pelo login do Google")
        try:
            return self.conta()          # e-mail e espaço; se falhar, o login já vale e a tela lê depois
        except Exception as e:
            self.log.info("Google: conta não lida logo após o login (%s)", e)
            return None

    def conta(self, atualizar=False):
        """E-mail e espaço da conta (Drive about), com o token salvo. Falha de rede: None."""
        if not self.conectado:
            return None
        if self._conta and not atualizar:
            return self._conta
        try:
            with open(self.token_arq, encoding="utf-8") as f:
                t = json.load(f)
            r = _post(URL_TOKEN, {"client_id": t["client_id"], "client_secret": t.get("client_secret", ""),
                                  "refresh_token": t["refresh_token"], "grant_type": "refresh_token"}, self._abrir)
            if not r.get("access_token"):
                if r.get("error") == "invalid_grant":
                    self.situacao = "o Google desconectou: faça login de novo"
                return None
            req = urllib.request.Request(URL_SOBRE, headers={"Authorization": "Bearer " + r["access_token"]})
            with self._abrir(req, timeout=15) as resp:
                j = json.loads(resp.read())
            q = j.get("storageQuota", {})
            self._conta = {"email": j.get("user", {}).get("emailAddress", ""), "usado": int(q.get("usage", 0)),
                           "limite": int(q["limit"]) if q.get("limit") else 0}
        except (OSError, ValueError, KeyError) as e:
            self.log.info("Google: conta não lida agora (%s)", e)
            return None
        return self._conta

    def desconectar(self):
        if os.path.exists(self.token_arq):
            os.remove(self.token_arq)
        self._conta = None
        self.situacao = "desconectado"
        self.log.info("Drive: desconectado neste computador")


class ApiDrive:
    """O pouco da API do Drive que a bancada usa (separado para os testes trocarem por um falso)."""

    def __init__(self, token_arq):
        self.token_arq = token_arq
        self._srv = None

    def _s(self):
        if self._srv is None:
            from google.auth.transport.requests import Request
            from google.oauth2.credentials import Credentials
            from googleapiclient.discovery import build
            cred = Credentials.from_authorized_user_file(self.token_arq, [ESCOPO])
            if not cred.valid and cred.refresh_token:
                cred.refresh(Request())
            self._srv = build("drive", "v3", credentials=cred, cache_discovery=False)
        return self._srv

    def achar_pasta(self, nome, pai=None):
        q = f"mimeType='{TIPO_PASTA}' and name='{nome}' and trashed=false" + (f" and '{pai}' in parents" if pai else "")
        r = self._s().files().list(q=q, fields="files(id)", spaces="drive").execute()
        return r["files"][0]["id"] if r.get("files") else None

    def criar_pasta(self, nome, pai=None):
        corpo = {"name": nome, "mimeType": TIPO_PASTA, **({"parents": [pai]} if pai else {})}
        return self._s().files().create(body=corpo, fields="id").execute()["id"]

    def enviar(self, arquivo, nome, pai, descricao, prazo):
        from googleapiclient.http import MediaFileUpload
        midia = MediaFileUpload(arquivo, mimetype="video/mp4", resumable=True, chunksize=8 << 20)
        req = self._s().files().create(body={"name": nome, "parents": [pai], "description": descricao}, media_body=midia, fields="id")
        fim, resp = time.time() + prazo, None
        while resp is None:
            if time.time() > fim:
                raise TimeoutError(f"envio passou de {int(prazo)} s")
            _, resp = req.next_chunk(num_retries=3)
        return resp["id"]

    def apagar(self, fid):
        self._s().files().delete(fileId=fid).execute()

    def mover(self, fid, para):
        atual = self._s().files().get(fileId=fid, fields="parents").execute().get("parents", [])
        self._s().files().update(fileId=fid, addParents=para, removeParents=",".join(atual), fields="id").execute()

    def listar(self, pai):
        ids, token = set(), None
        while True:
            r = self._s().files().list(q=f"'{pai}' in parents and trashed=false", fields="nextPageToken,files(id)",
                                       pageToken=token, pageSize=1000).execute()
            ids |= {f["id"] for f in r.get("files", [])}
            token = r.get("nextPageToken")
            if not token:
                return ids

    def cota(self):
        q = self._s().about().get(fields="storageQuota").execute()["storageQuota"]
        return int(q.get("usage", 0)), int(q["limit"]) if q.get("limit") else 0

    def liberar_link(self, fid):
        self._s().permissions().create(fileId=fid, body={"type": "anyone", "role": "reader"}).execute()
        return self._s().files().get(fileId=fid, fields="webViewLink").execute()["webViewLink"]


class CanalDrive:
    """Mesma interface do CanalYouTube (enviar, apagar, proteger, ids_protegidos) + cota e link."""
    nome = "drive"

    def __init__(self, api, log=None):
        self.api, self.log = api, log
        self._pastas = {}

    def _pasta(self, nome, pai=None):
        chave = (nome, pai)
        if chave not in self._pastas:
            self._pastas[chave] = self.api.achar_pasta(nome, pai) or self.api.criar_pasta(nome, pai)
        return self._pastas[chave]

    def raiz(self):
        return self._pasta(PASTA_RAIZ)

    def enviar(self, arquivo, titulo, descricao, prazo):
        dia = os.path.basename(os.path.dirname(arquivo))          # videos/AAAA-MM-DD/arquivo.mp4
        mes = dia[:7] if len(dia) >= 7 and dia[4] == "-" else time.strftime("%Y-%m")
        nome = titulo.replace("/", "-").replace("|", "-") + ".mp4"
        return self.api.enviar(arquivo, nome, self._pasta(mes, self.raiz()), descricao, prazo)

    def apagar(self, fid):
        self.api.apagar(fid)

    def proteger(self, fid):
        self.api.mover(fid, self._pasta(PASTA_PROTEGIDOS, self.raiz()))

    def ids_protegidos(self):
        return self.api.listar(self._pasta(PASTA_PROTEGIDOS, self.raiz()))

    def cota(self):
        return self.api.cota()

    def link(self, fid):
        return self.api.liberar_link(fid)
