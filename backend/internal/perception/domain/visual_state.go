package domain

import "context"

type GazeState struct {
	LookingAtCamera bool    `json:"lookingAtCamera"`
	Direction       string  `json:"direction"`
	Confidence      float64 `json:"confidence"`
	Yaw             float64 `json:"yaw"`
	Pitch           float64 `json:"pitch"`
}

type GarmentState struct {
	PrimaryColor   string `json:"primaryColor"`
	PrimaryHex     string `json:"primaryHex"`
	SecondaryColor string `json:"secondaryColor,omitempty"`
	SecondaryHex   string `json:"secondaryHex,omitempty"`
}

type HatState struct {
	Present bool   `json:"present"`
	Color   string `json:"color,omitempty"`
	Hex     string `json:"hex,omitempty"`
}

type GenderState struct {
	Label      string  `json:"label"`
	Confidence float64 `json:"confidence"`
}

type DetectedItem struct {
	Label      string  `json:"label"`
	Confidence float64 `json:"confidence"`
}

type HoldingState struct {
	Left  []DetectedItem `json:"left"`
	Right []DetectedItem `json:"right"`
}

type NormalizedBox struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

type GazeLineOverlay struct {
	X1 float64 `json:"x1"`
	Y1 float64 `json:"y1"`
	X2 float64 `json:"x2"`
	Y2 float64 `json:"y2"`
}

type HandOverlay struct {
	Side string  `json:"side"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"w"`
	H    float64 `json:"h"`
}

type DetectionBoxOverlay struct {
	Label      string  `json:"label"`
	Category   string  `json:"category"`
	Confidence float64 `json:"confidence"`
	X          float64 `json:"x"`
	Y          float64 `json:"y"`
	W          float64 `json:"w"`
	H          float64 `json:"h"`
}

type OverlayData struct {
	FaceBox  *NormalizedBox        `json:"faceBox"`
	GazeLine *GazeLineOverlay      `json:"gazeLine"`
	Hands    []HandOverlay         `json:"hands"`
	Boxes    []DetectionBoxOverlay `json:"boxes"`
}

type VisualPerceptionState struct {
	Status            string         `json:"status"`
	CameraLive        bool           `json:"cameraLive"`
	FrameAgeMs        int64          `json:"frameAgeMs"`
	ModelsReady       bool           `json:"modelsReady"`
	DetectorBackend   string         `json:"detectorBackend"`
	FPS               float64        `json:"fps"`
	PersonPresent     bool           `json:"personPresent"`
	Gaze              GazeState      `json:"gaze"`
	Gender            GenderState    `json:"gender"`
	UpperGarment      *GarmentState  `json:"upperGarment"`
	Hat               *HatState      `json:"hat"`
	WearingGlasses    bool           `json:"wearingGlasses"`
	GlassesConfidence float64        `json:"glassesConfidence"`
	Holding           HoldingState   `json:"holding"`
	NearbyObjects     []DetectedItem `json:"nearbyObjects"`
	Overlay           OverlayData    `json:"overlay"`
}

type VisionHealth struct {
	Status          string  `json:"status"`
	ModelsReady     bool    `json:"modelsReady"`
	ModelError      string  `json:"modelError,omitempty"`
	DetectorBackend string  `json:"detectorBackend"`
	FPS             float64 `json:"fps"`
}

// VisionGatewayPort is the outbound contract connecting the perception domain
// to the local real-time vision inference runtime.
type VisionGatewayPort interface {
	HealthCheck(ctx context.Context) (VisionHealth, error)
	CurrentState(ctx context.Context) (VisualPerceptionState, error)
	AnalyzeFrame(ctx context.Context, jpegBytes []byte) (VisualPerceptionState, error)
	Reset(ctx context.Context) (VisualPerceptionState, error)
}
