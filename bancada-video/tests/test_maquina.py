from maquina import Maquina, Observacao

A = {"canal": "TikTok", "rastreio": "3300000082641", "final": "82641"}
B = {"canal": "Mercado Livre", "rastreio": "48700088166", "final": "88166"}


def tipos(acoes):
    return [(a[0], a[1] if a[0] != "iniciar" else a[1]["final"]) for a in acoes]


def test_comeca_com_duas_leituras_e_ignora_a_mesma():
    m = Maquina()
    assert m.passo(0.0, [A]) == []                       # 1ª leitura: ainda não confirma
    assert tipos(m.passo(0.2, [A])) == [("iniciar", "82641")]
    assert m.passo(0.4, [A]) == []                       # mesma etiqueta de novo: ignora
    assert m.gravando


def test_proxima_etiqueta_salva_a_anterior_e_comeca_outra():
    m = Maquina()
    m.passo(0, [A]); m.passo(0.2, [A])
    m.passo(20, [B])
    acoes = m.passo(20.2, [B])
    assert tipos(acoes) == [("finalizar", "proximo"), ("iniciar", "88166")]
    assert acoes[0][2].info["rastreio"] == A["rastreio"]
    # a etiqueta anterior ainda aparece na câmera: não volta a gravar
    assert m.passo(21, [A]) == [] and m.passo(21.2, [A]) == []
    assert m.atual.info["final"] == "88166"


def test_leitura_solta_nao_troca_o_pedido():
    m = Maquina()
    m.passo(0, [A]); m.passo(0.2, [A])
    assert m.passo(10, [B]) == []
    assert m.passo(13, [B]) == []                         # fora da janela de 1,5 s: recomeça a contar
    assert m.atual.info["final"] == "82641"


def test_marca_maos_vazias_e_fim_automatico():
    m = Maquina(fim_automatico_seg=8)
    m.passo(0, [A]); m.passo(0.2, [A])
    acoes = m.passo(1, [], Observacao(maos=2, maos_abertas=2, zonas=(0, 0.2, 0)))
    assert tipos(acoes) == [("marcar", "Mãos vazias")]
    assert m.passo(2, [], Observacao(maos=2, maos_abertas=2)) == []      # não repete em menos de 5 s
    assert tipos(m.passo(10, [], Observacao(maos=1, zonas=(0, 0.1, 0.3)))) == [("marcar", "Caixa à direita")]
    assert m.passo(11, [], Observacao(maos=0, zonas=(0, 0, 0.1))) == []
    assert m.passo(15, [], Observacao(maos=0)) == []
    acoes = m.passo(19, [], Observacao(maos=0))
    assert tipos(acoes) == [("finalizar", "automatico")]
    assert [t for _, t in acoes[0][2].marcas] == ["Mãos vazias", "Caixa à direita"]
    assert not m.gravando


def test_mao_volta_zera_a_contagem_do_fim():
    m = Maquina(fim_automatico_seg=8)
    m.passo(0, [A]); m.passo(0.2, [A])
    m.passo(5, [], Observacao(maos=1, zonas=(0, 0, 0.3)))
    m.passo(6, [], Observacao(maos=0))
    m.passo(12, [], Observacao(maos=1, zonas=(0, 0.2, 0)))   # pessoa voltou a mexer
    assert m.passo(15, [], Observacao(maos=0)) == []
    assert tipos(m.passo(23, [], Observacao(maos=0))) == [("finalizar", "automatico")]


def test_sem_caixa_a_direita_nao_encerra_sozinho_mas_tem_limite():
    m = Maquina(duracao_maxima_seg=60)
    m.passo(0, [A]); m.passo(0.2, [A])
    assert m.passo(30, [], Observacao(maos=0)) == []
    assert tipos(m.passo(60.3, [], Observacao(maos=0))) == [("finalizar", "tempo_maximo")]


def test_encerrar():
    m = Maquina()
    assert m.encerrar(1) == []
    m.passo(0, [A]); m.passo(0.2, [A])
    assert tipos(m.encerrar(5)) == [("finalizar", "encerrado")]
