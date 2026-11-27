from __future__ import annotations

import asyncio
from collections import deque
from contextlib import asynccontextmanager
import ctypes
from difflib import SequenceMatcher
import json
import os

# Configure PyTorch CUDA allocator before importing CUDA/VAD libs to prevent multi-hour VRAM fragmentation.
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

from pathlib import Path
import re
import statistics
import threading
import time
import unicodedata

import numpy as np


def _preload_cuda_libs() -> None:
    """Preload pip-installed NVIDIA cuBLAS/cuDNN shared libs so CTranslate2 finds CUDA cleanly."""
    for pkg in ("nvidia.cublas.lib", "nvidia.cudnn.lib"):
        try:
            mod = __import__(pkg, fromlist=["__path__"])
            for base in getattr(mod, "__path__", []):
                for so_path in sorted(Path(base).glob("*.so*")):
                    if so_path.is_file():
                        try:
                            ctypes.CDLL(str(so_path), mode=ctypes.RTLD_GLOBAL)
                        except OSError:
                            pass
        except ImportError:
            pass


_preload_cuda_libs()

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, StreamingResponse
from faster_whisper import WhisperModel
from faster_whisper.vad import get_vad_model
import subprocess
import uvicorn

STT_HOST = os.getenv("STT_HOST", "127.0.0.1")
STT_PORT = int(os.getenv("STT_PORT", "8004"))
STT_MODEL_NAME = os.getenv("STT_MODEL", "large-v3-turbo")
STT_COMPUTE_TYPE = os.getenv("STT_COMPUTE_TYPE", "int8")
STT_LANGUAGE = os.getenv("STT_LANGUAGE", "es")
# Keep initial_prompt empty by default: meta-sentences in initial_prompt leak verbatim into
# Whisper transcripts during short pauses or background music; use CTranslate2 `hotwords` instead.
STT_INITIAL_PROMPT = os.getenv("STT_INITIAL_PROMPT", "").strip()
STT_HOTWORDS = os.getenv(
    "STT_HOTWORDS",
    (
        "Sera, Nightcore, Minecraft, Remix, Slowed, Reverb, Phonk, Chill, Lo-fi, Rock, Pop, Dance, "
        "Techno, House, Synthwave, Dubstep, Trap, Acoustic, Karaoke, Playlist, YouTube, Spotify, "
        "Neon Pong, Space Shooter, Tank 1990, De La Rose, María Becerra, Bad Bunny, KHEA, Tiago PZK, "
        "LIT killah, Bizarrap, Myke Towers, KAROL G, Avicii, Coldplay, BTS, Nicki Nicole, Duki, "
        "Feid, Rauw Alejandro, The Weeknd, Billie Eilish, Imagine Dragons, Linkin Park, Marshmello, "
        "Skrillex, Daft Punk, Bruno Mars, Dua Lipa, Ed Sheeran"
    ),
).strip()
MODELS_DIR = Path(__file__).resolve().parents[2] / "models" / "stt"

SAMPLE_RATE = 16000
VAD_WINDOW_SAMPLES = 512   # 32 ms at 16 kHz (exact Silero VAD v6 frame size)
PRE_ROLL_FRAMES = 24       # 768 ms continuous ring buffer -> never clips initial words ("cómo", "qué")
ONSET_PROB = 0.32          # Sensitive enough for soft initial consonants and natural voice volume
OFFSET_PROB = 0.24         # Hysteresis release threshold
ONSET_FRAMES = 2           # 64 ms continuous speech onset
MIN_ACTIVE_FRAMES = 5      # >= 160 ms total human speech frames catches short words ("sí", "dale", "para") while rejecting sharp clicks/knocks
END_SILENCE_FRAMES = 24    # 768 ms natural end-of-utterance pause
PARTIAL_INTERVAL_S = 0.38
MIN_PARTIAL_SAMPLES = int(SAMPLE_RATE * 0.42)
MAX_UTTERANCE_SAMPLES = int(SAMPLE_RATE * 18.0)
LEAD_PAD = np.zeros(int(SAMPLE_RATE * 0.20), dtype=np.float32)
TRAIL_PAD = np.zeros(int(SAMPLE_RATE * 0.12), dtype=np.float32)


class STTEngine:
    def __init__(self) -> None:
        self.ready = False
        self.error = ""
        self.device = "cuda"
        self.model: WhisperModel | None = None
        self._transcribe_lock = asyncio.Lock()
        # OS-level thread mutex around WhisperModel (num_workers=1) so CancelledError on an awaited
        # coroutine can NEVER allow a second thread to enter self.model.transcribe() concurrently.
        self._model_lock = threading.Lock()

    def load(self) -> None:
        MODELS_DIR.mkdir(parents=True, exist_ok=True)
        try:
            print(f"[stt-worker] loading Silero VAD + faster-whisper ({STT_MODEL_NAME}, {STT_COMPUTE_TYPE})...")
            _ = get_vad_model()
            try:
                self.model = WhisperModel(
                    STT_MODEL_NAME,
                    device="cuda",
                    compute_type=STT_COMPUTE_TYPE,
                    download_root=str(MODELS_DIR),
                )
                self.device = "cuda"
            except Exception as cuda_exc:
                print(f"[stt-worker] CUDA init failed ({cuda_exc}), falling back to CPU int8...")
                self.model = WhisperModel(
                    STT_MODEL_NAME,
                    device="cpu",
                    compute_type="int8",
                    download_root=str(MODELS_DIR),
                )
                self.device = "cpu"
            self.ready = True
            self.error = ""
            print(f"[stt-worker] ready on {self.device} ({STT_MODEL_NAME} / {STT_COMPUTE_TYPE})")
        except Exception as exc:
            self.error = str(exc)
            print(f"[stt-worker] ERROR loading STT model: {exc}")

    def transcribe_sync(self, audio_f32: np.ndarray, is_final: bool) -> str:
        if not self.ready or self.model is None or audio_f32.size < int(SAMPLE_RATE * 0.2):
            return ""
        # Prepend 200ms silence pad so Whisper's mel encoder never swallows the very first word
        padded = np.concatenate([LEAD_PAD, audio_f32, TRAIL_PAD])
        with self._model_lock:
            segments, _info = self.model.transcribe(
                padded,
                language=STT_LANGUAGE,
                initial_prompt=STT_INITIAL_PROMPT or None,
                hotwords=STT_HOTWORDS or None,
                beam_size=2 if is_final else 1,
                best_of=1,
                temperature=0.0,
                condition_on_previous_text=False,
                no_speech_threshold=0.62,
                log_prob_threshold=-1.0,
                compression_ratio_threshold=2.2,
                vad_filter=False,
            )
            parts = [seg.text.strip() for seg in segments if seg.text and seg.text.strip()]
        return " ".join(parts).strip()

    async def transcribe(self, audio_f32: np.ndarray, is_final: bool) -> str:
        async with self._transcribe_lock:
            return await asyncio.to_thread(self.transcribe_sync, audio_f32, is_final)

    def transcribe_clean_sync(self, audio_f32: np.ndarray, language: str | None = None) -> str:
        """Clean unbiased transcription for voice-cloning reference clips (no music hotwords bias)."""
        if not self.ready or self.model is None or audio_f32.size < int(SAMPLE_RATE * 0.35):
            return ""
        padded = np.concatenate([LEAD_PAD, audio_f32, TRAIL_PAD])
        with self._model_lock:
            segments, _info = self.model.transcribe(
                padded,
                language=(language or STT_LANGUAGE or None),
                beam_size=2,
                best_of=1,
                temperature=0.0,
                condition_on_previous_text=False,
                no_speech_threshold=0.58,
                log_prob_threshold=-0.95,
                compression_ratio_threshold=2.2,
                vad_filter=True,
            )
            parts: list[str] = []
            for seg in segments:
                seg_txt = (seg.text or "").strip()
                if not seg_txt or _is_whisper_hallucination(seg_txt):
                    continue
                parts.append(seg_txt)
        return " ".join(parts).strip()

    async def transcribe_wav_file(self, audio_path: str, language: str | None = None) -> dict:
        audio_f32, duration_ms = await self._decode_audio_16k(audio_path)
        if audio_f32.size == 0:
            return {"text": "", "durationMs": 0, "rms": 0.0, "peak": 0.0}
        rms = float(np.sqrt(np.mean(audio_f32 * audio_f32) + 1e-12))
        peak = float(np.max(np.abs(audio_f32)))
        async with self._transcribe_lock:
            text = await asyncio.to_thread(self.transcribe_clean_sync, audio_f32, language)
        if _is_whisper_hallucination(text):
            text = ""
        return {
            "text": text,
            "durationMs": duration_ms,
            "rms": round(rms, 5),
            "peak": round(peak, 5),
        }

    def _align_window_sync(self, audio_f32: np.ndarray, offset_s: float, language: str | None) -> tuple[list[dict], str]:
        if not self.ready or self.model is None or audio_f32.size < int(SAMPLE_RATE * 0.4):
            return [], ""
        with self._model_lock:
            segments, info = self.model.transcribe(
                audio_f32,
                language=language or None,
                beam_size=1,
                best_of=1,
                temperature=0.0,
                condition_on_previous_text=False,
                word_timestamps=True,
                vad_filter=True,
                no_speech_threshold=0.55,
                log_prob_threshold=-0.85,
                compression_ratio_threshold=2.1,
            )
            words: list[dict] = []
            for seg in segments:
                no_speech = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
                avg_logprob = float(getattr(seg, "avg_logprob", 0.0) or 0.0)
                comp_ratio = float(getattr(seg, "compression_ratio", 1.0) or 1.0)
                seg_txt = (seg.text or "").strip()
                if no_speech > 0.45 or avg_logprob < -0.78 or comp_ratio > 2.1:
                    continue
                if _is_whisper_hallucination(seg_txt):
                    continue

                if not seg.words:
                    if seg_txt:
                        words.append(
                            {
                                "text": seg_txt,
                                "start_ms": max(0, int((offset_s + seg.start) * 1000)),
                                "end_ms": max(0, int((offset_s + seg.end) * 1000)),
                            }
                        )
                    continue
                seg_words: list[dict] = []
                for w in seg.words:
                    txt = (w.word or "").strip()
                    prob = float(getattr(w, "probability", 1.0) or 1.0)
                    if not txt or prob < 0.22:
                        continue
                    s_ms = max(0, int((offset_s + w.start) * 1000))
                    e_ms = max(s_ms + 80, int((offset_s + w.end) * 1000))
                    seg_words.append({"text": txt, "start_ms": s_ms, "end_ms": e_ms})
                if seg_words and not _is_whisper_hallucination(" ".join(w["text"] for w in seg_words)):
                    words.extend(seg_words)
            detected_lang = getattr(info, "language", "") or ""
        return words, detected_lang

    async def _decode_audio_16k(self, audio_path: str) -> tuple[np.ndarray, int]:
        path = Path(audio_path)
        if not path.is_file():
            raise FileNotFoundError(f"audio file not found: {audio_path}")

        proc = await asyncio.to_thread(
            subprocess.run,
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(path),
                "-f",
                "f32le",
                "-acodec",
                "pcm_f32le",
                "-ac",
                "1",
                "-ar",
                str(SAMPLE_RATE),
                "pipe:1",
            ],
            capture_output=True,
            check=True,
            timeout=30,
        )
        full_audio = np.frombuffer(proc.stdout, dtype=np.float32)
        duration_ms = int((full_audio.size / SAMPLE_RATE) * 1000)
        return full_audio, duration_ms

    async def calibrate_lrc(
        self,
        audio_path: str,
        lrc_lines: list[dict],
        language: str | None = None,
    ) -> dict:
        """Fast 2-3 window GPU anchor check (~1.5-2.5s) to detect constant YouTube intro offsets vs remix drift."""
        full_audio, duration_ms = await self._decode_audio_16k(audio_path)
        if full_audio.size < SAMPLE_RATE * 5 or not lrc_lines:
            return {"status": "needs_full_align", "reason": "short_audio_or_empty_lrc", "duration_ms": duration_ms}

        # Flatten LRC words with their nominal timestamps
        lrc_words: list[dict] = []
        for ln in lrc_lines:
            syls = ln.get("syllables") or []
            if syls:
                for sy in syls:
                    tok = _norm_lyric_token(str(sy.get("text") or ""))
                    if len(tok) >= 2:
                        lrc_words.append({"norm": tok, "ms": int(sy.get("start_ms") or ln.get("start_ms") or 0)})
            else:
                parts = str(ln.get("text") or "").split()
                s_ms = int(ln.get("start_ms") or 0)
                e_ms = max(s_ms + 300, int(ln.get("end_ms") or s_ms + 2500))
                for idx, part in enumerate(parts):
                    tok = _norm_lyric_token(part)
                    if len(tok) >= 2:
                        frac = idx / float(max(1, len(parts)))
                        lrc_words.append({"norm": tok, "ms": int(s_ms + frac * (e_ms - s_ms))})

        if len(lrc_words) < 8:
            return {"status": "needs_full_align", "reason": "too_few_lrc_words", "duration_ms": duration_ms}

        dur_s = full_audio.size / float(SAMPLE_RATE)
        # Window 1: first 48s (catches up to ~35s cinematic YouTube intros)
        # Window 2: 24s span around 42% of song (verifies constant offset vs drift/remix)
        windows: list[tuple[float, float]] = [(0.0, min(dur_s, 48.0))]
        if dur_s > 80.0:
            mid_start = max(48.0, dur_s * 0.40)
            windows.append((mid_start, min(dur_s, mid_start + 26.0)))
        if dur_s > 140.0:
            late_start = max(mid_start + 26.0, dur_s * 0.70) if dur_s > 80.0 else 60.0
            if late_start + 12.0 < dur_s:
                windows.append((late_start, min(dur_s, late_start + 24.0)))

        window_offsets: list[list[int]] = []
        all_offsets: list[int] = []
        detected_lang = language or ""

        for w_start_s, w_end_s in windows:
            s_idx = int(w_start_s * SAMPLE_RATE)
            e_idx = int(w_end_s * SAMPLE_RATE)
            chunk = full_audio[s_idx:e_idx]
            async with self._transcribe_lock:
                w_words, w_lang = await asyncio.to_thread(
                    self._align_window_sync, chunk, w_start_s, detected_lang or None
                )
            if not detected_lang and w_lang:
                detected_lang = w_lang
            await asyncio.sleep(0.025)

            w_norm = [
                {"norm": _norm_lyric_token(w["text"]), "ms": w["start_ms"]}
                for w in w_words
                if len(_norm_lyric_token(w["text"])) >= 2
            ]
            hits = await asyncio.to_thread(_match_bigram_offsets, w_norm, lrc_words)
            if hits:
                window_offsets.append(hits)
                all_offsets.extend(hits)

        return await asyncio.to_thread(
            _evaluate_calibration_consensus,
            all_offsets,
            window_offsets,
            duration_ms,
            detected_lang,
        )

    async def align_song(self, audio_path: str, plain_lyrics: str = "", language: str | None = None) -> dict:
        final_doc: dict | None = None
        async for chunk_event in self.align_song_stream(audio_path, plain_lyrics=plain_lyrics, language=language):
            final_doc = chunk_event["lyrics"]
        return final_doc or {"sync_type": "Word", "language": language or "", "offset_ms": 0, "duration_ms": 0, "lines": []}

    async def align_song_stream(self, audio_path: str, plain_lyrics: str = "", language: str | None = None):
        """Yields incremental karaoke documents after every 30-second GPU window (yielding lock between windows)."""
        full_audio, duration_ms = await self._decode_audio_16k(audio_path)
        if full_audio.size < SAMPLE_RATE:
            yield {
                "partial": False,
                "progress": 100,
                "lyrics": {"sync_type": "Word", "language": "", "offset_ms": 0, "duration_ms": duration_ms, "lines": []},
            }
            return

        # Process in 30-second windows, yielding the transcribe lock between windows
        # so live microphone speech always gets immediate GPU priority without freezing.
        window_samples = SAMPLE_RATE * 30
        all_words: list[dict] = []
        detected_lang = language or ""
        total_windows = max(1, (full_audio.size + window_samples - 1) // window_samples)

        for win_idx, start_idx in enumerate(range(0, full_audio.size, window_samples)):
            chunk = full_audio[start_idx : start_idx + window_samples]
            offset_s = start_idx / float(SAMPLE_RATE)
            async with self._transcribe_lock:
                win_words, win_lang = await asyncio.to_thread(
                    self._align_window_sync, chunk, offset_s, detected_lang or None
                )
            all_words.extend(win_words)
            if not detected_lang and win_lang:
                detected_lang = win_lang
            await asyncio.sleep(0.025)

            is_last = win_idx + 1 >= total_windows
            progress = 100 if is_last else min(95, int(((win_idx + 1) / float(total_windows)) * 100))
            words_snapshot = list(all_words)
            lines = await asyncio.to_thread(_build_karaoke_lines, words_snapshot, plain_lyrics, not is_last)
            if is_last and not (plain_lyrics or "").strip() and not _is_plausible_vocal_transcript(lines, duration_ms):
                lines = []
            if lines or is_last:
                yield {
                    "partial": not is_last,
                    "progress": progress,
                    "lyrics": {
                        "sync_type": "Word",
                        "language": detected_lang,
                        "offset_ms": 0,
                        "duration_ms": duration_ms,
                        "lines": lines,
                    },
                }


def _evaluate_calibration_consensus(
    all_offsets: list[int],
    window_offsets: list[list[int]],
    duration_ms: int,
    detected_lang: str,
) -> dict:
    if len(all_offsets) < 4:
        return {
            "status": "needs_full_align",
            "reason": f"insufficient_anchor_matches ({len(all_offsets)})",
            "duration_ms": duration_ms,
            "language": detected_lang,
        }

    # Consensus clustering in 850ms buckets to find dominant global offset
    best_center = 0
    best_cluster: list[int] = []
    for candidate in all_offsets:
        cluster = [o for o in all_offsets if abs(o - candidate) <= 850]
        if len(cluster) > len(best_cluster):
            best_cluster = cluster
            best_center = int(round(statistics.median(cluster)))

    inlier_ratio = len(best_cluster) / float(len(all_offsets))
    spread_ms = int(statistics.median([abs(o - best_center) for o in best_cluster])) if best_cluster else 9999

    # Check agreement across distinct time windows (guards against mid-song remix cuts or extra bridges!)
    window_medians: list[int] = []
    for w_hits in window_offsets:
        w_inliers = [o for o in w_hits if abs(o - best_center) <= 1800]
        if len(w_inliers) >= 2:
            window_medians.append(int(round(statistics.median(w_inliers))))
        elif len(w_hits) >= 4:
            alt_med = int(round(statistics.median(w_hits)))
            if abs(alt_med - best_center) > 2200:
                return {
                    "status": "needs_full_align",
                    "reason": f"window_drift ({best_center}ms vs {alt_med}ms)",
                    "duration_ms": duration_ms,
                    "language": detected_lang,
                }

    if len(window_medians) >= 2 and (max(window_medians) - min(window_medians)) > 1650:
        return {
            "status": "needs_full_align",
            "reason": f"offset_drift_across_song ({min(window_medians)}..{max(window_medians)}ms)",
            "duration_ms": duration_ms,
            "language": detected_lang,
        }

    if len(best_cluster) >= 4 and inlier_ratio >= 0.38 and spread_ms <= 600:
        return {
            "status": "calibrated",
            "offset_ms": best_center,
            "matched": len(best_cluster),
            "total_hits": len(all_offsets),
            "spread_ms": spread_ms,
            "duration_ms": duration_ms,
            "language": detected_lang,
        }

    return {
        "status": "needs_full_align",
        "reason": f"low_consensus (matched={len(best_cluster)}/{len(all_offsets)}, spread={spread_ms}ms)",
        "duration_ms": duration_ms,
        "language": detected_lang,
    }


_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")
_NON_ALNUM_SPACE_RE = re.compile(r"[^a-z0-9\s]+")

_WHISPER_HALLUCINATION_EXACT = frozenset(
    {
        "gracias", "muchas gracias", "gracias por ver", "gracias por escuchar",
        "suscribete", "suscribete al canal", "suscribanse", "suscribanse al canal",
        "dale like", "amara org", "thank you", "thanks", "thanks for watching",
        "thank you for watching", "subscribe", "please subscribe", "you", "bye",
        "music", "musica", "aplausos", "applause", "aja", "ok", "okay", "si",
    }
)
_WHISPER_HALLUCINATION_SUBSTR = (
    "suscribete al canal",
    "suscribanse al canal",
    "subtitulos realizados por",
    "subtitulos hechos por",
    "comunidad de amara",
    "amara org",
    "thanks for watching",
    "thank you for watching",
    "please subscribe",
)


def _norm_plain_phrase(raw: str) -> str:
    s = unicodedata.normalize("NFD", (raw or "").lower().strip())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return " ".join(_NON_ALNUM_SPACE_RE.sub(" ", s).split())


def _is_whisper_hallucination(raw: str) -> bool:
    norm = _norm_plain_phrase(raw)
    if not norm or norm in _WHISPER_HALLUCINATION_EXACT:
        return True
    return any(sub in norm for sub in _WHISPER_HALLUCINATION_SUBSTR)


def _is_plausible_vocal_transcript(lines: list[dict], duration_ms: int) -> bool:
    clean = [ln for ln in lines if not _is_whisper_hallucination(str(ln.get("text") or ""))]
    total_words = sum(len(_norm_plain_phrase(str(ln.get("text") or "")).split()) for ln in clean)
    unique = {_norm_plain_phrase(str(ln.get("text") or "")) for ln in clean}
    is_short = duration_ms > 0 and duration_ms < 50_000
    if len(clean) < (4 if is_short else 6) or total_words < (14 if is_short else 22):
        return False
    if len(unique) <= 2 and len(clean) < 10:
        return False
    boundary_hits = sum(1 for ln in clean if (int(ln.get("start_ms") or 0) % 30_000) <= 1200)
    if len(clean) <= 8 and boundary_hits >= max(3, int(len(clean) * 0.6)):
        return False
    return True


def _extract_vocal_prosody(
    audio_f32: np.ndarray,
    transcript: str,
    speech_ms: int,
    rms_history: deque[float] | None = None,
) -> dict:
    """Fast (<3ms CPU) prosody analysis: relative vocal energy (dB), F0 pitch stats, and speaking pace."""
    words = [w for w in (transcript or "").strip().split() if w]
    if audio_f32.size < int(SAMPLE_RATE * 0.35) or len(words) == 0:
        return {"confidence": 0.0}

    # 1. Active-frame RMS in dBFS calibrated against rolling session median
    hop = int(SAMPLE_RATE * 0.02)
    n_frames = audio_f32.size // hop
    if n_frames < 5:
        return {"confidence": 0.0}
    framed = audio_f32[: n_frames * hop].reshape(n_frames, hop)
    rms_per_frame = np.sqrt(np.mean(framed * framed, axis=1) + 1e-10)
    active = rms_per_frame[rms_per_frame >= 0.008]
    if active.size < 4:
        active = rms_per_frame
    mean_rms = float(np.percentile(active, 75))
    rms_db = float(20.0 * np.log10(max(1e-5, mean_rms)))

    baseline_db = rms_db
    has_baseline = False
    if rms_history is not None:
        if len(rms_history) >= 2:
            baseline_db = float(statistics.median(rms_history))
            has_baseline = True
        rms_history.append(rms_db)
    rms_rel_db = rms_db - baseline_db if has_baseline else (rms_db + 26.0)

    if rms_rel_db >= 3.2:
        energy = "alta"
    elif rms_rel_db <= -3.2:
        energy = "baja"
    else:
        energy = "media"

    # 2. Lightweight F0 pitch estimation via autocorrelation on 40ms frames (80..340 Hz)
    win = int(SAMPLE_RATE * 0.04)
    p_hop = int(SAMPLE_RATE * 0.03)
    lag_min = int(SAMPLE_RATE / 340.0)
    lag_max = int(SAMPLE_RATE / 80.0)
    pitches: list[float] = []
    max_frames = min(90, max(0, (audio_f32.size - win) // p_hop))
    for i in range(max_frames):
        seg = audio_f32[i * p_hop : i * p_hop + win]
        seg = seg - float(np.mean(seg))
        e0 = float(np.dot(seg, seg))
        if e0 < 1e-4:
            continue
        corr = np.correlate(seg, seg, mode="full")[win - 1 :]
        if corr.size <= lag_max:
            continue
        sub = corr[lag_min:lag_max]
        best_idx = int(np.argmax(sub))
        peak = float(sub[best_idx]) / max(1e-8, e0)
        if peak >= 0.48:
            pitches.append(SAMPLE_RATE / float(lag_min + best_idx))

    pitch_mean = float(statistics.mean(pitches)) if pitches else 0.0
    pitch_std = float(statistics.pstdev(pitches)) if len(pitches) >= 3 else 0.0
    pitch_cv = (pitch_std / max(80.0, pitch_mean)) if pitch_mean > 0 else 0.0

    # 3. Speaking pace (words per second)
    dur_s = max(0.35, float(speech_ms) / 1000.0)
    wps = len(words) / dur_s
    if wps >= 3.4:
        pace = "rapido"
    elif wps <= 1.65:
        pace = "pausado"
    else:
        pace = "normal"

    # 4. Vocal tone label
    if energy == "alta" and pitch_cv >= 0.14 and rms_rel_db >= 4.5:
        tone = "tenso"
    elif pitch_cv >= 0.21:
        tone = "expresivo"
    elif len(pitches) >= 4 and pitch_cv <= 0.09:
        tone = "plano"
    else:
        tone = "expresivo" if energy == "alta" else "plano" if energy == "baja" else "normal"

    # 5. Conservative confidence: short 1-2 word replies never trigger strong emotional assumptions
    len_conf = min(1.0, len(words) / 4.0)
    dur_conf = min(1.0, dur_s / 1.2)
    voiced_conf = min(1.0, len(pitches) / 6.0)
    confidence = round(max(0.0, min(0.92, 0.35 * len_conf + 0.35 * dur_conf + 0.30 * voiced_conf)), 2)

    return {
        "energy": energy,
        "pace": pace,
        "tone": tone,
        "pitchMeanHz": round(pitch_mean, 1),
        "pitchStdHz": round(pitch_std, 1),
        "wordsPerSec": round(wps, 2),
        "rmsRelDb": round(rms_rel_db, 2),
        "confidence": confidence,
    }


def _norm_lyric_token(raw: str) -> str:
    s = unicodedata.normalize("NFD", (raw or "").lower().strip())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return _NON_ALNUM_RE.sub("", s)


def _tokens_similar(a: str, b: str) -> bool:
    if not a or not b:
        return False
    if a == b:
        return True
    if len(a) >= 4 and len(b) >= 4 and (a.startswith(b[:4]) or b.startswith(a[:4])):
        return SequenceMatcher(None, a, b).ratio() >= 0.76
    return SequenceMatcher(None, a, b).ratio() >= 0.84


def _match_bigram_offsets(w_norm: list[dict], lrc_words: list[dict]) -> list[int]:
    """Match 2-word sequences between Whisper window words and LRC words within plausible intro/outro offsets."""
    if len(w_norm) < 2 or len(lrc_words) < 2:
        return []
    offsets: list[int] = []
    n_lrc = len(lrc_words)
    for i in range(len(w_norm) - 1):
        wa, wb = w_norm[i]["norm"], w_norm[i + 1]["norm"]
        w_ms = w_norm[i]["ms"]
        if len(wa) + len(wb) < 5:
            continue
        best_j = -1
        best_abs = 999999
        for j in range(n_lrc - 1):
            delta = w_ms - lrc_words[j]["ms"]
            if delta < -35000 or delta > 48000:
                continue
            if _tokens_similar(wa, lrc_words[j]["norm"]) and _tokens_similar(wb, lrc_words[j + 1]["norm"]):
                if abs(delta) < best_abs:
                    best_abs = abs(delta)
                    best_j = j
        if best_j >= 0:
            offsets.append(w_ms - lrc_words[best_j]["ms"])
    return offsets


def _align_plain_lyrics_monotone(words: list[dict], plain_clean: list[str], partial: bool) -> list[dict] | None:
    """Align official lyric lines monotonically onto real Whisper word timestamps via anchor matching."""
    w_norms = [_norm_lyric_token(w["text"]) for w in words]
    # Flatten official lyric lines into word entries
    lyric_tokens: list[tuple[int, int, str, str]] = []  # (line_idx, word_idx, display, norm)
    for l_idx, ln in enumerate(plain_clean):
        for w_idx, tok in enumerate(ln.split()):
            lyric_tokens.append((l_idx, w_idx, tok, _norm_lyric_token(tok)))

    if len(lyric_tokens) < 4 or len(words) < 4:
        return None

    l_norms = [t[3] for t in lyric_tokens]
    matcher = SequenceMatcher(None, l_norms, w_norms, autojunk=False)
    anchors: list[tuple[int, int]] = []  # (lyric_word_idx, whisper_word_idx)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                if l_norms[i1 + k]:
                    anchors.append((i1 + k, j1 + k))
        elif tag == "replace" and (i2 - i1) <= 10 and (j2 - j1) <= 10:
            # Fuzzy rescue for minor Whisper spelling mismatches ("qlona" vs "clona", accents, contractions)
            cur_j = j1
            for ii in range(i1, i2):
                if not l_norms[ii]:
                    continue
                for jj in range(cur_j, min(j2, cur_j + 4)):
                    if _tokens_similar(l_norms[ii], w_norms[jj]):
                        anchors.append((ii, jj))
                        cur_j = jj + 1
                        break

    # Require reasonable agreement against Whisper; if plain_lyrics belongs to a different song, fall back to pure Whisper!
    min_anchors = 4 if partial else max(6, int(len(lyric_tokens) * 0.18))
    if len(anchors) < min_anchors:
        return None

    # Build lookup of anchored timestamps for lyric word indices
    anchor_map: dict[int, tuple[int, int]] = {}
    for li, wi in anchors:
        anchor_map[li] = (words[wi]["start_ms"], words[wi]["end_ms"])
    sorted_anchor_keys = sorted(anchor_map.keys())
    max_line_idx = lyric_tokens[sorted_anchor_keys[-1]][0] if partial else len(plain_clean) - 1

    # Interpolate unanchored words tightly between nearest surrounding anchors
    word_times: list[tuple[int, int]] = []
    a_ptr = 0
    for idx in range(len(lyric_tokens)):
        if idx in anchor_map:
            word_times.append(anchor_map[idx])
            while a_ptr < len(sorted_anchor_keys) and sorted_anchor_keys[a_ptr] <= idx:
                a_ptr += 1
            continue

        prev_k = sorted_anchor_keys[a_ptr - 1] if a_ptr > 0 else -1
        next_k = sorted_anchor_keys[a_ptr] if a_ptr < len(sorted_anchor_keys) else -1

        if prev_k >= 0 and next_k >= 0:
            p_end = anchor_map[prev_k][1]
            n_start = anchor_map[next_k][0]
            gap_words = max(1, next_k - prev_k - 1)
            step_idx = idx - prev_k - 1
            # Clamp huge instrumental gaps so unanchored tail words stay near their neighboring vocals
            if n_start - p_end > gap_words * 1200 + 2500:
                if step_idx < gap_words / 2:
                    s_ms = p_end + step_idx * 340
                else:
                    s_ms = max(p_end, n_start - (gap_words - step_idx) * 340)
                e_ms = s_ms + 300
            else:
                span = max(gap_words * 110, n_start - p_end)
                w_dur = span / float(gap_words)
                s_ms = int(p_end + step_idx * w_dur)
                e_ms = max(s_ms + 75, int(s_ms + w_dur * 0.92))
            word_times.append((max(0, s_ms), max(s_ms + 75, e_ms)))
        elif next_k >= 0:
            dist = next_k - idx
            s_ms = max(0, anchor_map[next_k][0] - dist * 320)
            word_times.append((s_ms, s_ms + 280))
        else:
            dist = idx - prev_k
            s_ms = anchor_map[prev_k][1] + (dist - 1) * 320
            word_times.append((s_ms, s_ms + 280))

    # Re-assemble official lines cleanly with word-level timings
    lines: list[dict] = []
    cursor = 0
    for l_idx, ln in enumerate(plain_clean):
        toks = ln.split()
        if not toks:
            continue
        if l_idx > max_line_idx:
            break
        syls = []
        for tok in toks:
            s_ms, e_ms = word_times[cursor]
            cursor += 1
            syls.append({"text": tok, "start_ms": s_ms, "end_ms": e_ms, "is_part_of_word": False})
        line_start = syls[0]["start_ms"]
        line_end = max(line_start + 350, syls[-1]["end_ms"])
        lines.append({"text": ln, "start_ms": line_start, "end_ms": line_end, "syllables": syls})

    return lines if len(lines) >= 2 else None


def _build_karaoke_lines(words: list[dict], plain_lyrics: str, partial: bool = False) -> list[dict]:
    """Group Whisper word timestamps into crisp 4-7 word karaoke lines (or align official plain lyrics monotonically)."""
    if not words:
        return []

    plain_clean = [
        ln.strip()
        for ln in (plain_lyrics or "").splitlines()
        if ln.strip() and not ln.strip().startswith("[")
    ]
    if plain_clean and len(words) >= 6:
        aligned = _align_plain_lyrics_monotone(words, plain_clean, partial=partial)
        if aligned:
            return aligned

    # Pure Whisper word-timestamp grouping: split on natural pauses (>650ms), punctuation, or 7-word max
    lines = []
    cur: list[dict] = []
    for w in words:
        if cur:
            gap = w["start_ms"] - cur[-1]["end_ms"]
            prev_txt = cur[-1]["text"]
            ends_punct = prev_txt.endswith((".", "!", "?", ";", ","))
            if gap > 650 or len(cur) >= 7 or (ends_punct and len(cur) >= 4):
                lines.append(_pack_line(cur))
                cur = []
        cur.append(w)
    if cur:
        lines.append(_pack_line(cur))
    return lines


def _pack_line(tokens: list[dict]) -> dict:
    syls = [
        {
            "text": t["text"],
            "start_ms": t["start_ms"],
            "end_ms": t["end_ms"],
            "is_part_of_word": False,
        }
        for t in tokens
    ]
    return {
        "text": " ".join(t["text"] for t in tokens),
        "start_ms": tokens[0]["start_ms"],
        "end_ms": tokens[-1]["end_ms"],
        "syllables": syls,
    }


engine = STTEngine()


class StreamingSileroVAD:
    """Stateful per-connection Silero VAD v6 (ONNX, 32ms @ 16kHz, 576-sample context+frame input)."""

    def __init__(self) -> None:
        self._vad = get_vad_model()
        self._h = np.zeros((1, 1, 128), dtype=np.float32)
        self._c = np.zeros((1, 1, 128), dtype=np.float32)
        self._context = np.zeros((1, 64), dtype=np.float32)

    def reset(self) -> None:
        self._h.fill(0.0)
        self._c.fill(0.0)
        self._context.fill(0.0)

    def prob(self, chunk_512: np.ndarray) -> float:
        x = chunk_512.reshape(1, VAD_WINDOW_SAMPLES).astype(np.float32, copy=False)
        inp = np.concatenate([self._context, x], axis=1)
        probs, next_h, next_c = self._vad.session.run(
            None,
            {
                "input": inp,
                "h": self._h,
                "c": self._c,
            },
        )
        self._h = next_h
        self._c = next_c
        self._context = x[:, -64:].copy()
        return float(np.asarray(probs).reshape(-1)[0])


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await asyncio.to_thread(engine.load)
    yield


app = FastAPI(title="AGI-Sera Streaming STT Worker", lifespan=lifespan)


@app.get("/health")
async def health():
    return JSONResponse(
        {
            "status": "ok" if engine.ready else "loading",
            "ready": engine.ready,
            "model": STT_MODEL_NAME,
            "computeType": STT_COMPUTE_TYPE,
            "device": engine.device,
            "error": engine.error or None,
        }
    )


@app.websocket("/ws/transcribe")
async def ws_transcribe(ws: WebSocket):
    await ws.accept()
    vad = StreamingSileroVAD()

    sample_remainder = np.zeros(0, dtype=np.float32)
    pre_roll: deque[np.ndarray] = deque(maxlen=PRE_ROLL_FRAMES)
    speech_chunks: list[np.ndarray] = []
    speech_samples = 0
    active_speech_frames = 0

    in_speech = False
    onset_streak = 0
    silence_streak = 0
    last_partial_ts = 0.0
    last_partial_text = ""

    # Race-safe JEV "wait_more" support: even if user resumed speaking during JEV's ~470ms RTT,
    # pending_prefix merges seamlessly onto the active utterance!
    pending_prefix = ""
    pending_deadline = 0.0
    prosody_rms_history: deque[float] = deque(maxlen=12)

    def reset_utterance() -> None:
        nonlocal speech_chunks, speech_samples, active_speech_frames, in_speech, onset_streak, silence_streak, last_partial_text
        speech_chunks = []
        speech_samples = 0
        active_speech_frames = 0
        in_speech = False
        onset_streak = 0
        silence_streak = 0
        last_partial_text = ""

    def combine_text(text: str) -> str:
        clean = text.strip()
        if not pending_prefix:
            return clean
        if not clean:
            return pending_prefix
        # Avoid duplicate prefix if Whisper already captured overlapping words
        if clean.lower().startswith(pending_prefix.lower()):
            return clean
        return f"{pending_prefix} {clean}".strip()

    try:
        while True:
            message = await ws.receive()
            if message["type"] == "websocket.disconnect":
                break

            if message.get("text") is not None:
                try:
                    ctrl = json.loads(message["text"])
                except json.JSONDecodeError:
                    continue
                ctype = ctrl.get("type")
                if ctype == "clear":
                    pending_prefix = ""
                    pending_deadline = 0.0
                    reset_utterance()
                    vad.reset()
                elif ctype == "keep_listening":
                    prefix = str(ctrl.get("prefix", "")).strip()
                    if prefix:
                        pending_prefix = prefix
                        # If user already started speaking again while JEV was judging, don't expire!
                        pending_deadline = 0.0 if in_speech else (time.monotonic() + 2.0)
                continue

            raw_bytes = message.get("bytes")
            if not raw_bytes or len(raw_bytes) < 2:
                continue

            # Guard against odd-byte binary WS frames crashing np.frombuffer(..., int16)
            even_len = len(raw_bytes) & ~1
            pcm16 = np.frombuffer(raw_bytes[:even_len], dtype=np.int16)
            if pcm16.size == 0:
                continue

            audio_f32 = pcm16.astype(np.float32) * (1.0 / 32768.0)
            if sample_remainder.size > 0:
                audio_f32 = np.concatenate([sample_remainder, audio_f32])

            offset = 0
            n_samples = audio_f32.size
            while offset + VAD_WINDOW_SAMPLES <= n_samples:
                frame = audio_f32[offset : offset + VAD_WINDOW_SAMPLES]
                offset += VAD_WINDOW_SAMPLES

                prob = vad.prob(frame)
                now = time.monotonic()

                # Flush wait_more prefix automatically if user remained silent past 2.0s grace window
                if not in_speech and pending_prefix and pending_deadline > 0.0 and now >= pending_deadline:
                    flushed = pending_prefix
                    pending_prefix = ""
                    pending_deadline = 0.0
                    await ws.send_json(
                        {
                            "type": "final",
                            "text": flushed,
                            "speechMs": 1200,
                            "silenceMs": 2000,
                            "forcedCommit": True,
                        }
                    )

                if not in_speech:
                    pre_roll.append(frame)
                    if prob >= ONSET_PROB:
                        onset_streak += 1
                        if onset_streak >= ONSET_FRAMES:
                            in_speech = True
                            silence_streak = 0
                            active_speech_frames = onset_streak
                            speech_chunks = list(pre_roll)
                            speech_samples = sum(c.size for c in speech_chunks)
                            last_partial_ts = now
                            last_partial_text = ""
                            if pending_deadline > 0.0:
                                pending_deadline = 0.0
                            await ws.send_json({"type": "speech_start"})
                    else:
                        onset_streak = 0
                else:
                    speech_chunks.append(frame)
                    speech_samples += frame.size
                    pre_roll.append(frame)

                    if prob >= OFFSET_PROB:
                        active_speech_frames += 1
                        silence_streak = 0
                    else:
                        silence_streak += 1

                    # Emit live partial transcripts while speaking (update last_partial_ts AFTER
                    # inference finishes so slow GPU turns can never spiral into 31x/sec partials!)
                    if (
                        active_speech_frames >= MIN_ACTIVE_FRAMES
                        and speech_samples >= MIN_PARTIAL_SAMPLES
                        and (now - last_partial_ts) >= PARTIAL_INTERVAL_S
                        and silence_streak < END_SILENCE_FRAMES
                    ):
                        buf = np.concatenate(speech_chunks)
                        partial = combine_text(await engine.transcribe(buf, is_final=False))
                        last_partial_ts = time.monotonic()
                        if partial and partial != last_partial_text:
                            last_partial_text = partial
                            await ws.send_json(
                                {
                                    "type": "partial",
                                    "text": partial,
                                    "speechMs": active_speech_frames * 32,
                                }
                            )

                    # Finalize utterance after natural pause or max duration cap
                    if silence_streak >= END_SILENCE_FRAMES or speech_samples >= MAX_UTTERANCE_SAMPLES:
                        valid_speech = active_speech_frames >= MIN_ACTIVE_FRAMES
                        buf = np.concatenate(speech_chunks) if valid_speech else np.zeros(0, dtype=np.float32)
                        speech_ms = active_speech_frames * 32
                        silence_ms = silence_streak * 32
                        reset_utterance()

                        if not valid_speech:
                            # Short non-speech impulse (< 224ms) -> ignore silently without touching Whisper
                            continue

                        final_raw = await engine.transcribe(buf, is_final=True)
                        final_text = combine_text(final_raw)
                        pending_prefix = ""
                        pending_deadline = 0.0
                        prosody = await asyncio.to_thread(
                            _extract_vocal_prosody, buf, final_text, speech_ms, prosody_rms_history
                        )

                        await ws.send_json(
                            {
                                "type": "final",
                                "text": final_text,
                                "speechMs": speech_ms,
                                "silenceMs": silence_ms,
                                "forcedCommit": False,
                                "prosody": prosody,
                            }
                        )

            sample_remainder = audio_f32[offset:] if offset < n_samples else np.zeros(0, dtype=np.float32)

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        print(f"[stt-worker] ws session ended: {exc}")


@app.post("/api/v1/stt/calibrate-lrc")
async def calibrate_lrc_endpoint(request: Request) -> JSONResponse:
    if not engine.ready:
        return JSONResponse({"error": "stt model not ready"}, status_code=503)
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "invalid json"}, status_code=400)

    audio_path = str(body.get("audioPath") or "").strip()
    lrc_lines = body.get("lines") or []
    language = str(body.get("language") or "").strip() or None
    if not audio_path or not isinstance(lrc_lines, list):
        return JSONResponse({"error": "audioPath and lines are required"}, status_code=400)

    try:
        started = time.monotonic()
        result = await engine.calibrate_lrc(audio_path, lrc_lines=lrc_lines, language=language)
        elapsed_ms = int((time.monotonic() - started) * 1000)
        print(
            f"[stt-worker] calibrate-lrc song={Path(audio_path).name} status={result.get('status')} "
            f"offset={result.get('offset_ms', 0)}ms reason={result.get('reason', 'ok')} elapsed={elapsed_ms}ms"
        )
        return JSONResponse(result)
    except FileNotFoundError as exc:
        return JSONResponse({"error": str(exc)}, status_code=404)
    except Exception as exc:
        print(f"[stt-worker] calibrate-lrc error: {exc}")
        return JSONResponse({"error": str(exc)}, status_code=500)


@app.post("/api/v1/stt/align-song-stream")
async def align_song_stream_endpoint(request: Request):
    if not engine.ready:
        return JSONResponse({"error": "stt model not ready"}, status_code=503)
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "invalid json"}, status_code=400)

    audio_path = str(body.get("audioPath") or "").strip()
    plain_lyrics = str(body.get("plainLyrics") or "").strip()
    language = str(body.get("language") or "").strip() or None
    if not audio_path:
        return JSONResponse({"error": "audioPath is required"}, status_code=400)
    if not Path(audio_path).is_file():
        return JSONResponse({"error": f"audio file not found: {audio_path}"}, status_code=404)

    async def ndjson_gen():
        started = time.monotonic()
        final_lines = 0
        try:
            async for event in engine.align_song_stream(audio_path, plain_lyrics=plain_lyrics, language=language):
                final_lines = len(event.get("lyrics", {}).get("lines", []))
                yield (json.dumps(event, ensure_ascii=False) + "\n").encode("utf-8")
            elapsed_ms = int((time.monotonic() - started) * 1000)
            print(
                f"[stt-worker] aligned-stream song={Path(audio_path).name} lines={final_lines} elapsed={elapsed_ms}ms"
            )
        except Exception as exc:
            print(f"[stt-worker] align-song-stream error: {exc}")
            yield (json.dumps({"error": str(exc)}) + "\n").encode("utf-8")

    return StreamingResponse(ndjson_gen(), media_type="application/x-ndjson")


@app.post("/api/v1/stt/align-song")
async def align_song_endpoint(request: Request) -> JSONResponse:
    if not engine.ready:
        return JSONResponse({"error": "stt model not ready"}, status_code=503)
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "invalid json"}, status_code=400)

    audio_path = str(body.get("audioPath") or "").strip()
    plain_lyrics = str(body.get("plainLyrics") or "").strip()
    language = str(body.get("language") or "").strip() or None
    if not audio_path:
        return JSONResponse({"error": "audioPath is required"}, status_code=400)

    try:
        started = time.monotonic()
        result = await engine.align_song(audio_path, plain_lyrics=plain_lyrics, language=language)
        elapsed_ms = int((time.monotonic() - started) * 1000)
        print(
            f"[stt-worker] aligned song={Path(audio_path).name} lines={len(result.get('lines', []))} lang={result.get('language')} elapsed={elapsed_ms}ms"
        )
        return JSONResponse(result)
    except FileNotFoundError as exc:
        return JSONResponse({"error": str(exc)}, status_code=404)
    except Exception as exc:
        print(f"[stt-worker] align-song error: {exc}")
        return JSONResponse({"error": str(exc)}, status_code=500)


@app.post("/api/v1/stt/transcribe-wav")
async def transcribe_wav_endpoint(request: Request) -> JSONResponse:
    if not engine.ready:
        return JSONResponse({"error": "stt model not ready"}, status_code=503)
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "invalid json"}, status_code=400)

    audio_path = str(body.get("audioPath") or "").strip()
    language = str(body.get("language") or "").strip() or None
    if not audio_path:
        return JSONResponse({"error": "audioPath is required"}, status_code=400)

    try:
        started = time.monotonic()
        result = await engine.transcribe_wav_file(audio_path, language=language)
        elapsed_ms = int((time.monotonic() - started) * 1000)
        print(
            f"[stt-worker] transcribe-wav file={Path(audio_path).name} dur={result.get('durationMs')}ms "
            f"rms={result.get('rms')} words={len(str(result.get('text') or '').split())} elapsed={elapsed_ms}ms"
        )
        return JSONResponse(result)
    except FileNotFoundError as exc:
        return JSONResponse({"error": str(exc)}, status_code=404)
    except Exception as exc:
        print(f"[stt-worker] transcribe-wav error: {exc}")
        return JSONResponse({"error": str(exc)}, status_code=500)


if __name__ == "__main__":
    uvicorn.run(app, host=STT_HOST, port=STT_PORT, log_level="info")
