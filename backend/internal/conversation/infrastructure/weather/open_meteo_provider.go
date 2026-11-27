package weather

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/conversation/domain"
)

const (
	defaultRefreshInterval = 15 * time.Minute
	openMeteoEndpoint      = "https://api.open-meteo.com/v1/forecast"
)

type Config struct {
	City      string
	Latitude  float64
	Longitude float64
	Timezone  string
	Endpoint  string
}

// OpenMeteoProvider fetches free, keyless live weather for Ayacucho, Perú (or configured city)
// on a background 15-minute cache while always returning exact America/Lima local time with 0ms turn overhead.
type OpenMeteoProvider struct {
	city      string
	lat       float64
	lon       float64
	tzName    string
	loc       *time.Location
	endpoint  string
	client    *http.Client
	nowFn     func() time.Time
	mu        sync.RWMutex
	hasData   bool
	tempC     float64
	feelsC    float64
	humidity  int
	windKmh   float64
	condition string
	isDay     bool
	updatedAt time.Time
}

func NewOpenMeteoProvider(cfg Config) *OpenMeteoProvider {
	city := strings.TrimSpace(cfg.City)
	if city == "" {
		city = "Ayacucho, Perú"
	}
	lat := cfg.Latitude
	lon := cfg.Longitude
	if lat == 0 && lon == 0 {
		lat = -13.1631
		lon = -74.2236
	}
	tzName := strings.TrimSpace(cfg.Timezone)
	if tzName == "" {
		tzName = "America/Lima"
	}
	loc, err := time.LoadLocation(tzName)
	if err != nil {
		// Guaranteed fallback to Peru UTC-5 even on minimal containers without tzdata
		loc = time.FixedZone("America/Lima", -5*3600)
	}
	endpoint := strings.TrimSpace(cfg.Endpoint)
	if endpoint == "" {
		endpoint = openMeteoEndpoint
	}
	return &OpenMeteoProvider{
		city:     city,
		lat:      lat,
		lon:      lon,
		tzName:   tzName,
		loc:      loc,
		endpoint: endpoint,
		client:   &http.Client{Timeout: 3500 * time.Millisecond},
		nowFn:    time.Now,
	}
}

// StartBackgroundRefresh kicks off an immediate non-blocking weather fetch and refreshes every 15 minutes.
func (p *OpenMeteoProvider) StartBackgroundRefresh(ctx context.Context) {
	go func() {
		p.refreshOnce(ctx)
		ticker := time.NewTicker(defaultRefreshInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				p.refreshOnce(ctx)
			}
		}
	}()
}

func (p *OpenMeteoProvider) CurrentEnvironment(_ context.Context) domain.EnvironmentAwareness {
	nowLocal := p.nowFn().In(p.loc)
	p.mu.RLock()
	hasData := p.hasData && !p.updatedAt.IsZero() && time.Since(p.updatedAt) < 90*time.Minute
	env := domain.EnvironmentAwareness{
		City:             p.city,
		Timezone:         p.tzName,
		Now:              nowLocal,
		WeatherAvailable: hasData,
		TemperatureC:     p.tempC,
		FeelsLikeC:       p.feelsC,
		HumidityPct:      p.humidity,
		WindKmh:          p.windKmh,
		Condition:        p.condition,
		IsDay:            p.isDay,
	}
	p.mu.RUnlock()
	return env
}

type openMeteoResponse struct {
	Current *struct {
		Temperature2m       float64 `json:"temperature_2m"`
		ApparentTemperature float64 `json:"apparent_temperature"`
		RelativeHumidity2m  int     `json:"relative_humidity_2m"`
		WeatherCode         int     `json:"weather_code"`
		WindSpeed10m        float64 `json:"wind_speed_10m"`
		IsDay               int     `json:"is_day"`
	} `json:"current"`
}

func (p *OpenMeteoProvider) refreshOnce(ctx context.Context) {
	reqCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	q := url.Values{}
	q.Set("latitude", fmt.Sprintf("%.4f", p.lat))
	q.Set("longitude", fmt.Sprintf("%.4f", p.lon))
	q.Set("current", "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day")
	q.Set("timezone", p.tzName)

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, p.endpoint+"?"+q.Encode(), nil)
	if err != nil {
		return
	}
	resp, err := p.client.Do(req)
	if err != nil {
		log.Printf("[weather] open-meteo fetch skipped (%s): %v", p.city, err)
		return
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode != http.StatusOK {
		log.Printf("[weather] open-meteo returned HTTP %d", resp.StatusCode)
		return
	}

	var parsed openMeteoResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<10)).Decode(&parsed); err != nil || parsed.Current == nil {
		return
	}

	cur := parsed.Current
	cond := describeWMOCodeSpanish(cur.WeatherCode, cur.IsDay == 1)

	p.mu.Lock()
	p.hasData = true
	p.tempC = cur.Temperature2m
	p.feelsC = cur.ApparentTemperature
	p.humidity = cur.RelativeHumidity2m
	p.windKmh = cur.WindSpeed10m
	p.condition = cond
	p.isDay = cur.IsDay == 1
	p.updatedAt = time.Now()
	p.mu.Unlock()

	log.Printf("[weather] %s: %.1f°C (sensación %.1f°C), %s, humedad %d%%, viento %.0f km/h",
		p.city, cur.Temperature2m, cur.ApparentTemperature, cond, cur.RelativeHumidity2m, cur.WindSpeed10m)
}

func describeWMOCodeSpanish(code int, isDay bool) string {
	switch code {
	case 0:
		if isDay {
			return "cielo despejado y soleado"
		}
		return "cielo despejado"
	case 1:
		return "mayormente despejado"
	case 2:
		return "parcialmente nublado"
	case 3:
		return "nublado"
	case 45, 48:
		return "con neblina"
	case 51, 53, 55:
		return "llovizna ligera"
	case 56, 57:
		return "llovizna fría"
	case 61:
		return "lluvia ligera"
	case 63:
		return "lluvia moderada"
	case 65:
		return "lluvia fuerte"
	case 66, 67:
		return "lluvia fría intensa"
	case 71, 73, 75, 77:
		return "granizo o aguanieve"
	case 80, 81:
		return "chubascos pasajeros"
	case 82:
		return "chubascos fuertes"
	case 95:
		return "tormenta eléctrica"
	case 96, 99:
		return "tormenta eléctrica con granizo"
	default:
		return "clima variable"
	}
}
