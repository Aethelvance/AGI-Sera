"""On-demand Studio Karaoke Aligner for AGI-Sera.

Pipeline (mirrors SpotifyUltimate studio quality with sequential zero-idle-VRAM execution):
1. Isolate 16 kHz mono vocal stem via HTDemucs (fallback BS-RoFormer) and release separator VRAM immediately.
2. Measure isolated vocal energy vs full mix to reject pure instrumentals before alignment/transcription.
3. If web lyrics exist (LRCLIB / Genius / NetEase / Kugou) and are mostly Latin script, run
   torchaudio MMS-FA phonetic forced alignment (CTC Viterbi) + vocal RMS edge refinement (~20 ms accuracy, 0 hallucinations).
4. Otherwise (non-Latin scripts or missing web lyrics on vocal tracks), run Faster-Whisper strictly on
   the isolated vocal stem with strict confidence & YouTube-hallucination filtering + minimum vocal density gate.
5. Release all GPU memory cleanly on exit (0 MiB idle VRAM).
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import gc
import json
import math
import os

# Configure PyTorch CUDA allocator before any lazy torch import to avoid VRAM fragmentation during separation/alignment.
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

from pathlib import Path
import re
import subprocess
import sys
import tempfile
from typing import Any
import unicodedata

import numpy as np


SAMPLE_RATE = 16000
DEFAULT_SEPARATION_MODEL = os.environ.get("SERA_VOCAL_MODEL", "htdemucs.yaml")
FALLBACK_SEPARATION_MODEL = "model_bs_roformer_ep_317_sdr_12.9755.ckpt"
DEFAULT_WHISPER_MODEL = os.environ.get("SERA_ALIGNER_WHISPER_MODEL", "large-v3-turbo")
DEFAULT_WHISPER_COMPUTE = os.environ.get("SERA_ALIGNER_WHISPER_COMPUTE", "int8")
STT_MODELS_CACHE_DIR = Path(__file__).resolve().parents[2] / "models" / "stt"
DEFAULT_MODEL_CACHE_DIR = Path(
    os.environ.get(
        "SERA_ALIGNER_MODEL_DIR",
        str(Path(__file__).resolve().parents[2] / "models" / "lyrics_aligner"),
    )
)

LATIN_WORD_RE = re.compile(r"[a-z0-9']+")
NON_ALNUM_SPACE_RE = re.compile(r"[^a-z0-9\s]+")

# Classic Whisper hallucinations emitted on silent/instrumental/chiptune audio (trained on YouTube captions)
HALLUCINATION_EXACT_PHRASES = frozenset(
    {
        "gracias",
        "muchas gracias",
        "gracias por ver",
        "gracias por ver el video",
        "gracias por escuchar",
        "suscribete",
        "suscribete al canal",
        "suscribanse",
        "suscribanse al canal",
        "dale like",
        "dale like y suscribete",
        "subtitulos realizados por la comunidad de amara org",
        "subtitulos por la comunidad de amara org",
        "subtitulos hechos por la comunidad de amara org",
        "amara org",
        "thank you",
        "thanks",
        "thanks for watching",
        "thank you for watching",
        "subscribe",
        "please subscribe",
        "like and subscribe",
        "you",
        "bye",
        "bye bye",
        "music",
        "musica",
        "applause",
        "aplausos",
        "si",
        "ok",
        "okay",
        "aja",
        "hmm",
        "uh",
        "oh",
    }
)

HALLUCINATION_SUBSTRINGS = (
    "suscribete al canal",
    "suscribanse al canal",
    "subtitulos realizados por",
    "subtitulos hechos por",
    "subtitulos por la comunidad",
    "comunidad de amara",
    "amara org",
    "thanks for watching",
    "thank you for watching",
    "please subscribe",
    "subtitles by",
    "captioned by",
    "transcribed by",
)


def normalize_plain(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", (text or "").lower().strip())
    no_marks = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    cleaned = NON_ALNUM_SPACE_RE.sub(" ", no_marks)
    return " ".join(cleaned.split())


def is_hallucination_phrase(text: str) -> bool:
    norm = normalize_plain(text)
    if not norm:
        return True
    if norm in HALLUCINATION_EXACT_PHRASES:
        return True
    for sub in HALLUCINATION_SUBSTRINGS:
        if sub in norm:
            return True
    return False


def normalize_word_for_mms(word: str, dictionary: dict[str, int]) -> list[str]:
    decomposed = unicodedata.normalize("NFKD", (word or "").lower())
    ascii_chars = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    cleaned = ascii_chars.replace("’", "'").replace("`", "'")
    tokens = LATIN_WORD_RE.findall(cleaned)
    joined = "".join(ch for ch in "".join(tokens) if ch in dictionary)
    if joined:
        return [joined]
    if "*" in dictionary and any(ch.isalnum() for ch in word):
        return ["*"]
    return []


def is_mostly_non_latin(lines: list[dict[str, Any]]) -> bool:
    latin_alpha = 0
    non_latin_alpha = 0
    for item in lines:
        text = str(item.get("text") or item.get("words") or "")
        for ch in text:
            if not ch.isalpha():
                continue
            name = unicodedata.name(ch, "")
            if "LATIN" in name:
                latin_alpha += 1
            else:
                non_latin_alpha += 1
    total = latin_alpha + non_latin_alpha
    return total > 0 and (non_latin_alpha / float(total)) > 0.35


def compute_rms_frames(samples: np.ndarray, sr: int = SAMPLE_RATE, frame_ms: float = 20.0) -> tuple[list[float], float]:
    hop = max(1, int(round(sr * (frame_ms / 1000.0))))
    n_frames = max(1, samples.size // hop)
    if samples.size < hop:
        rms_val = float(math.sqrt(float(np.mean(samples * samples)))) if samples.size else 0.0
        return [rms_val], frame_ms / 1000.0
    trimmed = samples[: n_frames * hop].reshape(n_frames, hop)
    rms = np.sqrt(np.mean(trimmed * trimmed, axis=1))
    return rms.astype(np.float64).tolist(), hop / float(sr)


def assess_vocal_presence(
    vocal_samples: np.ndarray,
    mix_samples: np.ndarray,
    *,
    has_web_lyrics: bool = False,
    sr: int = SAMPLE_RATE,
) -> tuple[bool, dict[str, float]]:
    """Determine if isolated vocal stem actually contains human singing vs instrumental bleed."""
    v_rms, _ = compute_rms_frames(vocal_samples, sr=sr)
    m_rms, _ = compute_rms_frames(mix_samples, sr=sr)

    v_arr = np.asarray(v_rms, dtype=np.float64)
    m_arr = np.asarray(m_rms, dtype=np.float64)

    vocal_p90 = float(np.percentile(v_arr, 90)) if v_arr.size else 0.0
    vocal_p50 = float(np.percentile(v_arr, 50)) if v_arr.size else 0.0
    mix_p90 = float(np.percentile(m_arr, 90)) if m_arr.size else 0.0

    # Active vocal frame must clear both absolute noise floor and relative mix bleed floor
    active_thresh = max(0.014, mix_p90 * 0.13)
    active_ratio = float(np.mean(v_arr >= active_thresh)) if v_arr.size else 0.0
    vocal_to_mix = vocal_p90 / max(1e-5, mix_p90)

    metrics = {
        "vocal_p90": round(vocal_p90, 5),
        "vocal_p50": round(vocal_p50, 5),
        "mix_p90": round(mix_p90, 5),
        "active_ratio": round(active_ratio, 4),
        "vocal_to_mix": round(vocal_to_mix, 4),
    }

    if has_web_lyrics:
        # With official web lyrics, only reject if the vocal stem is genuinely silent/dead instrumental
        if vocal_p90 < 0.008 or (active_ratio < 0.025 and vocal_to_mix < 0.09):
            return False, metrics
        return True, metrics

    # Without web lyrics (pure Whisper fallback), demand unmistakable vocal energy
    if vocal_p90 < 0.015:
        return False, metrics
    if active_ratio < 0.055 and vocal_to_mix < 0.18:
        return False, metrics
    if active_ratio < 0.03:
        return False, metrics
    return True, metrics


def refine_span_with_vocal_rms(
    start_ms: int,
    end_ms: int,
    rms_frames: list[float],
    frame_sec: float,
    noise_floor: float,
) -> tuple[int, int]:
    """Tighten leading/trailing dead silence around an aligned word using isolated vocal RMS."""
    n = len(rms_frames)
    if n == 0 or frame_sec <= 0 or end_ms <= start_ms + 80:
        return start_ms, end_ms

    f0 = max(0, min(n - 1, int((start_ms / 1000.0) / frame_sec)))
    f1 = max(f0 + 1, min(n, int(math.ceil((end_ms / 1000.0) / frame_sec))))
    active_start = f0
    while active_start < f1 - 2 and rms_frames[active_start] < noise_floor:
        active_start += 1
    active_end = f1
    while active_end > active_start + 2 and rms_frames[active_end - 1] < noise_floor:
        active_end -= 1

    new_start = round(active_start * frame_sec * 1000.0)
    new_end = round(active_end * frame_sec * 1000.0)
    if new_end <= new_start + 60:
        return start_ms, end_ms
    return new_start, new_end


def estimate_anchor_offset_ms(
    anchors_ms: list[int],
    rms_frames: list[float],
    frame_sec: float,
    noise_floor: float,
) -> int:
    """Detect constant intro/trim shift between external LRC timestamps and isolated vocal energy."""
    n = len(rms_frames)
    valid = [a for a in anchors_ms if a > 0]
    if n < 20 or len(valid) < 3 or frame_sec <= 0:
        return 0

    def score_shift(shift_ms: int) -> float:
        total = 0.0
        for a_ms in valid:
            t_s = (a_ms + shift_ms) / 1000.0
            if t_s < 0 or (t_s / frame_sec) >= n:
                continue
            f_mid = int(t_s / frame_sec)
            f0 = max(0, f_mid - 10)
            f1 = min(n, f_mid + 45)
            if f1 <= f0:
                continue
            seg = rms_frames[f0:f1]
            active = sum(1 for r in seg if r >= noise_floor)
            total += active / float(len(seg))
        return total

    base_score = score_shift(0)
    if base_score >= len(valid) * 0.45:
        return 0

    best_shift = 0
    best_score = base_score
    for shift in range(-12000, 32000, 250):
        if shift == 0:
            continue
        sc = score_shift(shift)
        if sc > best_score:
            best_score = sc
            best_shift = shift

    if best_shift != 0 and best_score > max(len(valid) * 0.40, base_score * 1.25):
        return best_shift
    return 0


def find_block_vocal_end_ms(
    last_anchor_ms: int,
    hard_limit_ms: int,
    rms_frames: list[float],
    frame_sec: float,
    vocal_threshold: float,
) -> int:
    if hard_limit_ms <= last_anchor_ms + 6500:
        return hard_limit_ms
    n = len(rms_frames)
    if n == 0 or frame_sec <= 0:
        return min(hard_limit_ms, last_anchor_ms + 9000)

    f_start = max(0, min(n - 1, int(((last_anchor_ms + 2200) / 1000.0) / frame_sec)))
    f_end = max(f_start + 1, min(n, int(math.ceil((hard_limit_ms / 1000.0) / frame_sec))))
    silence_gap_frames = max(14, int(0.45 / frame_sec))

    last_active_f = f_start
    silent_run = 0
    consec_active = 0
    for f in range(f_start, f_end):
        if rms_frames[f] >= vocal_threshold:
            consec_active += 1
            if consec_active >= 2:
                last_active_f = f
                silent_run = 0
        else:
            consec_active = 0
            silent_run += 1
            if silent_run >= silence_gap_frames:
                break

    vocal_tail_ms = round((last_active_f + 1) * frame_sec * 1000.0) + 250
    return min(hard_limit_ms, max(last_anchor_ms + 3000, vocal_tail_ms))


def filter_whisper_segments(segments: list[Any], offset_s: float) -> list[dict[str, Any]]:
    """Reject low-confidence, high-no-speech, or YouTube-caption hallucination Whisper segments."""
    words: list[dict[str, Any]] = []
    for seg in segments:
        no_speech = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
        avg_logprob = float(getattr(seg, "avg_logprob", 0.0) or 0.0)
        comp_ratio = float(getattr(seg, "compression_ratio", 1.0) or 1.0)
        raw_text = (getattr(seg, "text", "") or "").strip()

        if no_speech > 0.45:
            continue
        if avg_logprob < -0.78:
            continue
        if comp_ratio > 2.1:
            continue
        if is_hallucination_phrase(raw_text):
            continue

        seg_words = getattr(seg, "words", None) or []
        if not seg_words:
            s_ms = max(0, int((offset_s + float(getattr(seg, "start", 0.0))) * 1000))
            e_ms = max(s_ms + 80, int((offset_s + float(getattr(seg, "end", 0.0))) * 1000))
            words.append({"text": raw_text, "start_ms": s_ms, "end_ms": e_ms})
            continue

        seg_extracted: list[dict[str, Any]] = []
        for w in seg_words:
            txt = (getattr(w, "word", "") or "").strip()
            prob = float(getattr(w, "probability", 1.0) or 1.0)
            if not txt or prob < 0.22:
                continue
            s_ms = max(0, int((offset_s + float(getattr(w, "start", 0.0))) * 1000))
            e_ms = max(s_ms + 80, int((offset_s + float(getattr(w, "end", 0.0))) * 1000))
            seg_extracted.append({"text": txt, "start_ms": s_ms, "end_ms": e_ms})

        joined_seg = " ".join(w["text"] for w in seg_extracted)
        if not seg_extracted or is_hallucination_phrase(joined_seg):
            continue
        words.extend(seg_extracted)
    return words


def pack_words_into_lines(words: list[dict[str, Any]]) -> list[dict[str, Any]]:
    lines: list[dict[str, Any]] = []
    cur: list[dict[str, Any]] = []

    def flush(tokens: list[dict[str, Any]]) -> None:
        if not tokens:
            return
        text = " ".join(t["text"] for t in tokens).strip()
        if is_hallucination_phrase(text):
            return
        syls = [
            {
                "text": t["text"],
                "start_ms": int(t["start_ms"]),
                "end_ms": max(int(t["start_ms"]) + 70, int(t["end_ms"])),
                "is_part_of_word": False,
            }
            for t in tokens
        ]
        lines.append(
            {
                "text": text,
                "start_ms": syls[0]["start_ms"],
                "end_ms": max(syls[0]["start_ms"] + 250, syls[-1]["end_ms"]),
                "syllables": syls,
            }
        )

    for w in words:
        if cur:
            gap = int(w["start_ms"]) - int(cur[-1]["end_ms"])
            ends_punct = cur[-1]["text"].endswith((".", "!", "?", ";", ","))
            if gap > 650 or len(cur) >= 7 or (ends_punct and len(cur) >= 4):
                flush(cur)
                cur = []
        cur.append(w)
    flush(cur)
    return lines


def validate_transcribed_karaoke(lines: list[dict[str, Any]], duration_ms: int) -> tuple[bool, str]:
    """Reject sparse boundary hallucinations on instrumental tracks when no official lyrics existed."""
    if not lines:
        return False, "no_lines"

    clean_lines = [ln for ln in lines if not is_hallucination_phrase(str(ln.get("text") or ""))]
    total_words = sum(len(normalize_plain(str(ln.get("text") or "")).split()) for ln in clean_lines)
    unique_norms = {normalize_plain(str(ln.get("text") or "")) for ln in clean_lines}

    is_short = duration_ms > 0 and duration_ms < 50_000
    min_lines = 4 if is_short else 6
    min_words = 14 if is_short else 22

    if len(clean_lines) < min_lines or total_words < min_words:
        return False, f"sparse_vocals(lines={len(clean_lines)},words={total_words})"
    if len(unique_norms) <= 2 and len(clean_lines) < 10:
        return False, f"repetitive_hallucination(unique={len(unique_norms)})"

    # Guard against Whisper spitting 1-2 fake lines right at 30s window boundaries (0s, 30s, 60s, 90s...)
    boundary_hits = sum(
        1
        for ln in clean_lines
        if (int(ln.get("start_ms") or 0) % 30_000) <= 1200
    )
    if len(clean_lines) <= 8 and boundary_hits >= max(3, int(len(clean_lines) * 0.6)):
        return False, f"window_boundary_artifact({boundary_hits}/{len(clean_lines)})"

    return True, "ok"


def decode_audio_16k_mono(audio_path: Path) -> tuple[np.ndarray, int]:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(audio_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(SAMPLE_RATE),
            "-f",
            "f32le",
            "pipe:1",
        ],
        capture_output=True,
        check=True,
        timeout=45,
    )
    samples = np.frombuffer(proc.stdout, dtype=np.float32).copy()
    duration_ms = int(round((samples.size / float(SAMPLE_RATE)) * 1000.0))
    return samples, duration_ms


def _pick_vocal_output(paths: list[str], out_dir: Path) -> Path:
    candidates = [Path(p) if Path(p).is_absolute() else (out_dir / p) for p in paths]
    for cand in candidates:
        low = cand.name.lower()
        if cand.exists() and "vocal" in low and "no_vocal" not in low and "no vocal" not in low:
            return cand
    for cand in candidates:
        if cand.exists():
            return cand
    raise FileNotFoundError(f"No vocal stem generated in {out_dir}")


def _release_cuda() -> None:
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


def _sweep_stale_vocal_tmps(max_age_sec: float = 600.0) -> None:
    """Clean orphaned /tmp/sera_vocals_* dirs left behind by SIGKILL timeouts so tmpfs RAM never fills."""
    import shutil
    import time as _time

    tmp_root = Path(tempfile.gettempdir())
    cutoff = _time.time() - max_age_sec
    for entry in tmp_root.glob("sera_vocals_*"):
        if not entry.is_dir():
            continue
        try:
            if entry.stat().st_mtime < cutoff:
                shutil.rmtree(entry, ignore_errors=True)
        except OSError:
            pass


def separate_vocals_16k(audio_path: Path, model_cache_dir: Path) -> tuple[np.ndarray, int]:
    """Run HTDemucs (fallback BS-RoFormer) single-stem vocal extraction and immediately release VRAM."""
    from audio_separator.separator import Separator

    _sweep_stale_vocal_tmps()
    model_cache_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="sera_vocals_") as tmp:
        tmp_dir = Path(tmp)
        src_for_sep = audio_path
        if audio_path.suffix.lower() not in (".wav", ".flac", ".mp3"):
            decoded = tmp_dir / "input.wav"
            subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-i", str(audio_path), "-vn", "-c:a", "pcm_s16le", str(decoded)],
                check=True,
                timeout=45,
            )
            src_for_sep = decoded

        sep = None
        try:
            def run_model(model_name: str) -> list[str]:
                nonlocal sep
                sep = Separator(
                    model_file_dir=str(model_cache_dir),
                    output_dir=str(tmp_dir),
                    output_format="WAV",
                    output_single_stem="Vocals",
                    normalization_threshold=0.9,
                    mdxc_params={"segment_size": 256, "overlap": 2, "batch_size": 8, "enable_denoise": False},
                    demucs_params={"segment_size": "Default", "shifts": 0, "overlap": 0.1},
                )
                sep.load_model(model_filename=model_name)
                return sep.separate(str(src_for_sep))

            out_files: list[str] | None = None
            primary_failed = False
            try:
                out_files = run_model(DEFAULT_SEPARATION_MODEL)
            except Exception:
                primary_failed = True

            # IMPORTANT: run fallback OUTSIDE the `except:` block so Python drops __traceback__
            # and releases all HTDemucs CUDA tensors before loading BS-RoFormer!
            if primary_failed or not out_files:
                sep = None
                _release_cuda()
                out_files = run_model(FALLBACK_SEPARATION_MODEL)

            vocal_file = _pick_vocal_output(out_files, tmp_dir)
            return decode_audio_16k_mono(vocal_file)
        finally:
            sep = None
            _release_cuda()


@dataclass
class WordAlignInput:
    line_idx: int
    display_text: str
    mms_token: str | None


def align_with_mms_fa(
    vocals_samples: np.ndarray,
    lines_input: list[dict[str, Any]],
    duration_ms: int,
) -> dict[str, Any] | None:
    """Align lyric lines against isolated 16 kHz mono vocals using torchaudio MMS-FA CTC Viterbi."""
    import torch
    import torchaudio

    bundle = torchaudio.pipelines.MMS_FA
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = bundle.get_model().to(device).eval()
    tokenizer = bundle.get_tokenizer()
    aligner = bundle.get_aligner()
    dictionary = bundle.get_dict()

    try:
        cleaned_lines: list[tuple[int, int, str, list[WordAlignInput]]] = []
        transcript_words: list[str] = []

        for raw in lines_input:
            text = str(raw.get("text") or raw.get("words") or "").strip()
            if not text or text == "♪":
                continue
            raw_words = [w for w in text.split() if w]
            if not raw_words:
                continue
            anchor_ms = max(0, int(raw.get("start_ms") or raw.get("startTimeMs") or 0))
            line_idx = len(cleaned_lines)
            line_entries: list[WordAlignInput] = []
            for rw in raw_words:
                norm_list = normalize_word_for_mms(rw, dictionary)
                if norm_list:
                    tok = norm_list[0]
                    transcript_words.append(tok)
                    line_entries.append(WordAlignInput(line_idx=line_idx, display_text=rw, mms_token=tok))
                else:
                    line_entries.append(WordAlignInput(line_idx=line_idx, display_text=rw, mms_token=None))
            cleaned_lines.append((line_idx, anchor_ms, text, line_entries))

        if not transcript_words or not cleaned_lines:
            return None

        waveform = torch.from_numpy(vocals_samples).unsqueeze(0)
        total_samples = waveform.size(1)
        wav_dur_sec = total_samples / float(SAMPLE_RATE)

        chunk_samples = 30 * SAMPLE_RATE
        overlap_samples = 2 * SAMPLE_RATE
        emissions_chunks: list[torch.Tensor] = []

        with torch.inference_mode():
            if total_samples <= chunk_samples:
                with torch.amp.autocast("cuda", enabled=(device.type == "cuda")):
                    em, _ = model(waveform.to(device))
                emissions_chunks.append(em.squeeze(0).float().cpu())
            else:
                pos = 0
                while pos < total_samples:
                    win_start = max(0, pos - overlap_samples)
                    win_end = min(total_samples, pos + chunk_samples + overlap_samples)
                    chunk_wav = waveform[:, win_start:win_end].to(device)
                    with torch.amp.autocast("cuda", enabled=(device.type == "cuda")):
                        em, _ = model(chunk_wav)
                    em_cpu = em.squeeze(0).float().cpu()
                    win_len_samples = win_end - win_start
                    frames_per_sample = em_cpu.size(0) / float(win_len_samples)
                    keep_start_f = round((pos - win_start) * frames_per_sample)
                    keep_end_samples = min(total_samples, pos + chunk_samples)
                    keep_end_f = round((keep_end_samples - win_start) * frames_per_sample)
                    emissions_chunks.append(em_cpu[keep_start_f:keep_end_f])
                    pos += chunk_samples

        emission = torch.cat(emissions_chunks, dim=0)
        total_frames = max(1, emission.size(0))
        frame_sec = wav_dur_sec / float(total_frames)
        total_ms = round(total_frames * frame_sec * 1000.0)

        hop = max(1, total_samples // total_frames)
        rms_frames: list[float] = []
        for idx in range(total_frames):
            s = idx * hop
            e = min(total_samples, s + hop)
            seg = vocals_samples[s:e]
            rms_frames.append(float(math.sqrt(float(np.mean(seg * seg)))) if seg.size else 0.0)

        sorted_rms = sorted(r for r in rms_frames if r > 0)
        p90 = sorted_rms[int(0.9 * (len(sorted_rms) - 1))] if sorted_rms else 0.01
        noise_floor = max(0.0025, p90 * 0.035)

        timed_count = sum(1 for _, anchor_ms, _, _ in cleaned_lines if anchor_ms > 0)
        has_anchors = len(cleaned_lines) >= 2 and timed_count >= max(2, len(cleaned_lines) // 2)

        def run_viterbi_slice(
            block_line_indices: list[int],
            win_start_ms: int,
            win_end_ms: int,
        ) -> list[tuple[WordAlignInput, tuple[int, int] | None]]:
            entries: list[WordAlignInput] = []
            toks: list[str] = []
            for k in block_line_indices:
                for ent in cleaned_lines[k][3]:
                    entries.append(ent)
                    if ent.mms_token:
                        toks.append(ent.mms_token)

            if not toks:
                return [(e, None) for e in entries]

            f0 = max(0, min(total_frames - 2, int((win_start_ms / 1000.0) / frame_sec)))
            f1 = max(f0 + 2, min(total_frames, int(math.ceil((win_end_ms / 1000.0) / frame_sec))))
            em_slice = emission[f0:f1]

            tokens_ids = tokenizer(toks)
            total_char_tokens = sum(len(t) for t in tokens_ids)
            if em_slice.size(0) <= total_char_tokens + 2:
                f0 = 0
                f1 = total_frames
                em_slice = emission

            aligned_spans = aligner(em_slice, tokens_ids)
            tok_cursor = 0
            results: list[tuple[WordAlignInput, tuple[int, int] | None]] = []
            for ent in entries:
                if ent.mms_token is None:
                    results.append((ent, None))
                    continue
                spans = aligned_spans[tok_cursor] if tok_cursor < len(aligned_spans) else []
                tok_cursor += 1
                if not spans:
                    results.append((ent, None))
                    continue
                s_f = f0 + spans[0].start
                e_f = f0 + spans[-1].end
                s_ms = round(s_f * frame_sec * 1000.0)
                e_ms = max(s_ms + 70, round(e_f * frame_sec * 1000.0))
                s_ms, e_ms = refine_span_with_vocal_rms(s_ms, e_ms, rms_frames, frame_sec, noise_floor)
                results.append((ent, (s_ms, max(s_ms + 70, e_ms))))
            return results

        paired_results: list[tuple[WordAlignInput, tuple[int, int] | None]] = []
        if has_anchors:
            anchors_raw = [anchor_ms for _, anchor_ms, _, _ in cleaned_lines]
            global_offset_ms = estimate_anchor_offset_ms(anchors_raw, rms_frames, frame_sec, noise_floor)
            adj_anchors: list[int] = []
            last_a = 0
            for a_ms in anchors_raw:
                cur_a = max(last_a, min(total_ms - 400, a_ms + global_offset_ms)) if a_ms > 0 else last_a
                adj_anchors.append(cur_a)
                last_a = cur_a

            blocks: list[list[int]] = [[0]]
            for k in range(1, len(cleaned_lines)):
                if adj_anchors[k] - adj_anchors[k - 1] > 9000:
                    blocks.append([k])
                else:
                    blocks[-1].append(k)

            vocal_tail_thresh = max(noise_floor * 3.0, p90 * 0.11)
            cursor_ms = 0
            for blk in blocks:
                first_k, last_k = blk[0], blk[-1]
                first_a, last_a_blk = adj_anchors[first_k], adj_anchors[last_k]
                win_start = 0 if (first_k == 0 and first_a <= 6500) else max(cursor_ms, first_a - 3200)
                next_after = last_k + 1
                if next_after < len(adj_anchors):
                    hard_limit = min(total_ms, max(last_a_blk + 6500, adj_anchors[next_after] - 1200))
                else:
                    hard_limit = total_ms
                win_end = find_block_vocal_end_ms(last_a_blk, hard_limit, rms_frames, frame_sec, vocal_tail_thresh)
                blk_res = run_viterbi_slice(blk, win_start, win_end)
                paired_results.extend(blk_res)
                for _, timing in reversed(blk_res):
                    if timing is not None:
                        cursor_ms = max(cursor_ms, timing[1])
                        break
        else:
            paired_results = run_viterbi_slice(list(range(len(cleaned_lines))), 0, total_ms)

        # Group back by line index and interpolate any skipped punctuation-only words
        per_line: dict[int, list[dict[str, Any]]] = {}
        last_end_ms = 0
        for ent, timing in paired_results:
            if timing is None:
                s_ms = last_end_ms
                e_ms = s_ms + 180
            else:
                s_ms = max(last_end_ms - 40, timing[0])
                s_ms = max(0, s_ms)
                e_ms = max(s_ms + 70, timing[1])
            last_end_ms = e_ms
            per_line.setdefault(ent.line_idx, []).append(
                {
                    "text": ent.display_text,
                    "start_ms": int(s_ms),
                    "end_ms": int(e_ms),
                    "is_part_of_word": False,
                }
            )

        out_lines: list[dict[str, Any]] = []
        for line_idx, _, text, _ in cleaned_lines:
            syls = per_line.get(line_idx)
            if not syls:
                continue
            out_lines.append(
                {
                    "text": text,
                    "start_ms": syls[0]["start_ms"],
                    "end_ms": max(syls[0]["start_ms"] + 250, syls[-1]["end_ms"]),
                    "syllables": syls,
                }
            )

        if len(out_lines) < 2:
            return None

        return {
            "sync_type": "Word",
            "language": "",
            "offset_ms": 0,
            "duration_ms": max(duration_ms, total_ms),
            "lines": out_lines,
        }
    finally:
        del model
        _release_cuda()


def transcribe_isolated_vocals_whisper(
    vocals_samples: np.ndarray,
    duration_ms: int,
    language: str | None = None,
) -> tuple[dict[str, Any] | None, str]:
    """Run Faster-Whisper strictly on isolated vocals with strict anti-hallucination & density gating."""
    from faster_whisper import WhisperModel

    model = None
    try:
        STT_MODELS_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        try:
            model = WhisperModel(
                DEFAULT_WHISPER_MODEL,
                device="cuda",
                compute_type=DEFAULT_WHISPER_COMPUTE,
                download_root=str(STT_MODELS_CACHE_DIR),
            )
        except Exception:
            model = WhisperModel(
                DEFAULT_WHISPER_MODEL,
                device="cpu",
                compute_type="int8",
                download_root=str(STT_MODELS_CACHE_DIR),
            )

        window_samples = SAMPLE_RATE * 30
        all_words: list[dict[str, Any]] = []
        detected_lang = (language or "").strip()

        for start_idx in range(0, vocals_samples.size, window_samples):
            chunk = vocals_samples[start_idx : start_idx + window_samples]
            if chunk.size < int(SAMPLE_RATE * 0.4):
                continue
            offset_s = start_idx / float(SAMPLE_RATE)
            segments_iter, info = model.transcribe(
                chunk,
                language=detected_lang or None,
                beam_size=2,
                best_of=1,
                temperature=0.0,
                condition_on_previous_text=False,
                word_timestamps=True,
                vad_filter=False,
                no_speech_threshold=0.65,
                log_prob_threshold=-1.05,
                compression_ratio_threshold=2.2,
            )
            seg_list = list(segments_iter)
            if not detected_lang:
                detected_lang = getattr(info, "language", "") or ""
            all_words.extend(filter_whisper_segments(seg_list, offset_s))

        lines = pack_words_into_lines(all_words)
        ok, reason = validate_transcribed_karaoke(lines, duration_ms)
        if not ok:
            return None, reason

        return {
            "sync_type": "Word",
            "language": detected_lang,
            "offset_ms": 0,
            "duration_ms": duration_ms,
            "lines": lines,
        }, "ok"
    finally:
        model = None
        _release_cuda()


def run_studio_job(payload: dict[str, Any], *, no_separate: bool = False) -> dict[str, Any]:
    audio_path = Path(str(payload.get("audioPath") or "")).expanduser()
    if not audio_path.is_file():
        return {"status": "error", "reason": f"audio not found: {audio_path}"}

    raw_lines = payload.get("lines") or []
    plain_lyrics = str(payload.get("plainLyrics") or "").strip()
    language = str(payload.get("language") or "").strip() or None

    lines_input: list[dict[str, Any]] = []
    if isinstance(raw_lines, list) and raw_lines:
        for item in raw_lines:
            if isinstance(item, dict) and str(item.get("text") or "").strip():
                lines_input.append(
                    {
                        "text": str(item.get("text")).strip(),
                        "start_ms": int(item.get("start_ms") or 0),
                    }
                )
    elif plain_lyrics:
        for ln in plain_lyrics.splitlines():
            clean = ln.strip()
            if clean and not clean.startswith("["):
                lines_input.append({"text": clean, "start_ms": 0})

    mix_samples, duration_ms = decode_audio_16k_mono(audio_path)
    if payload.get("durationMs"):
        duration_ms = max(duration_ms, int(payload["durationMs"]))

    if no_separate:
        vocals_samples = mix_samples
    else:
        vocals_samples, v_dur = separate_vocals_16k(audio_path, DEFAULT_MODEL_CACHE_DIR)
        duration_ms = max(duration_ms, v_dur)

    has_web_lyrics = len(lines_input) >= 2
    has_vocals, metrics = assess_vocal_presence(
        vocals_samples,
        mix_samples,
        has_web_lyrics=has_web_lyrics,
    )
    if not has_vocals:
        return {
            "status": "instrumental",
            "reason": f"no_vocal_energy({metrics})",
            "metrics": metrics,
        }

    # Studio path 1: Forced phonetic alignment via MMS-FA on isolated vocals (0 hallucinations)
    if has_web_lyrics and not is_mostly_non_latin(lines_input):
        doc = align_with_mms_fa(vocals_samples, lines_input, duration_ms)
        if doc is not None:
            return {
                "status": "ok",
                "source": "studio_mms_fa",
                "metrics": metrics,
                "lyrics": doc,
            }

    # Studio path 2: Isolated-vocal Whisper fallback with anti-hallucination & density gate
    doc, reason = transcribe_isolated_vocals_whisper(vocals_samples, duration_ms, language=language)
    if doc is None:
        return {
            "status": "instrumental",
            "reason": f"whisper_rejected({reason})",
            "metrics": metrics,
        }

    return {
        "status": "ok",
        "source": "studio_whisper_vocals",
        "metrics": metrics,
        "lyrics": doc,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="AGI-Sera Studio Karaoke Aligner")
    parser.add_argument("--once", action="store_true", help="Read one JSON job from stdin and emit result JSON")
    parser.add_argument("--no-separate", action="store_true", help="Skip HTDemucs separation (CPU/test mode)")
    parser.add_argument("--check", action="store_true", help="Verify installed libraries without allocating GPU")
    args = parser.parse_args()

    if args.check:
        status: dict[str, Any] = {"ok": True, "modules": {}}
        for mod in ("torch", "torchaudio", "audio_separator.separator", "faster_whisper", "soundfile"):
            try:
                __import__(mod)
                status["modules"][mod] = True
            except Exception as exc:
                status["modules"][mod] = str(exc)
                status["ok"] = False
        print(json.dumps(status, ensure_ascii=False))
        return 0 if status["ok"] else 1

    raw = sys.stdin.read().strip()
    if not raw:
        print(json.dumps({"status": "error", "reason": "empty stdin payload"}))
        return 1

    try:
        payload = json.loads(raw)
        result = run_studio_job(payload, no_separate=args.no_separate)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "error", "reason": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
