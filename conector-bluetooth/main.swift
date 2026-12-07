// Conector Bluetooth da ponte de etiquetas (macOS).
// Liga sozinho na impressora térmica por Bluetooth 4.0 (BLE), mantém a conexão e reconecta se cair.
// Busca os trabalhos na ponte local (http://127.0.0.1:9100/api/ble/proximo), escreve na impressora
// e confirma (/api/ble/feito). Não depende de navegador aberto.
//
// Uso: conector-bluetooth <caminho do config.json>
// O nome da impressora vem de conexao.bleNome no config.json (ex.: "OIA-8370-B").

import CoreBluetooth
import Foundation
import IOKit.pwr_mgt

func registrar(_ msg: String) {
    let f = DateFormatter()
    f.dateFormat = "yyyy-MM-dd HH:mm:ss"
    print("\(f.string(from: Date())) \(msg)")
    fflush(stdout)
}

final class Conector: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    let caminhoConfig: String
    let ponte: String
    var central: CBCentralManager!
    var impressora: CBPeripheral?
    var canal: CBCharacteristic?
    var servicosPendentes = 0

    // trabalho em andamento
    var dados = Data()
    var posicao = 0
    var idTrabalho: Int?
    var ocupado = false
    var ultimoAvanco = Date()

    // estado real da impressora (resposta ao comando de consulta <ESC>!?)
    var estado: Int? = nil            // último byte de estado recebido
    var estadoQuando = Date.distantPast
    var consultaQuando = Date.distantPast
    var jaRespondeu = false
    var contador = 0
    var tentativas = 0
    var avisouDesligado = false
    var conectandoDesde: Date?          // pedido de conexão em andamento
    // o macOS devolve o aparelho conhecido pelo UUID mesmo quando a impressora mudou de endereço
    // (02/12: desligar e ligar deixou o UUID velho, e a ponte ficou horas tentando só ele). Falhou
    // pelo UUID: a próxima tentativa é a varredura pelo nome; volta a valer depois de conectar.
    var viaUUID = false
    var uuidFalhou = false
    // achados seguidos em que a impressora anunciou "não aceita conexão" (térmica travada): a ponte avisa
    var achadosSemConexao = 0
    var canalInfo: CBCharacteristic?   // canal de leitura usado como sinal de vida
    var pulsoPedido: Date?
    var retomar = false                // reenviar o trabalho atual depois de reconectar
    var jaIdentificou = false
    var consultasSemResposta = 0
    var inicioEnvio = Date()
    // Encerramento limpo (06/12/2026): o módulo BLE da térmica (HS6602M, firmware GTW) não percebe
    // quando o computador some sem avisar. Ele fica se achando conectado, anuncia "não aceita conexão"
    // e só destrava no botão. Por isso, antes de sair (SIGTERM do launchd ao desligar, reiniciar ou
    // kickstart) e antes de o Mac dormir, o conector termina o envio e desconecta de verdade.
    var encerrando = false
    var aoDesconectar: (() -> Void)?
    // Livre para outros aparelhos (06/12/2026): a OIA-8370-B aceita uma ligação por vez. Parada há
    // Liberação por ociosidade DESLIGADA (07/12/2026): a OIA-8370-B trava ("aceita conexão: não") depois de
    // uma desconexão, mesmo limpa, e só volta desligando e ligando. Ligada 00:10, travou 00:18. Fica sempre conectado.
    let soltarDepois: TimeInterval = .greatestFiniteMagnitude
    var solta = false
    var ultimaAtividade = Date()
    var perguntando = false

    init(caminhoConfig: String) {
        self.caminhoConfig = caminhoConfig
        self.ponte = "http://127.0.0.1:\(Conector.lerConfig(caminhoConfig).porta)"
        super.init()
        central = CBCentralManager(delegate: self, queue: .main)
        // consulta a ponte uma vez por segundo; vigia envio travado
        Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in self?.tique() }
    }

    static func lerConfig(_ caminho: String) -> (nome: String, porta: Int) {
        guard let d = FileManager.default.contents(atPath: caminho),
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return ("", 9100) }
        let cx = j["conexao"] as? [String: Any]
        return ((cx?["bleNome"] as? String) ?? "", (j["porta"] as? Int) ?? 9100)
    }
    var nomeAlvo: String { Conector.lerConfig(caminhoConfig).nome }

    // ---------- conexão ----------
    // UUID da impressora salvo para reconexão instantânea (sem escanear)
    var uuidSalvo: UUID? {
        get { UserDefaults.standard.string(forKey: "blePrinterUUID").flatMap(UUID.init) }
        set { UserDefaults.standard.set(newValue?.uuidString, forKey: "blePrinterUUID") }
    }

    func centralManagerDidUpdateState(_ c: CBCentralManager) {
        switch c.state {
        case .poweredOn:
            registrar("Bluetooth do computador ligado")
            reconectarOuProcurar()
        case .unauthorized:
            registrar("ERRO sem permissão de Bluetooth: libere em Ajustes do Sistema, Privacidade e Segurança, Bluetooth")
            informar()
        case .poweredOff, .resetting:
            // o Mac desligou o Bluetooth (ou dormiu): esquece a ligação antiga. Sem isso, ao religar,
            // a busca era ignorada porque ainda havia uma "impressora" presa no meio da conexão
            if !avisouDesligado { registrar("Bluetooth do computador desligado; reconecta sozinho quando voltar") }
            avisouDesligado = true
            retomar = idTrabalho != nil
            esquecerLigacao()
        default: break
        }
    }

    // Tenta reconectar pelo UUID salvo primeiro (instantâneo); se falhar, cai no scan normal
    func reconectarOuProcurar() {
        guard central.state == .poweredOn, impressora == nil, !encerrando, !solta else { return }
        if nomeAlvo.isEmpty { registrar("sem impressora escolhida (conexao.bleNome vazio); aguardando"); return }
        if !uuidFalhou, let uuid = uuidSalvo {
            let conhecidos = central.retrievePeripherals(withIdentifiers: [uuid])
            if let p = conhecidos.first {
                registrar("reconectando por UUID salvo (\(uuid.uuidString.prefix(8))…)")
                viaUUID = true
                impressora = p
                p.delegate = self
                conectandoDesde = Date()
                central.connect(p, options: [CBConnectPeripheralOptionNotifyOnDisconnectionKey: true])
                return
            }
        }
        procurar()
    }

    func procurar() {
        guard central.state == .poweredOn, impressora == nil, !encerrando, !solta else { return }
        if nomeAlvo.isEmpty { registrar("sem impressora escolhida (conexao.bleNome vazio); aguardando"); return }
        registrar("procurando a impressora \(nomeAlvo)")
        central.scanForPeripherals(withServices: nil, options: nil)
    }

    func centralManager(_ c: CBCentralManager, didDiscover p: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        let nome = p.name ?? (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? ""
        guard !nomeAlvo.isEmpty, nome == nomeAlvo, impressora == nil else { return }
        c.stopScan()
        impressora = p
        p.delegate = self
        let conectavel = (advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber).map { $0.boolValue ? "sim" : "não" } ?? "?"
        registrar("achei \(nome) (\(p.identifier.uuidString.prefix(8))…, sinal \(rssi) dBm, aceita conexão: \(conectavel)); conectando")
        if conectavel == "não" { achadosSemConexao += 1 } else if conectavel == "sim" { achadosSemConexao = 0 }
        viaUUID = false
        conectandoDesde = Date()
        c.connect(p, options: nil)
    }

    func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) {
        conectandoDesde = nil; avisouDesligado = false; uuidFalhou = false; viaUUID = false; achadosSemConexao = 0; ultimaAtividade = Date()
        // Salva o UUID para reconexão instantânea futura (sem precisar escanear)
        uuidSalvo = p.identifier
        registrar("UUID salvo para reconexão: \(p.identifier.uuidString.prefix(8))…")
        canal = nil
        p.discoverServices(nil)
    }

    func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
        registrar("falha ao conectar: \(error?.localizedDescription ?? "sem detalhe")")
        reiniciarBusca()
    }

    func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
        if encerrando {
            bomba?.invalidate(); bomba = nil
            impressora = nil; canal = nil; canalInfo = nil; pulsoPedido = nil; conectandoDesde = nil
            let f = aoDesconectar; aoDesconectar = nil; f?()
            return
        }
        registrar("a impressora desconectou; reconectando")
        bomba?.invalidate(); bomba = nil
        if let id = idTrabalho, !(retomar && tentativas < 2) { confirmar(id, ok: false, erro: "a impressora desconectou no meio do envio"); retomar = false }
        reiniciarBusca()
    }

    func reiniciarBusca() {
        impressora = nil; canal = nil; canalInfo = nil; pulsoPedido = nil; estado = nil; jaRespondeu = false
        if !retomar { ocupado = false; idTrabalho = nil }
        informar()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.procurar() }
    }

    func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        let servicos = p.services ?? []
        servicosPendentes = servicos.count
        if servicos.isEmpty { registrar("a impressora não mostrou serviços"); central.cancelPeripheralConnection(p); return }
        for s in servicos { p.discoverCharacteristics(nil, for: s) }
    }

    func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
        servicosPendentes -= 1
        guard servicosPendentes == 0, canal == nil else { return }
        // primeiro serviço (na ordem anunciada) que tenha canal de escrita; prefere escrita sem resposta
        for servico in p.services ?? [] {
            let cs = servico.characteristics ?? []
            if let c = cs.first(where: { $0.properties.contains(.writeWithoutResponse) }) ?? cs.first(where: { $0.properties.contains(.write) }) {
                canal = c
                break
            }
        }
        if let c = canal {
            // assina os canais de resposta: é por eles que a impressora devolve o estado
            for servico in p.services ?? [] {
                for ch in servico.characteristics ?? [] where ch.properties.contains(.notify) || ch.properties.contains(.indicate) {
                    p.setNotifyValue(true, for: ch)
                }
            }
            estado = nil; jaRespondeu = false; estadoQuando = .distantPast; consultasSemResposta = 0
            registrar("conectada em \(p.name ?? "impressora") (canal \(c.uuid.uuidString)); consultando o estado")
            consultarEstado()
            // identificação do módulo Bluetooth (modelo, versão), só para o registro
            let legiveis = (p.services ?? []).flatMap({ $0.characteristics ?? [] }).filter { $0.properties.contains(.read) && $0.uuid.uuidString.hasPrefix("2A") }
            canalInfo = legiveis.first
            if !jaIdentificou { for ch in legiveis { p.readValue(for: ch) }; DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.jaIdentificou = true } }
            // trabalho interrompido por ligação morta: manda de novo, do começo
            if retomar, idTrabalho != nil {
                retomar = false; tentativas += 1; posicao = 0; ultimoAvanco = Date(); inicioEnvio = Date()
                registrar("reenviando a etiqueta depois de reconectar")
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.escrever() }
            }
        } else {
            registrar("a impressora não mostrou canal de escrita")
            central.cancelPeripheralConnection(p)
        }
    }

    // ---------- estado ----------
    func consultarEstado() {
        guard let p = impressora, let c = canal, idTrabalho == nil else { return }
        if !jaRespondeu { consultasSemResposta += 1; if consultasSemResposta > 3 { return } } // este modelo não informa estado por Bluetooth
        consultaQuando = Date()
        p.writeValue(Data([0x1B, 0x21, 0x3F]), for: c, type: c.properties.contains(.writeWithoutResponse) ? .withoutResponse : .withResponse)
    }

    func peripheral(_ p: CBPeripheral, didUpdateValueFor ch: CBCharacteristic, error: Error?) {
        pulsoPedido = nil // qualquer resposta prova que a ligação está viva
        guard let v = ch.value, let b = v.first else { return }
        if ch.uuid.uuidString.hasPrefix("2A2") && jaIdentificou { return } // leitura de sinal de vida: não polui o registro
        if v.count != 1 || ch.uuid.uuidString.hasPrefix("2A2") {
            let texto = String(data: v, encoding: .utf8)?.trimmingCharacters(in: .controlCharacters) ?? ""
            registrar("resposta em \(ch.uuid.uuidString) (\(v.count) bytes): " + v.prefix(40).map { String(format: "%02x", $0) }.joined(separator: " ") + (texto.isEmpty ? "" : " = \(texto)"))
            return
        }
        registrar("byte de estado em \(ch.uuid.uuidString): 0x\(String(b, radix: 16))")
        if estado != Int(b) || !jaRespondeu { registrar("estado da impressora: 0x\(String(b, radix: 16)) (\(v.count) byte(s))") }
        estado = Int(b); estadoQuando = Date(); jaRespondeu = true
        informar()
    }

    // conta para a ponte o que a impressora respondeu (ou que não respondeu)
    func informar() {
        guard let url = URL(string: "\(ponte)/api/ble/estado") else { return }
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        let respondeAgora = jaRespondeu && Date().timeIntervalSince(estadoQuando) < 15
        // bt: 3 = sem permissão, 4 = desligado, 5 = ligado (CBManagerState)
        var corpo: [String: Any] = ["conectada": canal != nil, "nome": impressora?.name ?? nomeAlvo, "jaRespondeu": jaRespondeu, "respondeAgora": respondeAgora, "bt": central.state.rawValue, "achadosSemConexao": achadosSemConexao, "solta": solta]
        if let e = estado, respondeAgora { corpo["estado"] = e }
        r.httpBody = try? JSONSerialization.data(withJSONObject: corpo)
        URLSession.shared.dataTask(with: r).resume()
    }

    // ---------- encerramento limpo ----------
    // Para de pegar trabalho, espera o envio em curso (até `esperaEnvio` s), desconecta e espera a
    // confirmação do macOS (até 3 s). Depois chama `pronto`.
    func desconectarLimpo(motivo: String, esperaEnvio: TimeInterval, pronto: @escaping () -> Void) {
        if encerrando { return }
        encerrando = true
        central.stopScan()
        let limite = Date().addingTimeInterval(esperaEnvio)
        func passo() {
            if idTrabalho != nil, Date() < limite {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { passo() }
                return
            }
            if let id = idTrabalho {
                registrar("\(motivo): envio não terminou a tempo; volta para a fila")
                retomar = false; bomba?.invalidate(); bomba = nil
                confirmar(id, ok: false, erro: "o conector encerrou no meio do envio; sai de novo quando a impressora voltar")
            }
            guard let p = impressora, central.state == .poweredOn else {
                impressora = nil; canal = nil; conectandoDesde = nil
                registrar("\(motivo): sem ligação aberta")
                pronto(); return
            }
            var feito = false
            let terminar = { (texto: String) in
                if feito { return }
                feito = true
                registrar("\(motivo): \(texto)")
                pronto()
            }
            aoDesconectar = { terminar("desconectei da impressora antes") }
            central.cancelPeripheralConnection(p)
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
                self?.aoDesconectar = nil
                self?.impressora = nil; self?.canal = nil; self?.conectandoDesde = nil
                terminar("pedi a desconexão (sem confirmação em 3 s)")
            }
        }
        passo()
    }

    // Mac acordou (ou o sono foi cancelado): volta a ligar.
    func retomarDepoisDeDormir() {
        guard encerrando else { return }
        encerrando = false
        registrar("Mac acordou; reconectando a impressora")
        uuidFalhou = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.reconectarOuProcurar() }
    }

    // ---------- trabalhos ----------
    // Esquece a impressora atual sem perder o trabalho em andamento (ele é reenviado ao reconectar).
    func esquecerLigacao() {
        bomba?.invalidate(); bomba = nil
        if let p = impressora, central.state == .poweredOn { central.cancelPeripheralConnection(p) }
        impressora = nil; canal = nil; canalInfo = nil; pulsoPedido = nil; conectandoDesde = nil
        if !retomar { ocupado = false; idTrabalho = nil }
        informar()
    }

    func tique() {
        // solta para outros aparelhos: só pergunta à ponte se há etiqueta esperando; havendo, liga de novo
        if solta {
            if contador % 3 == 0 { informar() }
            contador += 1
            guard !perguntando, !encerrando, let url = URL(string: "\(ponte)/api/ble/tem") else { return }
            perguntando = true
            URLSession.shared.dataTask(with: url) { [weak self] d, _, _ in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    self.perguntando = false
                    if let d = d, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any], j["tem"] as? Bool == true, self.solta {
                        self.solta = false; self.ultimaAtividade = Date(); self.uuidFalhou = false
                        registrar("etiqueta na fila; ligando de novo na impressora")
                        self.informar(); self.reconectarOuProcurar()
                    }
                }
            }.resume()
            return
        }
        // parada há 1 min, sem envio nem etiqueta esperando: solta a térmica para outros aparelhos
        if canal != nil, idTrabalho == nil, !ocupado, !encerrando, Date().timeIntervalSince(ultimaAtividade) > soltarDepois {
            desconectarLimpo(motivo: "parada há 1 min", esperaEnvio: 0) { [weak self] in
                guard let self = self else { return }
                self.encerrando = false; self.solta = true
                registrar("soltei a térmica para outros aparelhos; ligo de novo quando chegar etiqueta")
                self.informar()
            }
            return
        }
        // "parece conectado mas está travado": o pedido de conexão ficou sem resposta (impressora
        // desligada, fora de alcance ou presa em outro aparelho). Desiste em 12 s e procura de novo.
        if let desde = conectandoDesde, Date().timeIntervalSince(desde) > 12 {
            registrar("a impressora não completou a conexão em 12 s; procurando de novo")
            if viaUUID { uuidFalhou = true; viaUUID = false; registrar("o endereço salvo não respondeu; a próxima busca é pelo nome \(nomeAlvo)") }
            retomar = idTrabalho != nil
            esquecerLigacao()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.reconectarOuProcurar() }
            return
        }
        // sem impressora e sem busca em andamento (ex.: depois de dormir): volta a procurar a cada 15 s
        if impressora == nil, central.state == .poweredOn, contador % 15 == 0 {
            if !central.isScanning { reconectarOuProcurar() }
        }
        // envio parado há mais de 4 s com a ligação pronta (só depois de conectar; durante a conexão vale o limite de 12 s acima): a ligação morreu. Reconecta e manda de novo, sem falhar o trabalho
        if idTrabalho != nil, canal != nil, conectandoDesde == nil, Date().timeIntervalSince(ultimoAvanco) > 4, let p = impressora {
            registrar("envio parado; reiniciando a conexão para mandar de novo")
            retomar = true
            central.cancelPeripheralConnection(p)
            return
        }
        contador += 1
        // Keepalive a cada 5 s (antes era 10 s): evita timeout de inatividade do macOS/CoreBluetooth.
        // Se a impressora não responder em 4 s, força reconexão imediata.
        if idTrabalho == nil, canal != nil, let p = impressora {
            if let pedido = pulsoPedido, Date().timeIntervalSince(pedido) > 4 {
                registrar("keepalive sem resposta há \(Int(Date().timeIntervalSince(pedido)))s; reconectando")
                pulsoPedido = nil
                central.cancelPeripheralConnection(p)
                return
            }
            if contador % 5 == 0, pulsoPedido == nil, let ch = canalInfo { pulsoPedido = Date(); p.readValue(for: ch) }
        }
        if contador % 3 == 0 { informar() }
        guard canal != nil, !ocupado, !encerrando else { return }
        if contador % 4 == 0 { consultarEstado() }
        guard let url = URL(string: "\(ponte)/api/ble/proximo") else { return }
        ocupado = true
        URLSession.shared.dataTask(with: url) { [weak self] d, _, _ in
            DispatchQueue.main.async {
                guard let self = self else { return }
                guard let d = d, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                      let id = j["id"] as? Int, let b64 = j["dados"] as? String, let bytes = Data(base64Encoded: b64) else {
                    self.ocupado = false
                    return
                }
                self.idTrabalho = id; self.ultimaAtividade = Date(); self.dados = bytes; self.posicao = 0; self.ultimoAvanco = Date(); self.inicioEnvio = Date(); self.tentativas = 0
                registrar("enviando etiqueta \(id) (\(bytes.count) bytes)")
                self.escrever()
            }
        }.resume()
    }

    // Envio com teto de velocidade. O Bluetooth do computador consegue mandar ~40 KB por segundo,
    // mas o módulo da impressora repassa os dados por uma serial lenta: nessa velocidade ele
    // perde bytes e nada imprime (a impressora fica esperando o resto da imagem). O ritmo abaixo
    // (10 KB por segundo, uns 8 s por etiqueta) é o que comprovadamente imprime.
    let bytesPorSegundo = 10_000.0
    var bomba: Timer?
    func escrever() {
        bomba?.invalidate()
        bomba = Timer.scheduledTimer(withTimeInterval: 0.01, repeats: true) { [weak self] _ in self?.bombear() }
    }
    func bombear() {
        guard let p = impressora, let c = canal, let id = idTrabalho else { bomba?.invalidate(); bomba = nil; return }
        let semResposta = c.properties.contains(.writeWithoutResponse)
        let tamanho = max(20, min(180, p.maximumWriteValueLength(for: semResposta ? .withoutResponse : .withResponse)))
        // quanto já poderia ter saído até agora, pelo teto de velocidade
        let permitido = Int(Date().timeIntervalSince(inicioEnvio) * bytesPorSegundo) + tamanho
        while posicao < dados.count && posicao < permitido {
            if semResposta && !p.canSendWriteWithoutResponse { return } // tenta de novo no próximo tique
            let fim = min(posicao + tamanho, dados.count)
            p.writeValue(dados.subdata(in: posicao..<fim), for: c, type: semResposta ? .withoutResponse : .withResponse)
            posicao = fim
            ultimoAvanco = Date()
            if !semResposta { return } // retoma em didWriteValueFor
        }
        guard posicao >= dados.count else { return }
        bomba?.invalidate(); bomba = nil
        registrar("etiqueta \(id) enviada (\(dados.count) bytes em \(String(format: "%.1f", Date().timeIntervalSince(inicioEnvio))) s)")
        confirmar(id, ok: true, erro: "")
    }

    func peripheralIsReady(toSendWriteWithoutResponse p: CBPeripheral) {}

    func peripheral(_ p: CBPeripheral, didWriteValueFor c: CBCharacteristic, error: Error?) {
        if let e = error, let id = idTrabalho { bomba?.invalidate(); bomba = nil; confirmar(id, ok: false, erro: e.localizedDescription); return }
        if idTrabalho != nil { bombear() }
    }

    func confirmar(_ id: Int, ok: Bool, erro: String) {
        idTrabalho = nil; ultimaAtividade = Date()
        guard let url = URL(string: "\(ponte)/api/ble/feito") else { ocupado = false; return }
        var r = URLRequest(url: url)
        r.httpMethod = "POST"
        r.httpBody = try? JSONSerialization.data(withJSONObject: ["id": id, "ok": ok, "erro": erro])
        URLSession.shared.dataTask(with: r) { [weak self] _, _, _ in
            DispatchQueue.main.async { self?.ocupado = false }
        }.resume()
    }
}

guard CommandLine.arguments.count > 1 else {
    print("uso: conector-bluetooth <caminho do config.json>")
    exit(2)
}
let conector = Conector(caminhoConfig: CommandLine.arguments[1])

// SIGTERM (launchd ao desligar, reiniciar, sair da sessão ou kickstart) e SIGINT: sai só depois de
// soltar a impressora. O launchd espera até ExitTimeOut (20 s no plist) antes de matar.
var fontesDeSinal: [DispatchSourceSignal] = []
for sinal in [SIGTERM, SIGINT] {
    signal(sinal, SIG_IGN)
    let fonte = DispatchSource.makeSignalSource(signal: sinal, queue: .main)
    fonte.setEventHandler {
        conector.desconectarLimpo(motivo: "encerrando (sinal \(sinal))", esperaEnvio: 12) { exit(0) }
    }
    fonte.resume()
    fontesDeSinal.append(fonte)
}

// Energia: antes de dormir desconecta (o macOS espera a resposta até 30 s); ao acordar reconecta.
// Constantes de IOKit/IOMessage.h: iokit_common_msg(x) = 0xE0000000 | x
let msgPodeDormir: UInt32 = 0xE000_0270, msgVaiDormir: UInt32 = 0xE000_0280
let msgNaoVaiDormir: UInt32 = 0xE000_0290, msgLigou: UInt32 = 0xE000_0300
var portaEnergia: io_connect_t = 0
var notificadorEnergia: IONotificationPortRef?
var objetoEnergia: io_object_t = 0
portaEnergia = IORegisterForSystemPower(nil, &notificadorEnergia, { _, _, tipo, argumento in
    let id = Int(bitPattern: argumento)
    switch tipo {
    case msgPodeDormir: IOAllowPowerChange(portaEnergia, id)
    case msgVaiDormir:
        if conector.encerrando { IOAllowPowerChange(portaEnergia, id) }
        else { conector.desconectarLimpo(motivo: "Mac vai dormir", esperaEnvio: 12) { IOAllowPowerChange(portaEnergia, id) } }
    case msgNaoVaiDormir, msgLigou: conector.retomarDepoisDeDormir()
    default: break
    }
}, &objetoEnergia)
if portaEnergia != 0, let n = notificadorEnergia {
    CFRunLoopAddSource(CFRunLoopGetMain(), IONotificationPortGetRunLoopSource(n).takeUnretainedValue(), .defaultMode)
} else {
    registrar("aviso: sem aviso de energia do macOS; ao dormir a ligação não é solta antes")
}
RunLoop.main.run()
