from __future__ import annotations

from dataclasses import dataclass
import cv2
import numpy as np


@dataclass(frozen=True)
class ColorSample:
    name: str
    hex_code: str
    share: float


@dataclass(frozen=True)
class GarmentColorResult:
    primary: ColorSample
    secondary: ColorSample | None


# Curated perceptual anchors in standard CIE L*a*b* space (L: 0..100, a/b: -128..127)
# Tuned for indoor webcam white-balance conditions.
_LAB_COLOR_ANCHORS: tuple[tuple[str, tuple[float, float, float]], ...] = (
    ("negro", (14.0, 0.0, 0.0)),
    ("gris oscuro", (34.0, 0.0, 0.0)),
    ("gris", (58.0, 0.0, 0.0)),
    ("gris claro", (78.0, 0.0, 0.0)),
    ("blanco", (93.0, 0.0, 0.0)),
    ("beige", (78.0, 4.0, 18.0)),
    ("crema", (88.0, 2.0, 14.0)),
    ("marrón", (36.0, 16.0, 24.0)),
    ("marrón claro", (56.0, 14.0, 26.0)),
    ("rojo", (48.0, 62.0, 42.0)),
    ("vino", (26.0, 40.0, 14.0)),
    ("rosado", (72.0, 34.0, 4.0)),
    ("fucsia", (54.0, 68.0, -18.0)),
    ("naranja", (64.0, 44.0, 56.0)),
    ("amarillo", (84.0, 4.0, 74.0)),
    ("mostaza", (66.0, 10.0, 58.0)),
    ("verde", (52.0, -44.0, 32.0)),
    ("verde oscuro", (28.0, -28.0, 18.0)),
    ("verde oliva", (46.0, -14.0, 32.0)),
    ("turquesa", (64.0, -34.0, -14.0)),
    ("celeste", (72.0, -14.0, -28.0)),
    ("azul", (42.0, 8.0, -52.0)),
    ("azul marino", (20.0, 6.0, -28.0)),
    ("morado", (36.0, 38.0, -40.0)),
    ("lila", (68.0, 22.0, -26.0)),
)


def _opencv_lab_to_cie(lab_cv: np.ndarray) -> np.ndarray:
    """Convert OpenCV uint8/float LAB [0..255] to standard CIE L*a*b*."""
    out = np.empty_like(lab_cv, dtype=np.float32)
    out[..., 0] = lab_cv[..., 0] * (100.0 / 255.0)
    out[..., 1] = lab_cv[..., 1] - 128.0
    out[..., 2] = lab_cv[..., 2] - 128.0
    return out


def _cie_lab_to_hex(l_val: float, a_val: float, b_val: float) -> str:
    cv_lab = np.array(
        [
            [
                [
                    np.clip(l_val * 2.55, 0, 255),
                    np.clip(a_val + 128.0, 0, 255),
                    np.clip(b_val + 128.0, 0, 255),
                ]
            ]
        ],
        dtype=np.uint8,
    )
    bgr = cv2.cvtColor(cv_lab, cv2.COLOR_LAB2BGR)[0, 0]
    return f"#{int(bgr[2]):02x}{int(bgr[1]):02x}{int(bgr[0]):02x}"


def _name_cie_lab(l_val: float, a_val: float, b_val: float) -> str:
    chroma = float(np.hypot(a_val, b_val))

    # Neutral / low-chroma guard prevents indoor warm bulbs from turning black/gray into brown/blue
    if l_val < 20.0 and chroma < 14.0:
        return "negro"
    if chroma < 9.5:
        if l_val < 24.0:
            return "negro"
        if l_val < 44.0:
            return "gris oscuro"
        if l_val < 70.0:
            return "gris"
        if l_val < 86.0:
            return "gris claro"
        return "blanco"

    best_name = "gris"
    best_dist = float("inf")
    for name, (al, aa, ab) in _LAB_COLOR_ANCHORS:
        # Weight chroma slightly higher than lightness to resist shadows/exposure changes
        dl = (l_val - al) * 0.78
        da = a_val - aa
        db = b_val - ab
        dist = dl * dl + da * da + db * db
        if dist < best_dist:
            best_dist = dist
            best_name = name
    return best_name


def _kmeans_lab(points: np.ndarray, k: int = 2, iters: int = 8) -> tuple[np.ndarray, np.ndarray]:
    """Fast deterministic K-Means on CIE L*a*b* samples with zero sklearn dependency."""
    n = points.shape[0]
    if n < k * 8:
        center = points.mean(axis=0, keepdims=True)
        return center, np.array([1.0], dtype=np.float32)

    # Deterministic spread initialization by lightness quantiles
    order = np.argsort(points[:, 0])
    indices = [order[int((i + 0.5) * n / k)] for i in range(k)]
    centers = points[indices].copy()

    labels = np.zeros(n, dtype=np.int32)
    for _ in range(iters):
        dists = np.sum((points[:, None, :] - centers[None, :, :]) ** 2, axis=2)
        labels = np.argmin(dists, axis=1)
        for c in range(k):
            cluster_pts = points[labels == c]
            if cluster_pts.shape[0] > 0:
                centers[c] = cluster_pts.mean(axis=0)

    counts = np.bincount(labels, minlength=k).astype(np.float32)
    shares = counts / max(1.0, float(counts.sum()))
    sort_idx = np.argsort(-shares)
    return centers[sort_idx], shares[sort_idx]


def analyze_garment_color(frame_bgr: np.ndarray, mask_bool: np.ndarray) -> GarmentColorResult | None:
    """
    Extracts perceptual primary (and optional secondary) garment colors in CIELAB
    from a pixel-accurate clothing segmentation mask.
    """
    if mask_bool is None or int(mask_bool.sum()) < 220:
        return None

    mask_u8 = (mask_bool.astype(np.uint8)) * 255
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    eroded = cv2.erode(mask_u8, kernel, iterations=1)
    if int(np.count_nonzero(eroded)) >= 180:
        mask_u8 = eroded

    ys, xs = np.nonzero(mask_u8)
    total = ys.shape[0]
    if total < 120:
        return None

    # Uniformly subsample up to 1600 pixels for fast, stable K-Means
    step = max(1, total // 1600)
    sampled_bgr = frame_bgr[ys[::step], xs[::step]]

    # Subtle gray-world-bounded white balance using whole-frame highlight reference
    # (gentle 30% blend avoids distorting intentionally monochrome scenes)
    frame_mean = frame_bgr.mean(axis=(0, 1))
    gray_ref = float(frame_mean.mean())
    if gray_ref > 25.0:
        gains = np.clip(gray_ref / np.maximum(frame_mean, 1.0), 0.85, 1.18)
        gains = 1.0 + (gains - 1.0) * 0.35
        sampled_bgr = np.clip(sampled_bgr.astype(np.float32) * gains, 0, 255).astype(np.uint8)

    lab_cv = cv2.cvtColor(sampled_bgr.reshape(-1, 1, 3), cv2.COLOR_BGR2LAB).reshape(-1, 3)
    lab_cie = _opencv_lab_to_cie(lab_cv.astype(np.float32))

    # Drop blown-out specular highlights unless the garment itself is mostly white
    non_specular = lab_cie[lab_cie[:, 0] < 96.5]
    if non_specular.shape[0] > lab_cie.shape[0] * 0.45:
        lab_cie = non_specular

    centers, shares = _kmeans_lab(lab_cie, k=2, iters=8)
    p_lab = centers[0]
    p_name = _name_cie_lab(float(p_lab[0]), float(p_lab[1]), float(p_lab[2]))
    primary = ColorSample(
        name=p_name,
        hex_code=_cie_lab_to_hex(float(p_lab[0]), float(p_lab[1]), float(p_lab[2])),
        share=round(float(shares[0]), 2),
    )

    secondary: ColorSample | None = None
    if centers.shape[0] > 1 and float(shares[1]) >= 0.28:
        s_lab = centers[1]
        delta_e = float(np.linalg.norm(p_lab - s_lab))
        s_name = _name_cie_lab(float(s_lab[0]), float(s_lab[1]), float(s_lab[2]))
        if delta_e >= 22.0 and s_name != p_name:
            secondary = ColorSample(
                name=s_name,
                hex_code=_cie_lab_to_hex(float(s_lab[0]), float(s_lab[1]), float(s_lab[2])),
                share=round(float(shares[1]), 2),
            )

    return GarmentColorResult(primary=primary, secondary=secondary)
