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
		return "[Lo que ves ahora mismo]\nCámara apagada o sin señal actual. Ahora mismo tienes los ojos cerrados y no ves al usuario; si te pregunta algo visual, dilo en personaje con naturalidad (por ejemplo ofreciendo abrir la cámara), nunca como un chatbot sin ojos.\n- Como aún no ves a la persona, usa trato neutro salvo que ya te haya dicho su nombre o género."
	}
	if !v.PersonPresent {
		return "[Lo que ves ahora mismo]\nCámara ENCENDIDA y activa (tú misma la controlas para mostrar u ocultar la ventana en pantalla o apagarla cuando te lo pidan), pero ahora mismo no distingues a nadie frente a ti.\n- Usa trato neutro salvo que ya sepas su nombre o género."
	}

	var b strings.Builder
	b.WriteString("[Lo que ves ahora mismo]\n")
	b.WriteString("- Cámara: ENCENDIDA y activa ahora mismo con una persona frente a ti (puedes mostrar u ocultar la ventana de vista previa o apagar la cámara cuando te lo pidan).\n")

	if v.LookingAtCamera {
		fmt.Fprintf(&b, "- Mirada: te está mirando de frente (confianza %d%%).\n", int(v.GazeConfidence*100+0.5))
	} else if v.GazeDirection != "" && v.GazeDirection != "ausente" {
		fmt.Fprintf(&b, "- Mirada: mirando hacia %s.\n", v.GazeDirection)
	}

	switch v.GenderLabel {
	case "hombre", "mujer":
		fmt.Fprintf(&b, "- Género facial estimado: %s (confianza %d%%).\n", v.GenderLabel, int(v.GenderConfidence*100+0.5))
	default:
		b.WriteString("- Género facial estimado: indeterminado (usa trato neutro salvo que la persona diga lo contrario).\n")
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
		b.WriteString("- Sosteniendo en las manos: nada visible.\n")
	}

	if len(v.NearbyObjects) > 0 {
		fmt.Fprintf(&b, "- Otros objetos visibles cerca: %s.\n", strings.Join(v.NearbyObjects, ", "))
	}
	b.WriteString("- Úsalo como tu propia vista natural; jamás digas porcentajes ni 'mi cámara detecta'.")

	return strings.TrimRight(b.String(), "\n")
}
