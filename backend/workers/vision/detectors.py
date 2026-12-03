from __future__ import annotations

from dataclasses import dataclass, field
import math
from pathlib import Path
import urllib.request

import mediapipe as mp
from mediapipe.tasks.python import BaseOptions
from mediapipe.tasks.python.vision import (
    FaceLandmarker,
    FaceLandmarkerOptions,
    HandLandmarker,
    HandLandmarkerOptions,
    RunningMode,
)
import numpy as np
from PIL import Image
import torch
from transformers import (
    AutoImageProcessor,
    AutoModelForImageClassification,
    SegformerForSemanticSegmentation,
)

from color_analyzer import GarmentColorResult, analyze_garment_color
from stabilizer import RawGarment, RawGaze, RawObjectItem
from vocabulary import (
    ALL_CURATED_PROMPTS,
    is_distractor_prompt,
    is_eyewear_prompt,
    map_common_object,
)

MODELS_ROOT = Path(__file__).resolve().parents[2] / "models" / "vision"
MP_MODELS_DIR = MODELS_ROOT / "mediapipe"
YOLO_MODELS_DIR = MODELS_ROOT / "yolo"
HF_CACHE_DIR = MODELS_ROOT / "hf"

FACE_LANDMARKER_URL = (
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/"
    "face_landmarker/float16/1/face_landmarker.task"
)
HAND_LANDMARKER_URL = (
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/"
    "hand_landmarker/float16/1/hand_landmarker.task"
)


def _ensure_file(path: Path, url: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists() or path.stat().st_size < 1024:
        tmp = path.with_suffix(".tmp")
        urllib.request.urlretrieve(url, tmp)
        tmp.replace(path)
    return path


@dataclass
class Box2D:
    x1: float
    y1: float
    x2: float
    y2: float

    @property
    def width(self) -> float:
        return max(1.0, self.x2 - self.x1)

    @property
    def height(self) -> float:
        return max(1.0, self.y2 - self.y1)

    @property
    def area(self) -> float:
        return self.width * self.height

    @property
    def cx(self) -> float:
        return (self.x1 + self.x2) * 0.5

    @property
    def cy(self) -> float:
        return (self.y1 + self.y2) * 0.5

    def expanded(self, pad_x: float, pad_y: float) -> Box2D:
        return Box2D(self.x1 - pad_x, self.y1 - pad_y, self.x2 + pad_x, self.y2 + pad_y)

    def intersects(self, other: Box2D) -> bool:
        return not (
            self.x2 < other.x1 or other.x2 < self.x1 or self.y2 < other.y1 or other.y2 < self.y1
        )

    def normalized(self, w: int, h: int) -> dict[str, float]:
        wf = float(max(1, w))
        hf = float(max(1, h))
        return {
            "x": round(max(0.0, min(1.0, self.x1 / wf)), 4),
            "y": round(max(0.0, min(1.0, self.y1 / hf)), 4),
            "w": round(max(0.0, min(1.0, self.width / wf)), 4),
            "h": round(max(0.0, min(1.0, self.height / hf)), 4),
        }


@dataclass
class HandTrack:
    side: str  # "left" | "right"
    box: Box2D
    palm_x: float
    palm_y: float


@dataclass
class MediaPipeFrameResult:
    gaze: RawGaze = field(default_factory=RawGaze)
    face_box: Box2D | None = None
    eye_band_box: Box2D | None = None
    gaze_point: tuple[float, float] | None = None
    nose_point: tuple[float, float] | None = None
    hands: list[HandTrack] = field(default_factory=list)


@dataclass
class VisualDetectionBox:
    label: str
    category: str  # "glasses" | "holding_left" | "holding_right" | "nearby"
    confidence: float
    box: Box2D


@dataclass
class ObjectScanResult:
    glasses_detected: bool = False
    glasses_confidence: float = 0.0
    hat_box: Box2D | None = None
    holding_left: list[RawObjectItem] = field(default_factory=list)
    holding_right: list[RawObjectItem] = field(default_factory=list)
    nearby: list[RawObjectItem] = field(default_factory=list)
    boxes: list[VisualDetectionBox] = field(default_factory=list)


@dataclass
class ClothesSegResult:
    garment: RawGarment | None = None
    hat_color: str = ""
    hat_hex: str = ""
    hat_detected: bool = False
    upper_mask: np.ndarray | None = None
    glasses_detected: bool = False
    glasses_confidence: float = 0.0
    color_result: GarmentColorResult | None = None


class MediaPipeTracker:
    """CPU-fast MediaPipe Face (with iris + 3D head pose) and Hand tracker."""

    def __init__(self) -> None:
        face_model = _ensure_file(MP_MODELS_DIR / "face_landmarker.task", FACE_LANDMARKER_URL)
        hand_model = _ensure_file(MP_MODELS_DIR / "hand_landmarker.task", HAND_LANDMARKER_URL)

        self._face = FaceLandmarker.create_from_options(
            FaceLandmarkerOptions(
                base_options=BaseOptions(model_asset_path=str(face_model)),
                running_mode=RunningMode.IMAGE,
                num_faces=1,
                min_face_detection_confidence=0.45,
                min_face_presence_confidence=0.45,
                min_tracking_confidence=0.45,
                output_facial_transformation_matrixes=True,
            )
        )
        self._hands = HandLandmarker.create_from_options(
            HandLandmarkerOptions(
                base_options=BaseOptions(model_asset_path=str(hand_model)),
                running_mode=RunningMode.IMAGE,
                num_hands=2,
                min_hand_detection_confidence=0.45,
                min_hand_presence_confidence=0.45,
                min_tracking_confidence=0.45,
            )
        )

    def close(self) -> None:
        self._face.close()
        self._hands.close()

    def process(self, frame_rgb: np.ndarray) -> MediaPipeFrameResult:
        h, w = frame_rgb.shape[:2]
        mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=frame_rgb)
        out = MediaPipeFrameResult()

        face_res = self._face.detect(mp_image)
        if face_res.face_landmarks:
            lms = face_res.face_landmarks[0]
            xs = [lm.x * w for lm in lms]
            ys = [lm.y * h for lm in lms]
            fx1, fx2 = max(0.0, min(xs)), min(float(w), max(xs))
            fy1, fy2 = max(0.0, min(ys)), min(float(h), max(ys))
            face_box = Box2D(fx1, fy1, fx2, fy2)
            out.face_box = face_box

            out.eye_band_box = Box2D(
                fx1 - face_box.width * 0.18,
                fy1 + face_box.height * 0.12,
                fx2 + face_box.width * 0.18,
                fy1 + face_box.height * 0.64,
            )

            yaw_deg = 0.0
            pitch_deg = 0.0
            if face_res.facial_transformation_matrixes:
                mat = np.asarray(face_res.facial_transformation_matrixes[0], dtype=np.float32)
                if mat.shape == (4, 4):
                    fx_v = float(mat[0, 2])
                    fy_v = float(mat[1, 2])
                    fz_v = max(1e-4, abs(float(mat[2, 2])))
                    yaw_deg = math.degrees(math.atan2(fx_v, fz_v))
                    pitch_deg = math.degrees(math.atan2(-fy_v, fz_v))

            iris_h_offset = 0.0
            iris_v_offset = 0.0
            if len(lms) >= 478:
                l_min_x = min(lms[33].x, lms[133].x)
                l_max_x = max(lms[33].x, lms[133].x)
                l_min_y = min(lms[159].y, lms[145].y)
                l_max_y = max(lms[159].y, lms[145].y)
                l_rx = (lms[468].x - l_min_x) / max(1e-4, l_max_x - l_min_x) - 0.5
                l_ry = (lms[468].y - l_min_y) / max(1e-4, l_max_y - l_min_y) - 0.5

                r_min_x = min(lms[362].x, lms[263].x)
                r_max_x = max(lms[362].x, lms[263].x)
                r_min_y = min(lms[386].y, lms[374].y)
                r_max_y = max(lms[386].y, lms[374].y)
                r_rx = (lms[473].x - r_min_x) / max(1e-4, r_max_x - r_min_x) - 0.5
                r_ry = (lms[473].y - r_min_y) / max(1e-4, r_max_y - r_min_y) - 0.5

                iris_h_offset = (l_rx + r_rx) * 0.5
                iris_v_offset = (l_ry + r_ry) * 0.5

            eff_yaw = yaw_deg + iris_h_offset * 38.0
            eff_pitch = pitch_deg + iris_v_offset * 30.0

            looking = abs(eff_yaw) <= 22.0 and abs(eff_pitch) <= 20.0
            if looking:
                direction = "frente"
            elif abs(eff_yaw) >= abs(eff_pitch):
                direction = "derecha" if eff_yaw > 0 else "izquierda"
            else:
                direction = "abajo" if eff_pitch > 0 else "arriba"

            yaw_score = max(0.0, 1.0 - abs(eff_yaw) / 38.0)
            pitch_score = max(0.0, 1.0 - abs(eff_pitch) / 36.0)
            gaze_conf = (
                yaw_score * pitch_score
                if looking
                else min(0.95, max(0.45, abs(eff_yaw) / 45.0 + abs(eff_pitch) / 45.0))
            )

            nose_x = float(lms[1].x * w)
            nose_y = float(lms[1].y * h)
            out.nose_point = (nose_x, nose_y)
            out.gaze_point = (
                nose_x + eff_yaw * 2.2,
                nose_y + eff_pitch * 2.2,
            )
            out.gaze = RawGaze(
                face_detected=True,
                looking_at_camera=looking,
                direction=direction,
                confidence=float(gaze_conf),
                yaw=float(eff_yaw),
                pitch=float(eff_pitch),
            )

        hand_res = self._hands.detect(mp_image)
        if hand_res.hand_landmarks:
            for idx, hlms in enumerate(hand_res.hand_landmarks):
                hxs = [lm.x * w for lm in hlms]
                hys = [lm.y * h for lm in hlms]
                hbox = Box2D(
                    max(0.0, min(hxs)),
                    max(0.0, min(hys)),
                    min(float(w), max(hxs)),
                    min(float(h), max(hys)),
                )
                palm_x = float((hlms[0].x + hlms[9].x) * 0.5 * w)
                palm_y = float((hlms[0].y + hlms[9].y) * 0.5 * h)

                side = "right"
                if hand_res.handedness and idx < len(hand_res.handedness) and hand_res.handedness[idx]:
                    raw_side = hand_res.handedness[idx][0].category_name.lower()
                    side = "left" if "left" in raw_side else "right"

                out.hands.append(HandTrack(side=side, box=hbox, palm_x=palm_x, palm_y=palm_y))

        return out


class OpenVocabObjectDetector:
    """YOLOE-26l-seg (NMS-free open-vocabulary) tuned to curated English object prompts."""

    def __init__(self) -> None:
        YOLO_MODELS_DIR.mkdir(parents=True, exist_ok=True)
        self.device = "cuda:0" if torch.cuda.is_available() else "cpu"
        self.use_half = self.device != "cpu"
        self.backend_name = "yoloe-26l-seg"
        self._model = self._load_model()

    def _load_model(self):
        from ultralytics import YOLOE, YOLOWorld

        candidates = (
            ("yoloe-26l-seg", YOLO_MODELS_DIR / "yoloe-26l-seg.pt"),
            ("yoloe-11s-seg", YOLO_MODELS_DIR / "yoloe-11s-seg.pt"),
        )
        for name, weight_path in candidates:
            try:
                model = YOLOE(str(weight_path))
                model.to(self.device)
                with torch.inference_mode():
                    text_pe = model.get_text_pe(ALL_CURATED_PROMPTS)
                    model.set_classes(ALL_CURATED_PROMPTS, text_pe)
                del text_pe
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
                self.backend_name = f"{name} ({len(ALL_CURATED_PROMPTS)})"
                return model
            except Exception as exc:
                print(f"[vision-worker] {name} unavailable ({exc}); trying next fallback")

        world_path = YOLO_MODELS_DIR / "yolov8s-worldv2.pt"
        model = YOLOWorld(str(world_path))
        model.to(self.device)
        with torch.inference_mode():
            model.set_classes(ALL_CURATED_PROMPTS)
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        self.backend_name = f"yolov8s-worldv2 ({len(ALL_CURATED_PROMPTS)})"
        return model

    def detect(self, frame_bgr: np.ndarray, mp_res: MediaPipeFrameResult) -> ObjectScanResult:
        res = ObjectScanResult()
        h, w = frame_bgr.shape[:2]
        frame_area = float(max(1, h * w))

        with torch.inference_mode():
            preds = self._model.predict(
                frame_bgr,
                conf=0.30,
                iou=0.45,
                imgsz=640,
                half=self.use_half,
                device=self.device,
                retina_masks=False,
                verbose=False,
            )
        if not preds:
            return res

        boxes = preds[0].boxes
        if boxes is None or len(boxes) == 0:
            return res

        xyxy = boxes.xyxy.detach().cpu().numpy()
        confs = boxes.conf.detach().cpu().numpy()
        clss = boxes.cls.detach().cpu().numpy().astype(int)

        for i in range(len(xyxy)):
            cls_idx = int(clss[i])
            if cls_idx < 0 or cls_idx >= len(ALL_CURATED_PROMPTS):
                continue

            prompt = ALL_CURATED_PROMPTS[cls_idx]
            if is_distractor_prompt(prompt):
                continue

            conf = float(confs[i])
            box = Box2D(
                float(xyxy[i][0]),
                float(xyxy[i][1]),
                float(xyxy[i][2]),
                float(xyxy[i][3]),
            )

            # 1. Eyewear -> unified Lentes: Si / No validated against eye band
            if is_eyewear_prompt(prompt):
                if (
                    mp_res.eye_band_box is not None
                    and box.intersects(mp_res.eye_band_box)
                    and box.width <= mp_res.eye_band_box.width * 1.45
                    and conf >= 0.30
                ):
                    res.glasses_detected = True
                    if conf > res.glasses_confidence:
                        res.glasses_confidence = conf
                    res.boxes.append(
                        VisualDetectionBox(
                            label="lentes",
                            category="glasses",
                            confidence=conf,
                            box=box,
                        )
                    )
                continue

            label = map_common_object(prompt)
            if not label:
                continue

            if label in ("gorra", "gorro", "sombrero", "casco") and conf >= 0.36:
                if mp_res.face_box is not None:
                    head_region = Box2D(
                        mp_res.face_box.x1 - mp_res.face_box.width * 0.55,
                        max(0.0, mp_res.face_box.y1 - mp_res.face_box.height * 0.95),
                        mp_res.face_box.x2 + mp_res.face_box.width * 0.55,
                        mp_res.face_box.y1 + mp_res.face_box.height * 0.55,
                    )
                    if box.intersects(head_region):
                        res.hat_box = box
                        res.boxes.append(
                            VisualDetectionBox(
                                label=label,
                                category="glasses",
                                confidence=conf,
                                box=box,
                            )
                        )
                        continue

            if (box.area / frame_area) > 0.42:
                continue

            # 2. Match against MediaPipe hands -> En mano Izq / Der vs Otros objetos
            # Tightened padding (+18%) + overlap/center check prevents background cups behind
            # an empty fist from being falsely reported as held in hand.
            matched_hand: str | None = None
            best_dist = float("inf")
            for hand in mp_res.hands:
                pad_x = hand.box.width * 0.18
                pad_y = hand.box.height * 0.18
                tight_hand = hand.box.expanded(pad_x, pad_y)
                if not tight_hand.intersects(box):
                    continue
                inter_x = max(0.0, min(tight_hand.x2, box.x2) - max(tight_hand.x1, box.x1))
                inter_y = max(0.0, min(tight_hand.y2, box.y2) - max(tight_hand.y1, box.y1))
                inter_area = inter_x * inter_y
                min_area = max(1.0, min(hand.box.area, box.area))
                center_near = (
                    tight_hand.x1 <= box.cx <= tight_hand.x2
                    and tight_hand.y1 <= box.cy <= tight_hand.y2
                )
                if (inter_area / min_area) < 0.18 and not center_near:
                    continue
                dist = math.hypot(hand.palm_x - box.cx, hand.palm_y - box.cy)
                if dist < best_dist:
                    best_dist = dist
                    matched_hand = hand.side

            if matched_hand == "left" and conf >= 0.42:
                res.holding_left.append(RawObjectItem(label=label, confidence=conf))
                res.boxes.append(
                    VisualDetectionBox(
                        label=f"Izq: {label}",
                        category="holding_left",
                        confidence=conf,
                        box=box,
                    )
                )
            elif matched_hand == "right" and conf >= 0.42:
                res.holding_right.append(RawObjectItem(label=label, confidence=conf))
                res.boxes.append(
                    VisualDetectionBox(
                        label=f"Der: {label}",
                        category="holding_right",
                        confidence=conf,
                        box=box,
                    )
                )
            elif conf >= 0.48:
                res.nearby.append(RawObjectItem(label=label, confidence=conf))
                res.boxes.append(
                    VisualDetectionBox(
                        label=label,
                        category="nearby",
                        confidence=conf,
                        box=box,
                    )
                )

        return res


class ClothesSegmenter:
    """SegFormer-b2 Human Parsing (ATR) for pixel-accurate upper-garment & hat color extraction."""

    MODEL_ID = "mattmdjaga/segformer_b2_clothes"
    LABEL_HAT = 1
    LABEL_SUNGLASSES = 3
    LABEL_UPPER_CLOTHES = 4
    LABEL_DRESS = 7

    def __init__(self) -> None:
        HF_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self._processor = AutoImageProcessor.from_pretrained(
            self.MODEL_ID,
            cache_dir=str(HF_CACHE_DIR),
        )
        self._model = SegformerForSemanticSegmentation.from_pretrained(
            self.MODEL_ID,
            cache_dir=str(HF_CACHE_DIR),
        ).to(self.device)
        if self.device.type == "cuda":
            self._model = self._model.half()
        self._model.eval()

    def segment(
        self,
        frame_bgr: np.ndarray,
        frame_rgb: np.ndarray,
        eye_band_box: Box2D | None = None,
        hat_box: Box2D | None = None,
    ) -> ClothesSegResult:
        h, w = frame_bgr.shape[:2]
        inputs = self._processor(images=frame_rgb, return_tensors="pt")
        pixel_values = inputs["pixel_values"].to(self.device)
        if self.device.type == "cuda":
            pixel_values = pixel_values.half()

        with torch.inference_mode():
            outputs = self._model(pixel_values=pixel_values)
            logits = torch.nn.functional.interpolate(
                outputs.logits.float(),
                size=(h, w),
                mode="bilinear",
                align_corners=False,
            )
            seg_map = logits.argmax(dim=1)[0].cpu().numpy().astype(np.uint8)

        upper_mask = (seg_map == self.LABEL_UPPER_CLOTHES) | (seg_map == self.LABEL_DRESS)
        result = ClothesSegResult()

        if int(upper_mask.sum()) >= 300:
            color_res = analyze_garment_color(frame_bgr, upper_mask)
            if color_res is not None:
                # Do not retain full-frame upper_mask on cached ClothesSegResult to avoid holding per-frame arrays.
                result.color_result = color_res
                result.garment = RawGarment(
                    primary_color=color_res.primary.name,
                    primary_hex=color_res.primary.hex_code,
                    secondary_color=color_res.secondary.name if color_res.secondary else "",
                    secondary_hex=color_res.secondary.hex_code if color_res.secondary else "",
                    confidence=0.9,
                )

        # Hat segmentation + CIELAB color (SegFormer ATR LABEL_HAT or YOLOE gorra box fallback)
        hat_mask = seg_map == self.LABEL_HAT
        if int(hat_mask.sum()) >= 220:
            hat_color_res = analyze_garment_color(frame_bgr, hat_mask)
            result.hat_detected = True
            if hat_color_res is not None:
                result.hat_color = hat_color_res.primary.name
                result.hat_hex = hat_color_res.primary.hex_code
        elif hat_box is not None:
            bx1 = max(0, int(hat_box.x1 + hat_box.width * 0.15))
            by1 = max(0, int(hat_box.y1 + hat_box.height * 0.15))
            bx2 = min(w, int(hat_box.x2 - hat_box.width * 0.15))
            by2 = min(h, int(hat_box.y2 - hat_box.height * 0.15))
            if bx2 > bx1 and by2 > by1:
                box_mask = np.zeros((h, w), dtype=bool)
                box_mask[by1:by2, bx1:bx2] = True
                hat_color_res = analyze_garment_color(frame_bgr, box_mask)
                result.hat_detected = True
                if hat_color_res is not None:
                    result.hat_color = hat_color_res.primary.name
                    result.hat_hex = hat_color_res.primary.hex_code

        eyewear_mask = seg_map == self.LABEL_SUNGLASSES
        if eye_band_box is not None:
            x1 = max(0, int(eye_band_box.x1))
            y1 = max(0, int(eye_band_box.y1))
            x2 = min(w, int(eye_band_box.x2))
            y2 = min(h, int(eye_band_box.y2))
            if x2 > x1 and y2 > y1 and int(eyewear_mask[y1:y2, x1:x2].sum()) >= 110:
                result.glasses_detected = True
                result.glasses_confidence = 0.78

        return result


class GenderClassifier:
    """Lightweight ViT facial gender estimator running ~0.7 Hz on MediaPipe frontal face crops."""

    MODEL_ID = "rizvandwiki/gender-classification-2"

    def __init__(self) -> None:
        HF_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self._processor = AutoImageProcessor.from_pretrained(
            self.MODEL_ID,
            cache_dir=str(HF_CACHE_DIR),
        )
        self._model = AutoModelForImageClassification.from_pretrained(
            self.MODEL_ID,
            cache_dir=str(HF_CACHE_DIR),
        ).to(self.device)
        if self.device.type == "cuda":
            self._model = self._model.half()
        self._model.eval()
        self._id2label: dict[int, str] = {
            int(k): str(v).lower() for k, v in self._model.config.id2label.items()
        }

    def predict(self, frame_rgb: np.ndarray, face_box: Box2D) -> tuple[str, float]:
        h, w = frame_rgb.shape[:2]
        pad_x = face_box.width * 0.28
        pad_top = face_box.height * 0.42
        pad_bot = face_box.height * 0.2

        x1 = max(0, int(face_box.x1 - pad_x))
        y1 = max(0, int(face_box.y1 - pad_top))
        x2 = min(w, int(face_box.x2 + pad_x))
        y2 = min(h, int(face_box.y2 + pad_bot))

        if (x2 - x1) < 36 or (y2 - y1) < 36:
            return "indeterminado", 0.0

        crop = Image.fromarray(frame_rgb[y1:y2, x1:x2])
        inputs = self._processor(images=crop, return_tensors="pt")
        pixel_values = inputs["pixel_values"].to(self.device)
        if self.device.type == "cuda":
            pixel_values = pixel_values.half()

        with torch.inference_mode():
            logits = self._model(pixel_values=pixel_values).logits.float()
            probs = torch.softmax(logits, dim=-1)[0].cpu().numpy()

        top_idx = int(np.argmax(probs))
        top_conf = float(probs[top_idx])
        raw_label = self._id2label.get(top_idx, "")
        if "female" in raw_label:
            return "mujer", top_conf
        if "male" in raw_label:
            return "hombre", top_conf
        return "indeterminado", 0.0
