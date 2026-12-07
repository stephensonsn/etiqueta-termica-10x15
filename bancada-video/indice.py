"""Índice dos vídeos: um arquivo indice.jsonl, só de acréscimo. Cada linha muda campos de um vídeo pelo id.

Rodar de novo nunca duplica: o estado de cada vídeo é a soma das linhas dele, na ordem.
Estados: gravado -> enviado -> (local_apagado) -> youtube_apagado. "protegido" é um campo à parte.
"""
import hashlib
import json
import os
import threading
import time


def sha256(caminho, bloco=1 << 20):
    h = hashlib.sha256()
    with open(caminho, "rb") as f:
        for parte in iter(lambda: f.read(bloco), b""):
            h.update(parte)
    return h.hexdigest()


class Indice:
    def __init__(self, caminho):
        self.caminho = caminho
        self._trava = threading.Lock()
        self._itens = {}
        if os.path.exists(caminho):
            with open(caminho, encoding="utf-8") as f:
                for linha in f:
                    linha = linha.strip()
                    if not linha:
                        continue
                    try:
                        d = json.loads(linha)
                    except ValueError:
                        continue                      # linha cortada por queda de energia: ignora
                    self._itens.setdefault(d["id"], {}).update(d)

    def _gravar(self, d):
        with open(self.caminho, "a", encoding="utf-8") as f:
            f.write(json.dumps(d, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())

    def adicionar(self, item):
        with self._trava:
            if item["id"] in self._itens:
                return self._itens[item["id"]]
            item = {"estado": "gravado", "protegido": False, "tentativas": 0, **item}
            self._itens[item["id"]] = dict(item)
            self._gravar(item)
            return item

    def atualizar(self, id_, **campos):
        with self._trava:
            campos["atualizado"] = time.time()
            self._itens.setdefault(id_, {"id": id_}).update(campos)
            self._gravar({"id": id_, **campos})
            return self._itens[id_]

    def obter(self, id_):
        return dict(self._itens.get(id_, {})) or None

    def todos(self):
        return sorted((dict(v) for v in self._itens.values()), key=lambda x: x.get("inicio", 0), reverse=True)

    def buscar(self, texto):
        """Por número do pedido (como aparece na reclamação), final, rastreio, pacote ou parte deles."""
        texto = "".join(ch for ch in str(texto) if ch.isalnum()).upper()
        if not texto:
            return []
        campos = ("rastreio", "pedido", "pacote", "final", "comprador")
        def junta(v):
            return " ".join("".join(ch for ch in str(v.get(c, "")) if ch.isalnum()).upper() for c in campos)
        return [v for v in self.todos() if texto in junta(v)]
