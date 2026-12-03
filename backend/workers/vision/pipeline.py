from __future__ import annotations

import threading
import time

import cv2
import numpy as np

from detectors import (
    ClothesSegResult,
    ClothesSegmenter,
    GenderClassifier,
    MediaPipeFrameResult,
    MediaPipeTracker,
    OpenVocabObjectDetector,
)
from stabilizer import PerceptionStabilizer


class VisionPipeline:
    """
    Browser-fed local perception pipeline (does NOT open /dev/video*, leaving the webcam
    free for the browser's getUserMedia permission flow):
    - MediaPipe Face (iris + 3D head pose) + Hands on every submitted frame
    - YOLOE-11s-seg (curated everyday objects + eyewear) on every submitted frame
    - SegFormer-b2-clothes (~1 Hz) for pixel-accurate upper-garment CIELAB color
    - GenderClassifier (~0.7 Hz) on frontal face crops
    """

    def __init__(self) -> None:
        self._state_lock = threading.Lock()
        self._infer_lock = threading.Lock()

        self._models_ready = False
        self._model_error = ""
        self._detector_backend = "loading"

        self._stabilizer = PerceptionStabilizer()
        self._mp_tracker: MediaPipeTracker | None = None
        self._obj_detector: OpenVocabObjectDetector | None = None
        self._clothes_seg: ClothesSegmenter | None = None
        self._gender_clf: GenderClassifier | None = None

        self._last_seg_ts = 0.0
        self._last_gender_ts = 0.0
        self._last_seg_res = ClothesSegResult()
        self._last_frame_ts = 0.0
        self._fps_ema = 0.0

        self._latest_state: dict[str, object] = self._idle_state("loading")
        self._loader_thread: threading.Thread | None = None

    def _idle_state(self, status: str) -> dict[str, object]:
        return {
            "status": status,
            "cameraLive": False,
            "frameAgeMs": -1,
            "modelsReady": self._models_ready,
            "detectorBackend": self._detector_backend,
            "fps": 0.0,
            "personPresent": False,
            "gaze": {
                "lookingAtCamera": False,
                "direction": "ausente",
                "confidence": 0.0,
                "yaw": 0.0,
                "pitch": 0.0,
            },
            "gender": {
                "label": "indeterminado",
                "confidence": 0.0,
            },
            "upperGarment": None,
            "hat": None,
            "wearingGlasses": False,
            "glassesConfidence": 0.0,
            "holding": {"left": [], "right": []},
            "nearbyObjects": [],
            "overlay": {
                "faceBox": None,
                "gazeLine": None,
                "hands": [],
                "boxes": [],
            },
        }

    def start(self) -> None:
        self._loader_thread = threading.Thread(
            target=self._load_models, name="vision-model-loader", daemon=True
        )
        self._loader_thread.start()

    def stop(self) -> None:
        with self._infer_lock:
            if self._mp_tracker:
                self._mp_tracker.close()
                self._mp_tracker = None

    def _load_models(self) -> None:
        try:
            print("[vision-worker] loading MediaPipe Face + Hand Landmarker...")
            self._mp_tracker = MediaPipeTracker()
            print("[vision-worker] loading YOLOE-26l-seg (curated English object prompts)...")
            self._obj_detector = OpenVocabObjectDetector()
            self._detector_backend = self._obj_detector.backend_name
            print(f"[vision-worker] detector ready: {self._detector_backend}")
            print("[vision-worker] loading SegFormer-b2-clothes...")
            self._clothes_seg = ClothesSegmenter()
            print("[vision-worker] loading GenderClassifier...")
            self._gender_clf = GenderClassifier()
            print("[vision-worker] all vision models loaded cleanly (browser camera mode)!")
            with self._state_lock:
                self._models_ready = True
                self._model_error = ""
                self._latest_state = self._idle_state("ready")
        except Exception as exc:
            print(f"[vision-worker] ERROR loading models: {exc}")
            with self._state_lock:
                self._model_error = str(exc)

    def get_health(self) -> dict[str, object]:
        with self._state_lock:
            return {
                "status": "ok" if self._models_ready else "loading",
                "modelsReady": self._models_ready,
                "modelError": self._model_error or None,
                "detectorBackend": self._detector_backend,
                "fps": round(self._fps_ema, 1),
            }

    def get_state(self) -> dict[str, object]:
        with self._state_lock:
            state = dict(self._latest_state)
            last_ts = self._last_frame_ts
        if last_ts <= 0.0:
            state["cameraLive"] = False
            state["frameAgeMs"] = -1
        else:
            age_ms = int((time.monotonic() - last_ts) * 1000)
            state["frameAgeMs"] = age_ms
            state["cameraLive"] = age_ms <= 3500
        return state

    def reset(self) -> dict[str, object]:
        with self._infer_lock:
            self._stabilizer = PerceptionStabilizer()
            self._last_seg_res = ClothesSegResult()
            self._last_seg_ts = 0.0
            self._last_gender_ts = 0.0
            with self._state_lock:
                self._last_frame_ts = 0.0
                self._fps_ema = 0.0
                fresh = self._idle_state("ready" if self._models_ready else "loading")
                self._latest_state = fresh
            return fresh

    def analyze_jpeg(self, jpeg_bytes: bytes) -> dict[str, object]:
        with self._state_lock:
            ready = self._models_ready
        if not ready:
            return self.get_state()

        # Latest-frame-only backpressure: if a frame is already running on GPU, drop stale concurrent frames
        # without burning CPU on JPEG decode or queuing threads behind _infer_lock.
        if not self._infer_lock.acquire(blocking=False):
            return self.get_state()

        try:
            arr = np.frombuffer(jpeg_bytes, dtype=np.uint8)
            frame_bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if frame_bgr is None or frame_bgr.size == 0:
                return self.get_state()

            h, w = frame_bgr.shape[:2]
            frame_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)

            now = time.monotonic()
            with self._state_lock:
                if self._last_frame_ts > 0.0:
                    dt = max(1e-3, now - self._last_frame_ts)
                    inst_fps = min(60.0, 1.0 / dt)
                    self._fps_ema = (
                        inst_fps if self._fps_ema == 0.0 else (self._fps_ema * 0.75 + inst_fps * 0.25)
                    )
                self._last_frame_ts = now

            mp_res = self._mp_tracker.process(frame_rgb) if self._mp_tracker else MediaPipeFrameResult()
            person_visible = mp_res.face_box is not None or len(mp_res.hands) > 0
            self._stabilizer.push_gaze(mp_res.gaze, person_visible, now)

            # YOLOE-11s-seg (curated common objects + eyewear + hat box) on every incoming frame
            obj_res = self._obj_detector.detect(frame_bgr, mp_res) if self._obj_detector else None

            # SegFormer-b2-clothes (~1 Hz) for pixel-accurate upper garment & hat color
            if self._clothes_seg and person_visible and (now - self._last_seg_ts) >= 0.9:
                self._last_seg_ts = now
                self._last_seg_res = self._clothes_seg.segment(
                    frame_bgr,
                    frame_rgb,
                    eye_band_box=mp_res.eye_band_box,
                    hat_box=obj_res.hat_box if obj_res else None,
                )
                self._stabilizer.push_garment(self._last_seg_res.garment, now)
                self._stabilizer.push_hat(
                    self._last_seg_res.hat_detected,
                    self._last_seg_res.hat_color,
                    self._last_seg_res.hat_hex,
                    now,
                )
            elif not person_visible:
                self._stabilizer.push_garment(None, now)
                self._stabilizer.push_hat(False, "", "", now)
                self._last_seg_res = ClothesSegResult()

            # Facial gender classifier (~0.7 Hz) on reasonably frontal face crops
            if (
                self._gender_clf
                and mp_res.face_box is not None
                and abs(mp_res.gaze.yaw) <= 28.0
                and (now - self._last_gender_ts) >= 1.35
            ):
                self._last_gender_ts = now
                g_label, g_conf = self._gender_clf.predict(frame_rgb, mp_res.face_box)
                self._stabilizer.push_gender(g_label, g_conf, now)

            if obj_res is not None:
                glasses_now = obj_res.glasses_detected or self._last_seg_res.glasses_detected
                glasses_conf = max(
                    obj_res.glasses_confidence,
                    self._last_seg_res.glasses_confidence if self._last_seg_res.glasses_detected else 0.0,
                )
                self._stabilizer.push_glasses(glasses_now, glasses_conf, now)
                self._stabilizer.push_objects(
                    holding_left=obj_res.holding_left,
                    holding_right=obj_res.holding_right,
                    nearby=obj_res.nearby,
                    now=now,
                )

            snap = self._stabilizer.snapshot(now)

            gaze_line = None
            if mp_res.nose_point and mp_res.gaze_point:
                gaze_line = {
                    "x1": round(max(0.0, min(1.0, mp_res.nose_point[0] / float(max(1, w)))), 4),
                    "y1": round(max(0.0, min(1.0, mp_res.nose_point[1] / float(max(1, h)))), 4),
                    "x2": round(max(0.0, min(1.0, mp_res.gaze_point[0] / float(max(1, w)))), 4),
                    "y2": round(max(0.0, min(1.0, mp_res.gaze_point[1] / float(max(1, h)))), 4),
                }

            overlay = {
                "faceBox": mp_res.face_box.normalized(w, h) if mp_res.face_box else None,
                "gazeLine": gaze_line,
                "hands": [
                    {
                        "side": hand.side,
                        **hand.box.normalized(w, h),
                    }
                    for hand in mp_res.hands
                ],
                "boxes": [
                    {
                        "label": item.label,
                        "category": item.category,
                        "confidence": round(item.confidence, 2),
                        **item.box.normalized(w, h),
                    }
                    for item in (obj_res.boxes if obj_res else [])
                ],
            }

            state = {
                "status": "active",
                "cameraLive": True,
                "frameAgeMs": 0,
                "modelsReady": True,
                "detectorBackend": self._detector_backend,
                "fps": round(self._fps_ema, 1),
                **snap,
                "overlay": overlay,
            }
            with self._state_lock:
                self._latest_state = state
            return state
        finally:
            self._infer_lock.release()
