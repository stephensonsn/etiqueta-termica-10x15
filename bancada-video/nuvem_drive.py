"""Guarda os vídeos no Google Drive (07/12/2026), com login "de TV": QR code + código no celular.

- Login: fluxo de dispositivo do Google (google.com/device) com o escopo drive.file. Esse escopo não é sensível:
  o app só enxerga os arquivos que ele mesmo criou, e não precisa da verificação do Google.
- Pastas: "Bancada - Embalagens/AAAA-MM" e "Bancada - Embalagens/Protegidos" (vídeo de reclamação, nunca apagado).
- Espaço: lê a cota da conta; acima de 80% avisa, acima de 95% para de enviar e mantém a cópia local.
- Link: o arquivo é privado. Só "Copiar link" libera para quem tiver o link (para mandar na reclamação).
- O token fica só neste computador (token-drive.json, fora do git).
"""
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

ESCOPO = "https://www.googleapis.com/auth/drive.file"
URL_CODIGO = "https://oauth2.googleapis.com/device/code"
URL_TOKEN = "https://oauth2.googleapis.com/token"
PASTA_RAIZ = "Bancada - Embalagens"
PASTA_PROTEGIDOS = "Protegidos"
TIPO_PASTA = "application/vnd.google-apps.folder"


def ler_cliente(caminho):
    """client_secret do tipo "TVs e dispositivos de entrada limitada" (baixado do Google Cloud)."""
    with open(caminho, encoding="utf-8-sig") as f:
        d = json.load(f)
    d = d.get("installed") or d.get("web") or d
    return d["client_id"], d.get("client_secret", "")


def _post(url, campos, abrir=urllib.request.urlopen, timeout=20):
    req = urllib.request.Request(url, data=urllib.parse.urlencode(campos).encode(), method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with abrir(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"{}")


class LoginTV:
    """Mostra o código para a pessoa digitar no celular e espera o Google confirmar."""

    def __init__(self, cliente_arq, token_arq, log, abrir=urllib.request.urlopen, esperar=time.sleep, relogio=time.time):
        self.cliente_arq, self.token_arq, self.log = cliente_arq, token_arq, log
        self._abrir, self._esperar, self.relogio = abrir, esperar, relogio
        self.pedido = None           # {user_code, verification_url, expira}
        self.situacao = "desconectado"
        self._fio = None

    @property
    def conectado(self):
        return os.path.exists(self.token_arq)

    def iniciar(self):
        if not os.path.exists(self.cliente_arq):
            raise RuntimeError(f"falta {os.path.basename(self.cliente_arq)} (veja o LEIA-ME, passo do Google Drive)")
        cid, _ = ler_cliente(self.cliente_arq)
        r = _post(URL_CODIGO, {"client_id": cid, "scope": ESCOPO}, self._abrir)
        if "user_code" not in r:
            raise RuntimeError(r.get("error_description") or r.get("error") or "o Google não deu o código")
        self.pedido = {"codigo": r["user_code"], "endereco": r.get("verification_url") or r.get("verification_uri"),
                       "expira": self.relogio() + int(r.get("expires_in", 1800))}
        self.situacao = "aguardando"
        self.log.info("Drive: login pedido, código %s em %s", r["user_code"], self.pedido["endereco"])
        self._fio = threading.Thread(target=self._aguardar, args=(r["device_code"], int(r.get("interval", 5))), daemon=True)
        self._fio.start()
        return self.pedido

    def _aguardar(self, device_code, intervalo):
        cid, segredo = ler_cliente(self.cliente_arq)
        while self.pedido and self.relogio() < self.pedido["expira"]:
            self._esperar(intervalo)
            r = _post(URL_TOKEN, {"client_id": cid, "client_secret": segredo, "device_code": device_code,
                                  "grant_type": "urn:ietf:params:oauth:grant-type:device_code"}, self._abrir)
            erro = r.get("error")
            if erro == "authorization_pending":
                continue
            if erro == "slow_down":
                intervalo += 5
                continue
            if erro:
                self.situacao = "recusado" if erro == "access_denied" else f"erro: {erro}"
                self.log.warning("Drive: login não concluído (%s)", erro)
                self.pedido = None
                return
            token = {"token": r["access_token"], "refresh_token": r.get("refresh_token"), "token_uri": URL_TOKEN,
                     "client_id": cid, "client_secret": segredo, "scopes": [ESCOPO]}
            tmp = self.token_arq + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(token, f)
            os.replace(tmp, self.token_arq)
            self.situacao = "conectado"
            self.pedido = None
            self.log.info("Drive: conectado")
            return
        if self.pedido:
            self.situacao = "código venceu"
            self.pedido = None

    def desconectar(self):
        if os.path.exists(self.token_arq):
            os.remove(self.token_arq)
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
