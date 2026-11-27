package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"agi-sera/backend/internal/perception/domain"
)

func drainAndClose(body io.ReadCloser) {
	if body == nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(body, 8192))
	_ = body.Close()
}

type HTTPClient struct {
	baseURL string
	client  *http.Client
}

func NewHTTPClient(baseURL string) *HTTPClient {
	return &HTTPClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		client:  &http.Client{Timeout: 5 * time.Second},
	}
}

func (c *HTTPClient) HealthCheck(ctx context.Context) (domain.VisionHealth, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/health", nil)
	if err != nil {
		return domain.VisionHealth{}, err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return domain.VisionHealth{}, err
	}
	defer drainAndClose(resp.Body)
	if resp.StatusCode >= 300 {
		return domain.VisionHealth{}, fmt.Errorf("vision worker health returned HTTP %d", resp.StatusCode)
	}
	var health domain.VisionHealth
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		return domain.VisionHealth{}, err
	}
	return health, nil
}

func (c *HTTPClient) CurrentState(ctx context.Context) (domain.VisualPerceptionState, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/state", nil)
	if err != nil {
		return domain.VisualPerceptionState{}, err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return domain.VisualPerceptionState{}, err
	}
	defer drainAndClose(resp.Body)
	if resp.StatusCode >= 300 {
		return domain.VisualPerceptionState{}, fmt.Errorf("vision worker state returned HTTP %d", resp.StatusCode)
	}
	var state domain.VisualPerceptionState
	if err := json.NewDecoder(resp.Body).Decode(&state); err != nil {
		return domain.VisualPerceptionState{}, err
	}
	return state, nil
}

func (c *HTTPClient) AnalyzeFrame(
	ctx context.Context,
	jpegBytes []byte,
) (domain.VisualPerceptionState, error) {
	req, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		c.baseURL+"/analyze",
		bytes.NewReader(jpegBytes),
	)
	if err != nil {
		return domain.VisualPerceptionState{}, err
	}
	req.Header.Set("Content-Type", "image/jpeg")

	resp, err := c.client.Do(req)
	if err != nil {
		return domain.VisualPerceptionState{}, err
	}
	defer drainAndClose(resp.Body)
	if resp.StatusCode >= 300 {
		return domain.VisualPerceptionState{}, fmt.Errorf("vision worker analyze returned HTTP %d", resp.StatusCode)
	}
	var state domain.VisualPerceptionState
	if err := json.NewDecoder(resp.Body).Decode(&state); err != nil {
		return domain.VisualPerceptionState{}, err
	}
	return state, nil
}

func (c *HTTPClient) Reset(ctx context.Context) (domain.VisualPerceptionState, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/reset", nil)
	if err != nil {
		return domain.VisualPerceptionState{}, err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return domain.VisualPerceptionState{}, err
	}
	defer drainAndClose(resp.Body)
	if resp.StatusCode >= 300 {
		return domain.VisualPerceptionState{}, fmt.Errorf("vision worker reset returned HTTP %d", resp.StatusCode)
	}
	var state domain.VisualPerceptionState
	if err := json.NewDecoder(resp.Body).Decode(&state); err != nil {
		return domain.VisualPerceptionState{}, err
	}
	return state, nil
}
