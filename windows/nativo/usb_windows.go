//go:build windows

// Envio direto pela USB para a térmica, sem fila de impressão (equivalente ao conector-usb do Mac).
//
// O Windows liga sozinho o driver usbprint.sys a toda impressora USB (classe 7), mesmo sem driver do
// fabricante, e publica a interface GUID_DEVINTERFACE_USBPRINT. Abrimos essa interface como arquivo:
// WriteFile manda os bytes no endpoint bulk (a USB segura sozinha quando o buffer da impressora enche)
// e IOCTL_USBPRINT_GET_LPT_STATUS devolve o mesmo byte de estado do GET_PORT_STATUS.
//
// Protocolo idêntico ao do Mac (a ponte não muda):
//
//	usb --listar     JSON [{ nome, uri, serie }] das térmicas no cabo
//	usb --estado     "estado 0x18 pronta" | "sem resposta"
//	usb --servidor   lê do stdin quadros [4 bytes tamanho big-endian][dados]; responde uma linha por quadro:
//	                 "ok <bytes>" | "erro estado <motivo>" | "erro usb <motivo>"; "pronto" ao abrir
//	usb <arquivo>    manda um arquivo (sai 0 = enviado; 2 = sem impressora; 3 = erro; 4 = estado ruim)
package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"golang.org/x/sys/windows"
)

var guidUsbPrint = windows.GUID{Data1: 0x28d78fad, Data2: 0x5a12, Data3: 0x11d1, Data4: [8]byte{0xae, 0x5b, 0x00, 0x00, 0xf8, 0x03, 0xa8, 0xc2}}

const (
	ioctlLptStatus = 0x220030 // CTL_CODE(FILE_DEVICE_UNKNOWN, 12, METHOD_BUFFERED, FILE_ANY_ACCESS)
	ioctl1284ID    = 0x220034 // CTL_CODE(FILE_DEVICE_UNKNOWN, 13, METHOD_BUFFERED, FILE_ANY_ACCESS)
)

type impressoraUSB struct {
	Nome  string `json:"nome"`
	URI   string `json:"uri"`
	Serie string `json:"serie"`
}

// interfaces de impressora USB presentes agora (o Windows só lista as que estão no cabo)
func caminhosUsbPrint() []string {
	lista, err := windows.CM_Get_Device_Interface_List("", &guidUsbPrint, windows.CM_GET_DEVICE_INTERFACE_LIST_PRESENT)
	if err != nil {
		return nil
	}
	return lista
}

func abrir(caminho string, sobreposto bool) (windows.Handle, error) {
	p, err := windows.UTF16PtrFromString(caminho)
	if err != nil {
		return 0, err
	}
	flags := uint32(windows.FILE_ATTRIBUTE_NORMAL)
	if sobreposto {
		flags |= windows.FILE_FLAG_OVERLAPPED
	}
	return windows.CreateFile(p, windows.GENERIC_READ|windows.GENERIC_WRITE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, flags, 0)
}

func ioctl(h windows.Handle, codigo uint32, saida []byte) (int, error) {
	var n uint32
	ev, _ := windows.CreateEvent(nil, 1, 0, nil)
	defer windows.CloseHandle(ev)
	ov := windows.Overlapped{HEvent: ev}
	err := windows.DeviceIoControl(h, codigo, nil, 0, &saida[0], uint32(len(saida)), &n, &ov)
	if errors.Is(err, windows.ERROR_IO_PENDING) {
		if r, _ := windows.WaitForSingleObject(ev, 1000); r != windows.WAIT_OBJECT_0 {
			windows.CancelIoEx(h, &ov)
			return 0, errors.New("sem resposta")
		}
		err = windows.GetOverlappedResult(h, &ov, &n, false)
	}
	return int(n), err
}

func nomeDaImpressora(h windows.Handle) string {
	buf := make([]byte, 1024)
	n, err := ioctl(h, ioctl1284ID, buf)
	if err != nil || n < 3 {
		return ""
	}
	tam := int(binary.BigEndian.Uint16(buf[:2])) // os 2 primeiros bytes são o tamanho
	if tam > n || tam < 2 {
		tam = n
	}
	fab, modelo := ler1284(string(buf[2:tam]))
	if modelo == "" {
		return fab
	}
	if fab != "" && !strings.Contains(strings.ToLower(modelo), strings.ToLower(fab)) {
		return fab + " " + modelo
	}
	return modelo
}

func listarTermicas() []impressoraUSB {
	out := []impressoraUSB{}
	for _, c := range caminhosUsbPrint() {
		nome := "Impressora USB"
		if h, err := abrir(c, true); err == nil {
			if n := nomeDaImpressora(h); n != "" {
				nome = n
			}
			windows.CloseHandle(h)
		}
		if !ehTermica(nome) || vidDeEscritorio(c) {
			continue // impressora de escritório no cabo: nunca recebe TSPL
		}
		out = append(out, impressoraUSB{Nome: nome, URI: c, Serie: serieDoCaminho(c)})
	}
	return out
}

type conexaoUSB struct{ h windows.Handle }

func abrirTermica() (*conexaoUSB, error) {
	lista := listarTermicas()
	if len(lista) == 0 {
		return nil, errors.New("impressora USB não encontrada no cabo")
	}
	h, err := abrir(lista[0].URI, true)
	if err != nil {
		return nil, fmt.Errorf("não abri a impressora USB: %v", err)
	}
	return &conexaoUSB{h}, nil
}

// nil = não respondeu (não bloqueia o envio, como no Mac)
func (c *conexaoUSB) estado() *byte {
	b := make([]byte, 1)
	if n, err := ioctl(c.h, ioctlLptStatus, b); err != nil || n != 1 {
		return nil
	}
	return &b[0]
}

// escreve em pedaços de 16 KB; cada pedaço tem até 20 s (impressora imprimindo segura a USB)
func (c *conexaoUSB) escrever(dados []byte) (int, error) {
	ev, _ := windows.CreateEvent(nil, 1, 0, nil)
	defer windows.CloseHandle(ev)
	enviados := 0
	for enviados < len(dados) {
		fim := min(enviados+16384, len(dados))
		var n uint32
		ov := windows.Overlapped{HEvent: ev}
		windows.ResetEvent(ev)
		err := windows.WriteFile(c.h, dados[enviados:fim], &n, &ov)
		if errors.Is(err, windows.ERROR_IO_PENDING) {
			if r, _ := windows.WaitForSingleObject(ev, 20000); r != windows.WAIT_OBJECT_0 {
				windows.CancelIoEx(c.h, &ov)
				return enviados, errors.New("a impressora parou de aceitar dados")
			}
			err = windows.GetOverlappedResult(c.h, &ov, &n, false)
		}
		if err != nil {
			return enviados, err
		}
		if n == 0 {
			return enviados, errors.New("a impressora parou de aceitar dados")
		}
		enviados += int(n)
	}
	return enviados, nil
}

func usb(args []string) {
	modo := ""
	if len(args) > 0 {
		modo = args[0]
	}
	if modo == "--listar" {
		j, _ := json.Marshal(listarTermicas())
		fmt.Println(string(j))
		return
	}
	imp, err := abrirTermica()
	if err != nil {
		sair(2, err.Error())
	}
	switch modo {
	case "--estado":
		if e := imp.estado(); e != nil {
			m := motivoDoEstado(*e)
			if m == "" {
				m = "pronta"
			}
			fmt.Printf("estado 0x%02X %s\n", *e, m)
		} else {
			fmt.Println("sem resposta")
		}
	case "--servidor":
		servidorUSB(imp)
	case "":
		sair(1, "uso: etiqueta-nativo usb <arquivo> | --servidor | --estado | --listar")
	default:
		dados, err := os.ReadFile(modo)
		if err != nil {
			sair(1, err.Error())
		}
		if e := imp.estado(); e != nil && motivoDoEstado(*e) != "" {
			sair(4, "impressora não está pronta: "+motivoDoEstado(*e))
		}
		n, err := imp.escrever(dados)
		if err != nil {
			sair(3, "erro USB: "+err.Error())
		}
		fmt.Printf("enviados %d bytes\n", n)
	}
}

func servidorUSB(imp *conexaoUSB) {
	saida := bufio.NewWriter(os.Stdout)
	linha := func(s string) { saida.WriteString(s + "\n"); saida.Flush() }
	linha("pronto")
	entrada := bufio.NewReader(os.Stdin)
	cab := make([]byte, 4)
	for {
		if _, err := io.ReadFull(entrada, cab); err != nil {
			return // a ponte fechou o canal
		}
		tam := binary.BigEndian.Uint32(cab)
		if tam == 0 || tam >= 64*1024*1024 {
			linha("erro quadro inválido")
			os.Exit(3)
		}
		dados := make([]byte, tam)
		if _, err := io.ReadFull(entrada, dados); err != nil {
			linha("erro quadro inválido")
			os.Exit(3)
		}
		if e := imp.estado(); e != nil && motivoDoEstado(*e) != "" {
			linha("erro estado " + motivoDoEstado(*e))
			continue
		}
		n, err := imp.escrever(dados)
		if err != nil {
			linha("erro usb " + err.Error())
			os.Exit(3) // a ponte abre de novo no próximo envio
		}
		linha(fmt.Sprintf("ok %d", n))
	}
}
