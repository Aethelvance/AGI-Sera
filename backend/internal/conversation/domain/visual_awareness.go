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
	EnvironmentPromptBlock     string
}

func (v VisualAwareness) FormatPromptBlock() string {
	if !v.CameraLive {
		return "[Vista] Cámara apagada (ojos cerrados). Usa trato neutro si no sabes su nombre o género."
	}
	if !v.PersonPresent {
		return "[Vista] Cámara activa, pero no ves a nadie frente a ti ahora. Usa trato neutro si no sabes su nombre o género."
	}

	var b strings.Builder
	b.WriteString("[Vista]\n")
	b.WriteString("- Cámara activa con una persona frente a ti.\n")

	if v.LookingAtCamera {
		fmt.Fprintf(&b, "- Mirada: mirando de frente (confianza %d%%).\n", int(v.GazeConfidence*100+0.5))
	} else if v.GazeDirection != "" && v.GazeDirection != "ausente" {
		fmt.Fprintf(&b, "- Mirada: mirando hacia %s.\n", v.GazeDirection)
	}

	switch v.GenderLabel {
	case "hombre", "mujer":
		fmt.Fprintf(&b, "- Género estimado: %s (confianza %d%%).\n", v.GenderLabel, int(v.GenderConfidence*100+0.5))
	default:
		b.WriteString("- Género estimado: indeterminado (usa trato neutro).\n")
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
		fmt.Fprintf(&b, "- En mano derecha: %s.\n", strings.Join(v.HoldingRight, ", "))
	}
	if len(v.HoldingLeft) > 0 {
		fmt.Fprintf(&b, "- En mano izquierda: %s.\n", strings.Join(v.HoldingLeft, ", "))
	}
	if len(v.NearbyObjects) > 0 {
		fmt.Fprintf(&b, "- Otros objetos visibles cerca: %s.\n", strings.Join(v.NearbyObjects, ", "))
	}
	b.WriteString("- Comenta solo si viene al caso; jamás digas porcentajes ni 'mi cámara detecta'.")

	return strings.TrimRight(b.String(), "\n")
}
