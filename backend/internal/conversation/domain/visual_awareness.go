package domain

import (
	"fmt"
	"strings"
)

// VisualAwareness is the conversation domain's decoupled snapshot of what Sera currently sees.
type VisualAwareness struct {
	CameraLive                 bool
	PersonPresent              bool
	LookingAtCamera            bool
	GazeDirection              string
	GazeConfidence             float64
	GenderLabel                string
	GenderConfidence           float64
	UpperGarmentColor          string
	UpperGarmentSecondaryColor string
	WearingHat                 bool
	HatColor                   string
	WearingGlasses             bool
	HoldingLeft                []string
	HoldingRight               []string
	NearbyObjects              []string
}

func (v VisualAwareness) FormatPromptBlock() string {
	if !v.CameraLive {
		return "[Percepción visual en vivo]\nCámara apagada o sin señal actual. En este momento no puedes ver al usuario."
	}
	if !v.PersonPresent {
		return "[Percepción visual en vivo]\nCámara activa, pero actualmente no se distingue ninguna persona frente a la cámara."
	}

	var b strings.Builder
	b.WriteString("[Percepción visual en vivo]\n")
	b.WriteString("- Cámara: activa, usuario presente.\n")

	if v.LookingAtCamera {
		fmt.Fprintf(&b, "- Mirada: el usuario te está mirando de frente (confianza %d%%).\n", int(v.GazeConfidence*100+0.5))
	} else if v.GazeDirection != "" && v.GazeDirection != "ausente" {
		fmt.Fprintf(&b, "- Mirada: mirando hacia %s.\n", v.GazeDirection)
	}

	switch v.GenderLabel {
	case "hombre", "mujer":
		fmt.Fprintf(&b, "- Género facial estimado: %s (confianza %d%%).\n", v.GenderLabel, int(v.GenderConfidence*100+0.5))
	default:
		b.WriteString("- Género facial estimado: indeterminado (usa trato neutro salvo que el usuario diga lo contrario).\n")
	}

	if v.UpperGarmentColor != "" {
		if v.UpperGarmentSecondaryColor != "" {
			fmt.Fprintf(&b, "- Prenda superior: %s con detalles en %s.\n", v.UpperGarmentColor, v.UpperGarmentSecondaryColor)
		} else {
			fmt.Fprintf(&b, "- Prenda superior: %s.\n", v.UpperGarmentColor)
		}
	}

	if v.WearingHat {
		if v.HatColor != "" {
			fmt.Fprintf(&b, "- Usa gorra: sí, color %s.\n", v.HatColor)
		} else {
			b.WriteString("- Usa gorra: sí.\n")
		}
	}

	if v.WearingGlasses {
		b.WriteString("- Usa lentes: sí.\n")
	} else {
		b.WriteString("- Usa lentes: no.\n")
	}

	if len(v.HoldingRight) > 0 {
		fmt.Fprintf(&b, "- Sosteniendo en mano derecha: %s.\n", strings.Join(v.HoldingRight, ", "))
	}
	if len(v.HoldingLeft) > 0 {
		fmt.Fprintf(&b, "- Sosteniendo en mano izquierda: %s.\n", strings.Join(v.HoldingLeft, ", "))
	}
	if len(v.HoldingRight) == 0 && len(v.HoldingLeft) == 0 {
		b.WriteString("- Sosteniendo en las manos: nada detectado.\n")
	}

	if len(v.NearbyObjects) > 0 {
		fmt.Fprintf(&b, "- Otros objetos visibles cerca: %s.\n", strings.Join(v.NearbyObjects, ", "))
	}

	return strings.TrimRight(b.String(), "\n")
}
