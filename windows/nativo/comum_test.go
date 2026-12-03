package main

import (
	"testing"
	"time"
)

func TestEhTermica(t *testing.T) {
	for nome, quer := range map[string]bool{
		"LABEL-9X20":         true,
		"Label LABEL-9X20":   true,
		"POS Label Printer":  true,
		"OIA-8370-B":         true,
		"Brother DCP-T530DW": false,
		"HP DeskJet 2700":    false,
		"EPSON L3250 Series": false,
		"Canon PIXMA":        false,
		"Impressora USB":     true,
		"Photon":             true, // "hp" só conta como palavra inteira ou começo
	} {
		if ehTermica(nome) != quer {
			t.Errorf("ehTermica(%q) = %v, queria %v", nome, !quer, quer)
		}
	}
}

func TestMotivoDoEstado(t *testing.T) {
	if m := motivoDoEstado(0x18); m != "" {
		t.Errorf("0x18 deveria estar pronta, veio %q", m)
	}
	if m := motivoDoEstado(0x38); m != "sem papel" {
		t.Errorf("0x38 = %q", m)
	}
	if m := motivoDoEstado(0x10); m == "" {
		t.Error("0x10 (com erro) deveria recusar")
	}
	if m := motivoDoEstado(0x08); m == "" {
		t.Error("0x08 (fora de linha) deveria recusar")
	}
}

func TestLer1284(t *testing.T) {
	fab, modelo := ler1284("MFG:Label;MDL:LABEL-9X20;CMD:TSPL;CLS:PRINTER;")
	if fab != "Label" || modelo != "LABEL-9X20" {
		t.Errorf("veio %q %q", fab, modelo)
	}
	fab, modelo = ler1284("MANUFACTURER:Brother;MODEL:DCP-T530DW;")
	if fab != "Brother" || modelo != "DCP-T530DW" {
		t.Errorf("veio %q %q", fab, modelo)
	}
}

func TestSerieDoCaminho(t *testing.T) {
	c := `\\?\usb#vid_0483&pid_5720#92200000000#{28d78fad-5a12-11d1-ae5b-0000f803a8c2}`
	if s := serieDoCaminho(c); s != "92200000000" {
		t.Errorf("série = %q", s)
	}
	if s := serieDoCaminho(`\\?\usb#vid_0483&pid_5720#6&2a1b3c&0&1#{28d78fad-5a12-11d1-ae5b-0000f803a8c2}`); s != "" {
		t.Errorf("instância gerada pelo Windows não é série: %q", s)
	}
}

func TestEsperaReinicio(t *testing.T) {
	quer := []time.Duration{10 * time.Second, 20 * time.Second, 40 * time.Second, time.Minute, time.Minute}
	for i, q := range quer {
		if e := esperaReinicio(i + 1); e != q {
			t.Errorf("falha %d: %s, queria %s", i+1, e, q)
		}
	}
}

func TestVidDeEscritorio(t *testing.T) {
	if !vidDeEscritorio(`\\?\usb#vid_04F9&pid_0123#E7890#{28d78fad-5a12-11d1-ae5b-0000f803a8c2}`) {
		t.Error("Brother pelo VID deveria ser de escritório")
	}
	if vidDeEscritorio(`\\?\usb#vid_0483&pid_5720#92200000000#{28d78fad-5a12-11d1-ae5b-0000f803a8c2}`) {
		t.Error("a térmica (VID 0483) não é de escritório")
	}
}
