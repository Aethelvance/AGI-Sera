package domain

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"
)

// EnvironmentAwareness holds the real local time (America/Lima) and live cached weather
// for Sera's host location (default: Ayacucho, Perú) without adding per-turn latency.
type EnvironmentAwareness struct {
	City             string
	Timezone         string
	Now              time.Time
	WeatherAvailable bool
	TemperatureC     float64
	FeelsLikeC       float64
	HumidityPct      int
	WindKmh          float64
	Condition        string
	IsDay            bool
}

// EnvironmentContextProviderPort supplies real-time local clock & cached weather to conversation turns.
type EnvironmentContextProviderPort interface {
	CurrentEnvironment(ctx context.Context) EnvironmentAwareness
}

var (
	spanishWeekdays = [...]string{
		"domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado",
	}
	spanishMonths = [...]string{
		"", "enero", "febrero", "marzo", "abril", "mayo", "junio",
		"julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
	}
)

// SpanishDayPeriod maps a 0-23 local hour to natural Spanish time-of-day wording.
func SpanishDayPeriod(hour int) string {
	switch {
	case hour >= 5 && hour < 12:
		return "mañana"
	case hour >= 12 && hour < 19:
		return "tarde"
	case hour >= 19 && hour <= 23:
		return "noche"
	default:
		return "madrugada"
	}
}

func formatSpanishClock12h(t time.Time) string {
	h := t.Hour()
	suffix := "a. m."
	if h >= 12 {
		suffix = "p. m."
	}
	h12 := h % 12
	if h12 == 0 {
		h12 = 12
	}
	return fmt.Sprintf("%d:%02d %s", h12, t.Minute(), suffix)
}

func (e EnvironmentAwareness) DayPeriod() string {
	if e.Now.IsZero() {
		return SpanishDayPeriod(time.Now().Hour())
	}
	return SpanishDayPeriod(e.Now.Hour())
}

func (e EnvironmentAwareness) FormatPromptBlock() string {
	if e.Now.IsZero() {
		return ""
	}
	city := strings.TrimSpace(e.City)
	if city == "" {
		city = "Ayacucho, Perú"
	}
	tz := strings.TrimSpace(e.Timezone)
	if tz == "" {
		tz = "America/Lima"
	}

	weekday := spanishWeekdays[int(e.Now.Weekday())]
	month := spanishMonths[int(e.Now.Month())]
	period := e.DayPeriod()

	var b strings.Builder
	b.WriteString("[Fecha, hora y clima real ahora]\n")
	fmt.Fprintf(&b, "- Ubicación: %s (hora oficial %s).\n", city, tz)
	fmt.Fprintf(
		&b,
		"- Fecha y hora exacta: %s %d de %s de %d, %s (%s).\n",
		weekday,
		e.Now.Day(),
		month,
		e.Now.Year(),
		formatSpanishClock12h(e.Now),
		period,
	)
	if e.WeatherAvailable {
		temp := int(math.Round(e.TemperatureC))
		feels := int(math.Round(e.FeelsLikeC))
		wind := int(math.Round(e.WindKmh))
		cond := strings.TrimSpace(e.Condition)
		if cond == "" {
			cond = "cielo variable"
		}
		fmt.Fprintf(
			&b,
			"- Clima actual en %s: %d °C (sensación %d °C), %s, humedad %d%%, viento %d km/h.\n",
			city,
			temp,
			feels,
			cond,
			e.HumidityPct,
			wind,
		)
	}
	b.WriteString("- Usa estos datos reales con naturalidad cuando venga al caso o te pregunten la hora o el clima; nunca los recites todos de golpe como noticiero.")
	return b.String()
}
