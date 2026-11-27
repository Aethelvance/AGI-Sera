package weather

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestOpenMeteoProviderCachesAndFormatsAyacuchoEnvironment(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("timezone") != "America/Lima" {
			t.Errorf("expected timezone America/Lima, got %q", r.URL.Query().Get("timezone"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"current": {
				"temperature_2m": 16.4,
				"apparent_temperature": 15.2,
				"relative_humidity_2m": 58,
				"weather_code": 2,
				"wind_speed_10m": 11.3,
				"is_day": 1
			}
		}`))
	}))
	defer srv.Close()

	provider := NewOpenMeteoProvider(Config{
		City:      "Ayacucho, Perú",
		Latitude:  -13.1631,
		Longitude: -74.2236,
		Timezone:  "America/Lima",
		Endpoint:  srv.URL,
	})
	provider.nowFn = func() time.Time {
		return time.Date(2026, time.November, 27, 15, 30, 0, 0, time.UTC) // 10:30 AM Lima
	}

	provider.refreshOnce(context.Background())
	env := provider.CurrentEnvironment(context.Background())

	if !env.WeatherAvailable {
		t.Fatalf("expected WeatherAvailable=true after refresh")
	}
	if env.DayPeriod() != "mañana" {
		t.Fatalf("expected mañana at 10:30 Lima, got %q", env.DayPeriod())
	}
	block := env.FormatPromptBlock()
	for _, want := range []string{
		"Ayacucho, Perú",
		"10:30 a. m.",
		"16 °C",
		"parcialmente nublado",
		"humedad 58%",
	} {
		if !strings.Contains(block, want) {
			t.Errorf("expected %q in environment block:\n%s", want, block)
		}
	}
}
