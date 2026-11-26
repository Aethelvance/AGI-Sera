from __future__ import annotations

from collections import Counter, deque
from dataclasses import dataclass, field
import time


@dataclass
class RawGaze:
    face_detected: bool = False
    looking_at_camera: bool = False
    direction: str = "desconocida"
    confidence: float = 0.0
    yaw: float = 0.0
    pitch: float = 0.0


@dataclass
class RawGarment:
    primary_color: str = ""
    primary_hex: str = ""
    secondary_color: str = ""
    secondary_hex: str = ""
    confidence: float = 0.0


@dataclass
class RawObjectItem:
    label: str
    confidence: float


@dataclass
class TrackedLabel:
    hits: int = 0
    confirmed: bool = False
    last_seen: float = 0.0
    confidence: float = 0.0


class LabelSetStabilizer:
    """Temporal hysteresis filter for discrete labels (held / nearby objects)."""

    def __init__(self, confirm_hits: int = 2, hold_seconds: float = 1.25) -> None:
        self._confirm_hits = confirm_hits
        self._hold_seconds = hold_seconds
        self._items: dict[str, TrackedLabel] = {}

    def update(self, detections: list[RawObjectItem], now: float) -> list[dict[str, object]]:
        seen_now: dict[str, float] = {}
        for item in detections:
            prev = seen_now.get(item.label, 0.0)
            if item.confidence > prev:
                seen_now[item.label] = item.confidence

        for label, conf in seen_now.items():
            entry = self._items.get(label)
            if entry is None:
                entry = TrackedLabel(
                    hits=1,
                    confirmed=self._confirm_hits <= 1,
                    last_seen=now,
                    confidence=conf,
                )
                self._items[label] = entry
            else:
                entry.hits = min(entry.hits + 1, 10)
                entry.last_seen = now
                entry.confidence = entry.confidence * 0.55 + conf * 0.45
                if entry.hits >= self._confirm_hits:
                    entry.confirmed = True

        expired: list[str] = []
        for label, entry in self._items.items():
            if label not in seen_now:
                if now - entry.last_seen > self._hold_seconds:
                    expired.append(label)
                elif not entry.confirmed and now - entry.last_seen > 0.45:
                    expired.append(label)

        for label in expired:
            del self._items[label]

        active = [
            {"label": label, "confidence": round(entry.confidence, 2)}
            for label, entry in self._items.items()
            if entry.confirmed
        ]
        active.sort(key=lambda x: (-float(x["confidence"]), str(x["label"])))
        return active


@dataclass
class PerceptionStabilizer:
    """Combines multi-rate raw detections into flicker-free perceptual state."""

    _person_last_seen: float = 0.0
    _person_hits: int = 0
    _gaze_history: deque[RawGaze] = field(default_factory=lambda: deque(maxlen=6))
    _gender_history: deque[tuple[str, float]] = field(default_factory=lambda: deque(maxlen=5))
    _gender_last_seen: float = 0.0
    _garment_color_hist: deque[tuple[str, str]] = field(default_factory=lambda: deque(maxlen=5))
    _garment_sec_hist: deque[tuple[str, str]] = field(default_factory=lambda: deque(maxlen=5))
    _garment_last_seen: float = 0.0
    _hat_hits: int = 0
    _hat_last_seen: float = 0.0
    _hat_color_hist: deque[tuple[str, str]] = field(default_factory=lambda: deque(maxlen=4))
    _glasses_hits: int = 0
    _glasses_last_seen: float = 0.0
    _glasses_conf: float = 0.0
    _holding_left: LabelSetStabilizer = field(
        default_factory=lambda: LabelSetStabilizer(confirm_hits=2, hold_seconds=1.35)
    )
    _holding_right: LabelSetStabilizer = field(
        default_factory=lambda: LabelSetStabilizer(confirm_hits=2, hold_seconds=1.35)
    )
    _nearby: LabelSetStabilizer = field(
        default_factory=lambda: LabelSetStabilizer(confirm_hits=2, hold_seconds=1.5)
    )

    _cached_holding_left: list[dict[str, object]] = field(default_factory=list)
    _cached_holding_right: list[dict[str, object]] = field(default_factory=list)
    _cached_nearby: list[dict[str, object]] = field(default_factory=list)

    def push_gaze(self, gaze: RawGaze, person_visible: bool, now: float | None = None) -> None:
        ts = now if now is not None else time.monotonic()
        if person_visible or gaze.face_detected:
            self._person_hits = min(self._person_hits + 1, 10)
            self._person_last_seen = ts
        elif ts - self._person_last_seen > 0.9:
            self._person_hits = 0

        if gaze.face_detected:
            self._gaze_history.append(gaze)
        elif ts - self._person_last_seen > 0.7:
            self._gaze_history.clear()

    def push_gender(self, label: str, confidence: float, now: float | None = None) -> None:
        ts = now if now is not None else time.monotonic()
        if label in ("hombre", "mujer") and confidence >= 0.55:
            self._gender_last_seen = ts
            self._gender_history.append((label, confidence))
        elif ts - self._gender_last_seen > 6.0:
            self._gender_history.clear()

    def push_garment(self, garment: RawGarment | None, now: float | None = None) -> None:
        ts = now if now is not None else time.monotonic()
        if garment and garment.primary_color:
            self._garment_last_seen = ts
            self._garment_color_hist.append((garment.primary_color, garment.primary_hex))
            self._garment_sec_hist.append((garment.secondary_color, garment.secondary_hex))
        elif ts - self._garment_last_seen > 3.5:
            self._garment_color_hist.clear()
            self._garment_sec_hist.clear()

    def push_hat(self, detected: bool, color: str, hex_code: str, now: float | None = None) -> None:
        ts = now if now is not None else time.monotonic()
        if detected:
            self._hat_hits = min(self._hat_hits + 1, 10)
            self._hat_last_seen = ts
            if color:
                self._hat_color_hist.append((color, hex_code or "#888888"))
        elif ts - self._hat_last_seen > 2.2:
            self._hat_hits = 0
            self._hat_color_hist.clear()

    def push_glasses(self, detected: bool, confidence: float, now: float | None = None) -> None:
        ts = now if now is not None else time.monotonic()
        if detected:
            self._glasses_hits = min(self._glasses_hits + 1, 10)
            self._glasses_last_seen = ts
            self._glasses_conf = (
                confidence
                if self._glasses_conf == 0.0
                else (self._glasses_conf * 0.55 + confidence * 0.45)
            )
        elif ts - self._glasses_last_seen > 1.8:
            self._glasses_hits = 0
            self._glasses_conf = 0.0

    def push_objects(
        self,
        holding_left: list[RawObjectItem],
        holding_right: list[RawObjectItem],
        nearby: list[RawObjectItem],
        now: float | None = None,
    ) -> None:
        ts = now if now is not None else time.monotonic()
        self._cached_holding_left = self._holding_left.update(holding_left, ts)
        self._cached_holding_right = self._holding_right.update(holding_right, ts)
        self._cached_nearby = self._nearby.update(nearby, ts)

    def snapshot(self, now: float | None = None) -> dict[str, object]:
        ts = now if now is not None else time.monotonic()
        person_present = self._person_hits >= 2 and (ts - self._person_last_seen) <= 1.0

        # Stabilized gaze
        looking = False
        direction = "ausente"
        gaze_conf = 0.0
        yaw = 0.0
        pitch = 0.0
        if person_present and self._gaze_history:
            look_votes = sum(1 for g in self._gaze_history if g.looking_at_camera)
            looking = look_votes >= (len(self._gaze_history) / 2.0)
            dirs = Counter(g.direction for g in self._gaze_history)
            direction = "frente" if looking else dirs.most_common(1)[0][0]
            gaze_conf = sum(g.confidence for g in self._gaze_history) / len(self._gaze_history)
            yaw = sum(g.yaw for g in self._gaze_history) / len(self._gaze_history)
            pitch = sum(g.pitch for g in self._gaze_history) / len(self._gaze_history)

        # Stabilized facial gender estimation with uncertainty guard
        gender_label = "indeterminado"
        gender_conf = 0.0
        if person_present and self._gender_history and (ts - self._gender_last_seen) <= 8.0:
            scores: dict[str, list[float]] = {"hombre": [], "mujer": []}
            for lbl, conf in self._gender_history:
                if lbl in scores:
                    scores[lbl].append(conf)
            male_sum = sum(scores["hombre"])
            female_sum = sum(scores["mujer"])
            if male_sum >= female_sum and scores["hombre"]:
                avg_conf = male_sum / len(scores["hombre"])
                gender_conf = avg_conf
                gender_label = "hombre" if avg_conf >= 0.65 else "indeterminado"
            elif scores["mujer"]:
                avg_conf = female_sum / len(scores["mujer"])
                gender_conf = avg_conf
                gender_label = "mujer" if avg_conf >= 0.65 else "indeterminado"

        # Stabilized upper garment color (always reported cleanly as Prenda superior + color)
        garment_obj: dict[str, object] | None = None
        if person_present and self._garment_color_hist and (ts - self._garment_last_seen) <= 4.0:
            color_counts = Counter(c[0] for c in self._garment_color_hist)
            primary_name = color_counts.most_common(1)[0][0]
            primary_hex = next(
                (h for n, h in reversed(self._garment_color_hist) if n == primary_name),
                "#888888",
            )

            sec_names = [c[0] for c in self._garment_sec_hist if c[0]]
            secondary_name = ""
            secondary_hex = ""
            if len(sec_names) >= 2:
                top_sec, top_count = Counter(sec_names).most_common(1)[0]
                if top_count >= 2 and top_sec != primary_name:
                    secondary_name = top_sec
                    secondary_hex = next(
                        (h for n, h in reversed(self._garment_sec_hist) if n == top_sec),
                        "",
                    )

            garment_obj = {
                "primaryColor": primary_name,
                "primaryHex": primary_hex,
                "secondaryColor": secondary_name or None,
                "secondaryHex": secondary_hex or None,
            }

        wearing_glasses = (
            person_present
            and self._glasses_hits >= 2
            and (ts - self._glasses_last_seen) <= 1.8
        )

        hat_obj: dict[str, object] | None = None
        if person_present and self._hat_hits >= 1 and (ts - self._hat_last_seen) <= 2.4:
            hat_color = ""
            hat_hex = ""
            if self._hat_color_hist:
                hat_color = Counter(c[0] for c in self._hat_color_hist).most_common(1)[0][0]
                hat_hex = next(
                    (h for n, h in reversed(self._hat_color_hist) if n == hat_color),
                    "#888888",
                )
            hat_obj = {
                "present": True,
                "color": hat_color or None,
                "hex": hat_hex or None,
            }

        held_labels = {
            str(x["label"]) for x in (self._cached_holding_left + self._cached_holding_right)
        }
        filtered_nearby = [
            item for item in self._cached_nearby if str(item["label"]) not in held_labels
        ][:6]

        return {
            "personPresent": person_present,
            "gaze": {
                "lookingAtCamera": looking,
                "direction": direction,
                "confidence": round(gaze_conf, 2),
                "yaw": round(yaw, 1),
                "pitch": round(pitch, 1),
            },
            "gender": {
                "label": gender_label,
                "confidence": round(gender_conf, 2),
            },
            "upperGarment": garment_obj,
            "hat": hat_obj,
            "wearingGlasses": wearing_glasses,
            "glassesConfidence": round(self._glasses_conf, 2) if wearing_glasses else 0.0,
            "holding": {
                "left": self._cached_holding_left if person_present else [],
                "right": self._cached_holding_right if person_present else [],
            },
            "nearbyObjects": filtered_nearby if person_present else [],
        }
