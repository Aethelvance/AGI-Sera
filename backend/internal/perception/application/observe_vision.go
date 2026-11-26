package application

import (
	"context"
	"errors"

	"agi-sera/backend/internal/perception/domain"
)

type ObserveVisionUseCase struct {
	gateway domain.VisionGatewayPort
}

func NewObserveVisionUseCase(gateway domain.VisionGatewayPort) *ObserveVisionUseCase {
	return &ObserveVisionUseCase{gateway: gateway}
}

func (uc *ObserveVisionUseCase) Health(ctx context.Context) (domain.VisionHealth, error) {
	return uc.gateway.HealthCheck(ctx)
}

func (uc *ObserveVisionUseCase) Snapshot(ctx context.Context) (domain.VisualPerceptionState, error) {
	return uc.gateway.CurrentState(ctx)
}

func (uc *ObserveVisionUseCase) AnalyzeFrame(
	ctx context.Context,
	jpegBytes []byte,
) (domain.VisualPerceptionState, error) {
	if len(jpegBytes) == 0 {
		return domain.VisualPerceptionState{}, errors.New("empty frame payload")
	}
	return uc.gateway.AnalyzeFrame(ctx, jpegBytes)
}

func (uc *ObserveVisionUseCase) Reset(ctx context.Context) (domain.VisualPerceptionState, error) {
	return uc.gateway.Reset(ctx)
}
