// Partes do etiqueta-nativo que não dependem do Windows (testadas no Mac com `go test`).
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Marcas de impressora de escritório: nunca recebem TSPL (mesma lista do conector-usb do Mac e do impressora.js).
var marcasEscritorio = []string{"brother", "hp", "hewlett", "epson", "canon", "samsung", "lexmark", "ricoh", "kyocera",
	"xerox", "oki", "sharp", "konica", "minolta", "pantum", "dell", "fuji"}

func ehTermica(nome string) bool {
	n := strings.ToLower(nome)
	palavras := regexp.MustCompile(`[^\p{L}\p{N}]+`).Split(n, -1)
	for _, m := range marcasEscritorio {
		if strings.HasPrefix(n, m) {
			return false
		}
		for _, p := range palavras {
			if p == m || strings.HasPrefix(p, m+"-") {
				return false
			}
		}
	}
	return true
}

// Fabricantes de impressora de escritório pelo código USB (VID), para quando a impressora não informa o nome:
// Brother, HP, Epson, Canon, Samsung, Lexmark, Ricoh, Kyocera, Xerox, OKI, Sharp, Konica Minolta, Pantum, Dell
var vidsEscritorio = []string{"04f9", "03f0", "04b8", "04a9", "04e8", "043d", "05ca", "0482", "0924", "06bc", "04dd", "132b", "232b", "413c"}

func vidDoCaminho(caminho string) string {
	m := regexp.MustCompile(`(?i)vid_([0-9a-f]{4})`).FindStringSubmatch(caminho)
	if m == nil {
		return ""
	}
	return strings.ToLower(m[1])
}

func vidDeEscritorio(caminho string) bool {
	v := vidDoCaminho(caminho)
	for _, e := range vidsEscritorio {
		if v == e {
			return true
		}
	}
	return false
}

// Estado da classe impressora USB (o mesmo byte do GET_PORT_STATUS e do IOCTL_USBPRINT_GET_LPT_STATUS):
// bit5 = sem papel, bit4 = selecionada (on-line), bit3 = sem erro (1 = ok). Pronta e com papel: 0x18.
func motivoDoEstado(e byte) string {
	var m []string
	if e&0x20 != 0 {
		m = append(m, "sem papel")
	}
	if e&0x08 == 0 {
		m = append(m, "impressora com erro (tampa aberta ou papel travado?)")
	}
	if e&0x10 == 0 {
		m = append(m, "impressora fora de linha (pausada?)")
	}
	return strings.Join(m, ", ")
}

// Identificação IEEE 1284 ("MFG:Label;MDL:LABEL-9X20;CMD:TSPL;"): devolve fabricante e modelo
func ler1284(id string) (fab, modelo string) {
	for _, parte := range strings.Split(id, ";") {
		kv := strings.SplitN(parte, ":", 2)
		if len(kv) != 2 {
			continue
		}
		chave, valor := strings.ToUpper(strings.TrimSpace(kv[0])), strings.TrimSpace(kv[1])
		switch chave {
		case "MFG", "MANUFACTURER":
			fab = valor
		case "MDL", "MODEL":
			modelo = valor
		}
	}
	return
}

// Número de série no caminho da interface: \\?\usb#vid_xxxx&pid_yyyy#<série>#{guid}
func serieDoCaminho(caminho string) string {
	partes := strings.Split(caminho, "#")
	if len(partes) >= 4 {
		s := partes[2]
		if !strings.Contains(s, "&") { // "&" = instância gerada pelo Windows (aparelho sem série)
			return s
		}
	}
	return ""
}

// Pastas da instalação: o exe fica em <raiz>\nativo\etiqueta-nativo.exe
func raiz() string {
	if r := os.Getenv("ETIQUETA_RAIZ"); r != "" {
		return r
	}
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(filepath.Dir(exe))
}

// Registro com data e hora, como o resto da ponte
func registrar(formato string, args ...any) {
	fmt.Printf("%s %s\n", time.Now().Format("2006-01-02 15:04:05"), fmt.Sprintf(formato, args...))
}

// Espera crescente para reinícios: 10 s, 20 s, 40 s, teto de 60 s
func esperaReinicio(falhasSeguidas int) time.Duration {
	d := 10 * time.Second
	for i := 1; i < falhasSeguidas && d < time.Minute; i++ {
		d *= 2
	}
	if d > time.Minute {
		d = time.Minute
	}
	return d
}
