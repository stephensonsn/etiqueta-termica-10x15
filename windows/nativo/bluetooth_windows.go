//go:build windows

// Conector Bluetooth da ponte (Windows): mesma lógica do conector-bluetooth do Mac (main.swift).
// Liga sozinho na térmica por Bluetooth 4.0 (BLE), mantém a ligação e reconecta se cair. Busca os
// trabalhos na ponte (/api/ble/proximo), escreve na impressora no ritmo que ela aguenta (10 KB/s)
// e confirma (/api/ble/feito). Conta o estado para o painel (/api/ble/estado).
// O nome da impressora vem de conexao.bleNome no config.json (ex.: "OIA-8370-B").
package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"tinygo.org/x/bluetooth"
)

// propriedades das características no WinRT (GattCharacteristicProperties)
const (
	propLer         = 0x02
	propSemResposta = 0x04
	propEscrever    = 0x08
	propNotificar   = 0x10
	propIndicar     = 0x20
)

const bytesPorSegundo = 10_000.0 // acima disso o módulo da impressora perde dados e nada imprime

type conector struct {
	mu          sync.Mutex
	arqConfig   string
	ponte       string
	cliente     *http.Client
	adaptador   *bluetooth.Adapter
	btLigado    bool
	impressora  *bluetooth.Device
	nomeAchado  string
	canal       *bluetooth.DeviceCharacteristic
	canalInfo   *bluetooth.DeviceCharacteristic
	procurando  bool
	conectando  bool
	enderecoArq string

	estado          int
	temEstado       bool
	estadoQuando    time.Time
	jaRespondeu     bool
	consultasSemRes int
	achadosSemCx    int

	idTrabalho *int
	dados      []byte
	retomar    bool
	tentativas int
	ocupado    bool
	pulso      time.Time
	contador   int
}

func lerConfigBle(caminho string) (nome string, porta int) {
	porta = 9100
	d, err := os.ReadFile(caminho)
	if err != nil {
		return
	}
	var j struct {
		Porta   int `json:"porta"`
		Conexao struct {
			BleNome string `json:"bleNome"`
		} `json:"conexao"`
	}
	if json.Unmarshal(d, &j) == nil {
		nome = j.Conexao.BleNome
		if j.Porta > 0 {
			porta = j.Porta
		}
	}
	return
}

func conectorBluetooth(arqConfig string) {
	_, porta := lerConfigBle(arqConfig)
	c := &conector{
		arqConfig:   arqConfig,
		ponte:       fmt.Sprintf("http://127.0.0.1:%d", porta),
		cliente:     &http.Client{Timeout: 5 * time.Second},
		adaptador:   bluetooth.DefaultAdapter,
		enderecoArq: filepath.Join(filepath.Dir(arqConfig), "logs", "ble-endereco.txt"),
	}
	for {
		if err := c.adaptador.Enable(); err != nil {
			c.mu.Lock()
			if c.btLigado || c.contador == 0 {
				registrar("Bluetooth do computador indisponível (%v); tentando de novo", err)
			}
			c.btLigado = false
			c.contador++
			c.mu.Unlock()
			c.informar()
			time.Sleep(15 * time.Second)
			continue
		}
		break
	}
	c.btLigado = true
	registrar("Bluetooth do computador ligado")
	for range time.Tick(time.Second) {
		c.tique()
	}
}

func (c *conector) nomeAlvo() string { n, _ := lerConfigBle(c.arqConfig); return n }

// ---------- conexão ----------
func (c *conector) enderecoSalvo() (bluetooth.Address, bool) {
	d, err := os.ReadFile(c.enderecoArq)
	if err != nil {
		return bluetooth.Address{}, false
	}
	mac, err := bluetooth.ParseMAC(strings.TrimSpace(string(d)))
	if err != nil {
		return bluetooth.Address{}, false
	}
	return bluetooth.Address{MACAddress: bluetooth.MACAddress{MAC: mac}}, true
}

// tenta o endereço salvo primeiro (rápido); se não responder, procura pelo nome
func (c *conector) reconectarOuProcurar(usarSalvo bool) {
	c.mu.Lock()
	if c.impressora != nil || c.procurando || c.conectando {
		c.mu.Unlock()
		return
	}
	alvo := c.nomeAlvo()
	if alvo == "" {
		c.mu.Unlock()
		if c.contador%60 == 0 {
			registrar("sem impressora escolhida (conexao.bleNome vazio); aguardando")
		}
		return
	}
	if end, ok := c.enderecoSalvo(); ok && usarSalvo {
		c.conectando = true
		c.mu.Unlock()
		registrar("reconectando pelo endereço salvo (%s)", end.String())
		go c.conectar(end, alvo, true)
		return
	}
	c.procurando = true
	c.mu.Unlock()
	registrar("procurando a impressora %s", alvo)
	go func() {
		limite := time.AfterFunc(20*time.Second, func() { c.adaptador.StopScan() })
		var achado *bluetooth.ScanResult
		err := c.adaptador.Scan(func(a *bluetooth.Adapter, r bluetooth.ScanResult) {
			if r.LocalName() == alvo && achado == nil {
				copia := r
				achado = &copia
				a.StopScan()
			}
		})
		limite.Stop()
		c.mu.Lock()
		c.procurando = false
		if achado == nil {
			c.mu.Unlock()
			if err != nil {
				registrar("busca falhou: %v", err)
			}
			return
		}
		c.conectando = true
		c.mu.Unlock()
		registrar("achei %s (%s, sinal %d dBm); conectando", alvo, achado.Address.String(), achado.RSSI)
		go c.conectar(achado.Address, alvo, false)
	}()
}

func (c *conector) conectar(end bluetooth.Address, nome string, peloSalvo bool) {
	dev, err := c.adaptador.Connect(end, bluetooth.ConnectionParams{ConnectionTimeout: bluetooth.NewDuration(12 * time.Second)})
	if err != nil {
		registrar("falha ao conectar: %v", err)
		c.mu.Lock()
		c.conectando = false
		c.mu.Unlock()
		if peloSalvo {
			registrar("o endereço salvo não respondeu; a próxima busca é pelo nome %s", nome)
			c.reconectarOuProcurar(false)
		}
		return
	}
	servicos, err := dev.DiscoverServices(nil)
	if err != nil || len(servicos) == 0 {
		registrar("a impressora não mostrou serviços (%v)", err)
		dev.Disconnect()
		c.mu.Lock()
		c.conectando = false
		c.mu.Unlock()
		return
	}
	var escrita, info *bluetooth.DeviceCharacteristic
	var avisos []bluetooth.DeviceCharacteristic
	for _, s := range servicos {
		cs, err := s.DiscoverCharacteristics(nil)
		if err != nil {
			continue
		}
		// primeiro serviço com canal de escrita; prefere escrita sem resposta
		if escrita == nil {
			for i := range cs {
				if cs[i].Properties()&propSemResposta != 0 {
					escrita = &cs[i]
					break
				}
			}
			if escrita == nil {
				for i := range cs {
					if cs[i].Properties()&propEscrever != 0 {
						escrita = &cs[i]
						break
					}
				}
			}
		}
		for i := range cs {
			p := cs[i].Properties()
			if p&(propNotificar|propIndicar) != 0 {
				avisos = append(avisos, cs[i])
			}
			u := cs[i].UUID()
			if info == nil && p&propLer != 0 && u.Is16Bit() && u.Get16Bit()>>8 == 0x2A {
				info = &cs[i]
			}
		}
	}
	if escrita == nil {
		registrar("a impressora não mostrou canal de escrita")
		dev.Disconnect()
		c.mu.Lock()
		c.conectando = false
		c.mu.Unlock()
		return
	}
	// assina os canais de resposta: é por eles que a impressora devolve o estado
	for _, ch := range avisos {
		uuid := ch.UUID()
		ch.EnableNotifications(func(v []byte) { c.resposta(uuid, v) })
	}
	os.MkdirAll(filepath.Dir(c.enderecoArq), 0o755)
	os.WriteFile(c.enderecoArq, []byte(end.MAC.String()), 0o644)
	c.mu.Lock()
	c.impressora, c.canal, c.canalInfo, c.nomeAchado = &dev, escrita, info, nome
	c.conectando = false
	c.temEstado, c.jaRespondeu, c.consultasSemRes, c.achadosSemCx = false, false, 0, 0
	c.pulso = time.Time{}
	retomar := c.retomar && c.idTrabalho != nil
	c.mu.Unlock()
	registrar("conectada em %s (canal %s); consultando o estado", nome, escrita.UUID().String())
	c.consultarEstado()
	c.informar()
	if retomar {
		c.mu.Lock()
		c.retomar = false
		c.tentativas++
		c.mu.Unlock()
		registrar("reenviando a etiqueta depois de reconectar")
		go c.enviar()
	}
}

// esquece a impressora atual; com retomar, o trabalho em andamento é reenviado ao reconectar
func (c *conector) esquecer(motivo string, retomar bool) {
	c.mu.Lock()
	dev := c.impressora
	c.impressora, c.canal, c.canalInfo = nil, nil, nil
	c.pulso = time.Time{}
	c.temEstado, c.jaRespondeu = false, false
	id := c.idTrabalho
	if id != nil && !(retomar && c.tentativas < 2) {
		c.idTrabalho = nil
	}
	c.retomar = retomar && c.idTrabalho != nil
	if !c.retomar {
		c.ocupado = false
	}
	c.mu.Unlock()
	registrar("%s", motivo)
	if dev != nil {
		dev.Disconnect()
	}
	if id != nil && !(retomar && c.tentativas < 2) {
		c.confirmar(*id, false, "a impressora desconectou no meio do envio")
	}
	c.informar()
}

// ---------- estado ----------
func (c *conector) consultarEstado() {
	c.mu.Lock()
	if c.canal == nil || c.idTrabalho != nil {
		c.mu.Unlock()
		return
	}
	if !c.jaRespondeu {
		c.consultasSemRes++
		if c.consultasSemRes > 3 { // este modelo não informa estado por Bluetooth
			c.mu.Unlock()
			return
		}
	}
	ch := *c.canal
	c.mu.Unlock()
	escreverNo(ch, []byte{0x1B, 0x21, 0x3F})
}

func escreverNo(ch bluetooth.DeviceCharacteristic, b []byte) error {
	var err error
	if ch.Properties()&propSemResposta != 0 {
		_, err = ch.WriteWithoutResponse(b)
	} else {
		_, err = ch.Write(b)
	}
	return err
}

func (c *conector) resposta(uuid bluetooth.UUID, v []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.pulso = time.Time{} // qualquer resposta prova que a ligação está viva
	if len(v) == 0 {
		return
	}
	if len(v) != 1 {
		registrar("resposta em %s (%d bytes): % x", uuid.String(), len(v), v[:min(len(v), 40)])
		return
	}
	if !c.jaRespondeu || c.estado != int(v[0]) {
		registrar("estado da impressora: 0x%02x", v[0])
	}
	c.estado, c.temEstado, c.estadoQuando, c.jaRespondeu = int(v[0]), true, time.Now(), true
}

func (c *conector) informar() {
	c.mu.Lock()
	bt := 4 // 3 = sem permissão, 4 = desligado, 5 = ligado (mesmos números do Mac)
	if c.btLigado {
		bt = 5
	}
	respondeAgora := c.jaRespondeu && time.Since(c.estadoQuando) < 15*time.Second
	nome := c.nomeAchado
	if nome == "" {
		nome = c.nomeAlvo()
	}
	corpo := map[string]any{"conectada": c.canal != nil, "nome": nome, "jaRespondeu": c.jaRespondeu,
		"respondeAgora": respondeAgora, "bt": bt, "achadosSemConexao": c.achadosSemCx}
	if c.temEstado && respondeAgora {
		corpo["estado"] = c.estado
	}
	c.mu.Unlock()
	c.post("/api/ble/estado", corpo)
}

func (c *conector) post(rota string, corpo any) error {
	j, _ := json.Marshal(corpo)
	r, err := c.cliente.Post(c.ponte+rota, "application/json", bytes.NewReader(j))
	if err != nil {
		return err
	}
	r.Body.Close()
	return nil
}

// ---------- trabalhos ----------
func (c *conector) tique() {
	c.mu.Lock()
	c.contador++
	n := c.contador
	semImpressora := c.impressora == nil
	ocioso := c.idTrabalho == nil
	vivo := c.canal != nil
	info := c.canalInfo
	pulsoAntigo := !c.pulso.IsZero() && time.Since(c.pulso) > 4*time.Second
	ocupado := c.ocupado
	c.mu.Unlock()

	// sem impressora: procura (endereço salvo primeiro) a cada 15 s
	if semImpressora {
		if n%15 == 1 {
			c.reconectarOuProcurar(true)
		}
		if n%3 == 0 {
			c.informar()
		}
		return
	}
	// ligação ainda de pé para o Windows?
	if n%5 == 0 {
		c.mu.Lock()
		dev := c.impressora
		c.mu.Unlock()
		if dev != nil {
			if lig, err := dev.Connected(); err == nil && !lig {
				c.esquecer("a impressora desconectou; reconectando", true)
				return
			}
		}
	}
	// sinal de vida a cada 5 s: lê o canal de informação; sem resposta em 4 s, reconecta
	if ocioso && vivo {
		if pulsoAntigo {
			c.esquecer("sinal de vida sem resposta; reconectando", false)
			return
		}
		if n%5 == 0 && info != nil {
			c.mu.Lock()
			c.pulso = time.Now()
			c.mu.Unlock()
			ch := *info
			go func() {
				buf := make([]byte, 64)
				if _, err := ch.Read(buf); err == nil {
					c.mu.Lock()
					c.pulso = time.Time{}
					c.mu.Unlock()
				}
			}()
		}
	}
	if n%3 == 0 {
		c.informar()
	}
	if !vivo || ocupado {
		return
	}
	if n%4 == 0 {
		c.consultarEstado()
	}
	c.mu.Lock()
	c.ocupado = true
	c.mu.Unlock()
	go c.buscarTrabalho()
}

func (c *conector) buscarTrabalho() {
	r, err := c.cliente.Get(c.ponte + "/api/ble/proximo")
	var j struct {
		ID    *int   `json:"id"`
		Dados string `json:"dados"`
	}
	if err == nil {
		json.NewDecoder(r.Body).Decode(&j)
		r.Body.Close()
	}
	dados, errB := base64.StdEncoding.DecodeString(j.Dados)
	if err != nil || j.ID == nil || errB != nil || len(dados) == 0 {
		c.mu.Lock()
		c.ocupado = false
		c.mu.Unlock()
		return
	}
	c.mu.Lock()
	id := *j.ID
	c.idTrabalho, c.dados, c.tentativas = &id, dados, 0
	c.mu.Unlock()
	registrar("enviando etiqueta %d (%d bytes)", id, len(dados))
	c.enviar()
}

// envia do começo, em pedaços, com teto de velocidade; envio parado por 4 s = ligação morta
func (c *conector) enviar() {
	c.mu.Lock()
	if c.canal == nil || c.idTrabalho == nil {
		c.mu.Unlock()
		return
	}
	ch, dev, dados, id := *c.canal, c.impressora, c.dados, *c.idTrabalho
	c.mu.Unlock()
	tamanho := 180
	if mtu, err := ch.GetMTU(); err == nil && mtu > 3 {
		tamanho = max(20, min(180, int(mtu)-3))
	}
	inicio := time.Now()
	for pos := 0; pos < len(dados); {
		permitido := int(time.Since(inicio).Seconds()*bytesPorSegundo) + tamanho
		if pos >= permitido {
			time.Sleep(10 * time.Millisecond)
			continue
		}
		fim := min(pos+tamanho, len(dados))
		feito := make(chan error, 1)
		go func(p []byte) { feito <- escreverNo(ch, p) }(dados[pos:fim])
		select {
		case err := <-feito:
			if err != nil {
				c.esquecer(fmt.Sprintf("falha ao escrever na impressora (%v); reconectando para mandar de novo", err), true)
				return
			}
		case <-time.After(4 * time.Second):
			c.esquecer("envio parado; reiniciando a conexão para mandar de novo", true)
			return
		}
		c.mu.Lock()
		atual := c.impressora
		c.mu.Unlock()
		if atual != dev {
			return // a ligação caiu no meio: o trabalho é retomado ao reconectar
		}
		pos = fim
	}
	registrar("etiqueta %d enviada (%d bytes em %.1f s)", id, len(dados), time.Since(inicio).Seconds())
	c.mu.Lock()
	c.idTrabalho = nil
	c.mu.Unlock()
	c.confirmar(id, true, "")
}

func (c *conector) confirmar(id int, ok bool, erro string) {
	c.post("/api/ble/feito", map[string]any{"id": id, "ok": ok, "erro": erro})
	c.mu.Lock()
	c.ocupado = false
	c.mu.Unlock()
}
