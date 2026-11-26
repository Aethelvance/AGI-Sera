package domain

import (
	"strings"
	"testing"
)

func TestVisualAwarenessPromptFormatting(t *testing.T) {
	offline := VisualAwareness{CameraLive: false}.FormatPromptBlock()
	if !strings.Contains(offline, "Cámara apagada") {
		t.Fatalf("expected offline camera notice, got: %s", offline)
	}

	live := VisualAwareness{
		CameraLive:        true,
		PersonPresent:     true,
		LookingAtCamera:   true,
		GazeDirection:     "frente",
		GazeConfidence:    0.88,
		GenderLabel:       "hombre",
		GenderConfidence:  0.93,
		UpperGarmentColor: "negro",
		WearingHat:        true,
		HatColor:          "rojo",
		WearingGlasses:    true,
		HoldingRight:      []string{"cinta"},
		NearbyObjects:     []string{"botella"},
	}.FormatPromptBlock()

	for _, want := range []string{
		"mirando de frente",
		"hombre (confianza 93%)",
		"Prenda superior: negro",
		"Usa gorra: sí, color rojo",
		"Usa lentes: sí",
		"mano derecha: cinta",
		"Otros objetos visibles cerca: botella",
	} {
		if !strings.Contains(live, want) {
			t.Errorf("missing %q in prompt block:\n%s", want, live)
		}
	}
}
