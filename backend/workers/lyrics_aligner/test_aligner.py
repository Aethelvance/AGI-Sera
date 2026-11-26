"""Pure-CPU unit tests for Studio Karaoke Aligner anti-hallucination & vocal energy gates."""

from __future__ import annotations

from types import SimpleNamespace
import unittest

import numpy as np

from aligner import (
    SAMPLE_RATE,
    assess_vocal_presence,
    filter_whisper_segments,
    is_hallucination_phrase,
    is_mostly_non_latin,
    normalize_word_for_mms,
    pack_words_into_lines,
    validate_transcribed_karaoke,
)


class StudioAlignerTests(unittest.TestCase):
    def test_hallucination_phrase_filter_catches_youtube_caption_junk(self) -> None:
        self.assertTrue(is_hallucination_phrase("¡Suscríbete al canal!"))
        self.assertTrue(is_hallucination_phrase("Gracias."))
        self.assertTrue(is_hallucination_phrase("you"))
        self.assertTrue(is_hallucination_phrase("Subtítulos realizados por la comunidad de Amara.org"))
        self.assertFalse(is_hallucination_phrase("Te busqué por toda la ciudad sin mirar atrás"))

    def test_vocal_presence_gate_rejects_instrumental_and_accepts_singing(self) -> None:
        t = np.linspace(0.0, 10.0, SAMPLE_RATE * 10, dtype=np.float32)
        loud_mix = (0.25 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)
        near_silent_vocals = (0.003 * np.sin(2.0 * np.pi * 440.0 * t)).astype(np.float32)

        ok_inst, _ = assess_vocal_presence(near_silent_vocals, loud_mix, has_web_lyrics=False)
        self.assertFalse(ok_inst)

        # Simulated singing bursts (~40% active frames at healthy amplitude)
        real_vocals = np.zeros_like(t)
        real_vocals[SAMPLE_RATE * 1 : SAMPLE_RATE * 5] = 0.14 * np.sin(2.0 * np.pi * 330.0 * t[: SAMPLE_RATE * 4])
        ok_song, _ = assess_vocal_presence(real_vocals, loud_mix, has_web_lyrics=False)
        self.assertTrue(ok_song)

    def test_whisper_segment_filter_drops_minecraft_hallucinations(self) -> None:
        segs = [
            SimpleNamespace(
                text="¡Suscríbete al canal!",
                no_speech_prob=0.1,
                avg_logprob=-0.2,
                compression_ratio=1.1,
                start=0.5,
                end=1.4,
                words=[],
            ),
            SimpleNamespace(
                text="Gracias.",
                no_speech_prob=0.2,
                avg_logprob=-0.3,
                compression_ratio=1.0,
                start=0.1,
                end=0.8,
                words=[],
            ),
            SimpleNamespace(
                text="low confidence noise",
                no_speech_prob=0.72,
                avg_logprob=-1.2,
                compression_ratio=1.2,
                start=2.0,
                end=3.0,
                words=[],
            ),
        ]
        self.assertEqual(filter_whisper_segments(segs, offset_s=30.0), [])

    def test_validate_transcribed_karaoke_rejects_boundary_artifacts(self) -> None:
        # Mirrors the exact "MUCHO MAINCRA - remix!" failure mode (few sparse lines at 30s boundaries)
        fake_words = [
            {"text": "Este", "start_ms": 2800, "end_ms": 3100},
            {"text": "es", "start_ms": 3150, "end_ms": 3300},
            {"text": "el", "start_ms": 3350, "end_ms": 3500},
            {"text": "rap", "start_ms": 3550, "end_ms": 3900},
            {"text": "Se", "start_ms": 60100, "end_ms": 60400},
            {"text": "fue", "start_ms": 60450, "end_ms": 60800},
            {"text": "la", "start_ms": 90100, "end_ms": 90300},
            {"text": "luz", "start_ms": 90350, "end_ms": 90700},
        ]
        lines = pack_words_into_lines(fake_words)
        ok, _ = validate_transcribed_karaoke(lines, duration_ms=108_000)
        self.assertFalse(ok)

    def test_script_and_mms_word_normalization(self) -> None:
        self.assertFalse(is_mostly_non_latin([{"text": "Corazón roto en la madrugada"}]))
        self.assertTrue(is_mostly_non_latin([{"text": "夜に駆ける 騒がしい日々に"}]))
        vocab = {ch: idx for idx, ch in enumerate("abcdefghijklmnopqrstuvwxyz'*")}
        self.assertEqual(normalize_word_for_mms("¡Corazón!", vocab), ["corazon"])


if __name__ == "__main__":
    unittest.main()
